#!/usr/bin/env bash
#
# Keycloak entrypoint shim.
#
# Resolves *_FILE secret references into their environment variables before
# handing off to kc.sh. Secrets are mounted as files rather than passed as
# environment variables, because `docker inspect` -- and anything else that can
# inspect the container -- shows its configured environment, and a file mounted
# from ./secrets/ (0444 inside a 0700 directory) is not in it.
#
# Each *_FILE variable is unset once resolved; the value it names is what kc.sh
# is handed, in this process's environment only.

set -euo pipefail

resolve_secret() {
  local var="$1" file_var="${1}_FILE" path
  path="${!file_var:-}"

  [ -z "$path" ] && return 0

  if [ ! -r "$path" ]; then
    echo "FATAL: ${file_var}=${path} is not readable" >&2
    exit 1
  fi

  if [ -n "${!var:-}" ]; then
    echo "FATAL: both ${var} and ${file_var} are set; refusing to guess" >&2
    exit 1
  fi

  export "${var}=$(cat "$path")"
  unset "${file_var}"
}

resolve_secret KC_DB_PASSWORD
resolve_secret KC_BOOTSTRAP_ADMIN_PASSWORD
resolve_secret KC_HTTPS_KEY_STORE_PASSWORD
resolve_secret KC_HTTPS_TRUST_STORE_PASSWORD

# Realm selection is a deployment decision, not a build one. setup.sh renders
# the mode's template into secrets/realms/, mounted at import-available; one is staged
# for import here, into a tmpfs, so the copy -- every client secret in it --
# never lands on the data volume. See docs/identity.md for brokered vs standalone.
if [ -n "${KC_IMPORT_REALM_FILE:-}" ]; then
  src="/opt/keycloak/data/import-available/${KC_IMPORT_REALM_FILE}"
  if [ ! -r "$src" ]; then
    echo "FATAL: KC_IMPORT_REALM_FILE=${KC_IMPORT_REALM_FILE} not found at ${src}" >&2
    echo "       available:" >&2
    ls -1 /opt/keycloak/data/import-available/ >&2 || true
    exit 1
  fi
  # A tmpfs under compose, empty at every start, so the copy holding every
  # client secret never outlives the container.
  mkdir -p /opt/keycloak/data/import
  cp "$src" /opt/keycloak/data/import/realm.json
  echo "entrypoint: staged ${KC_IMPORT_REALM_FILE} for import"
fi

# Refuse to start in anything but strict FIPS, or in strict FIPS without the
# BouncyCastle FIPS provider. A setting that relaxed it, or a silent fallback to
# the default provider, would produce a system that looks compliant and is not.
if [ "${KC_FIPS_MODE:-strict}" != "strict" ]; then
  echo "FATAL: KC_FIPS_MODE=${KC_FIPS_MODE}: this Keycloak runs strict FIPS only" >&2
  exit 1
fi
if ! ls /opt/keycloak/providers/bc-fips-*.jar >/dev/null 2>&1; then
  echo "FATAL: strict FIPS mode requested but no bc-fips jar in providers/" >&2
  exit 1
fi

exec /opt/keycloak/bin/kc.sh "$@"
