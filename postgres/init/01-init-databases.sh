#!/usr/bin/env bash
#
# Creates the two application databases, their least-privilege roles, and the
# extensions each needs. Runs once, on an empty data directory.
#
# Keycloak and the Guardian API get separate databases and separate roles that
# cannot reach each other's data (AC-6). Neither role is a superuser and neither
# owns the database it connects to beyond its own schema.

set -euo pipefail

# Secrets arrive as files (docker secrets / mounted tmpfs), never as environment
# variables -- env is visible to anything that can inspect the container.
read_secret() {
  local var="$1" file_var="${1}_FILE"
  if [ -n "${!file_var:-}" ]; then
    if [ ! -r "${!file_var}" ]; then
      echo "FATAL: ${file_var} points at ${!file_var} which is not readable" >&2
      exit 1
    fi
    cat "${!file_var}"
  elif [ -n "${!var:-}" ]; then
    echo "${!var}"
  else
    echo "FATAL: neither ${var} nor ${file_var} is set" >&2
    exit 1
  fi
}

KEYCLOAK_DB_PASSWORD="$(read_secret KEYCLOAK_DB_PASSWORD)"
GUARDIAN_DB_PASSWORD="$(read_secret GUARDIAN_DB_PASSWORD)"

KEYCLOAK_DB_NAME="${KEYCLOAK_DB_NAME:-keycloak}"
KEYCLOAK_DB_USER="${KEYCLOAK_DB_USER:-keycloak}"
GUARDIAN_DB_NAME="${GUARDIAN_DB_NAME:-guardian}"
GUARDIAN_DB_USER="${GUARDIAN_DB_USER:-guardian}"

echo "init: creating roles and databases"

# Roles first. NOSUPERUSER/NOCREATEDB/NOCREATEROLE are stated explicitly rather
# than relied on as defaults, so the intent is auditable in the file.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-SQL
	CREATE ROLE ${KEYCLOAK_DB_USER}
	  LOGIN PASSWORD '${KEYCLOAK_DB_PASSWORD}'
	  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;

	CREATE ROLE ${GUARDIAN_DB_USER}
	  LOGIN PASSWORD '${GUARDIAN_DB_PASSWORD}'
	  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;

	CREATE DATABASE ${KEYCLOAK_DB_NAME} OWNER ${KEYCLOAK_DB_USER} ENCODING 'UTF8';
	CREATE DATABASE ${GUARDIAN_DB_NAME} OWNER ${GUARDIAN_DB_USER} ENCODING 'UTF8';

	-- Revoke the PUBLIC grant that would otherwise let any role connect.
	REVOKE ALL ON DATABASE ${KEYCLOAK_DB_NAME} FROM PUBLIC;
	REVOKE ALL ON DATABASE ${GUARDIAN_DB_NAME} FROM PUBLIC;

	GRANT CONNECT ON DATABASE ${KEYCLOAK_DB_NAME} TO ${KEYCLOAK_DB_USER};
	GRANT CONNECT ON DATABASE ${GUARDIAN_DB_NAME} TO ${GUARDIAN_DB_USER};
SQL

# Keycloak manages its own schema via Liquibase; it needs nothing but ownership.
echo "init: configuring ${KEYCLOAK_DB_NAME}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "${KEYCLOAK_DB_NAME}" <<-SQL
	REVOKE ALL ON SCHEMA public FROM PUBLIC;
	GRANT ALL ON SCHEMA public TO ${KEYCLOAK_DB_USER};
SQL

# pgcrypto gives the API column-level encryption for the handful of fields that
# warrant protection from a privileged OS reader -- volume encryption alone does
# not cover that threat. pgaudit is per-database so it can be tuned separately.
echo "init: configuring ${GUARDIAN_DB_NAME}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "${GUARDIAN_DB_NAME}" <<-SQL
	CREATE EXTENSION IF NOT EXISTS pgcrypto;
	CREATE EXTENSION IF NOT EXISTS pgaudit;

	REVOKE ALL ON SCHEMA public FROM PUBLIC;
	GRANT ALL ON SCHEMA public TO ${GUARDIAN_DB_USER};
SQL

# Keycloak's tables are audited more aggressively than the API's: every read of
# the identity store is forensically interesting, whereas reads of control-plane
# resource state are high-volume and low-value.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-SQL
	ALTER DATABASE ${KEYCLOAK_DB_NAME} SET pgaudit.log = 'write, ddl, role';
	ALTER DATABASE ${GUARDIAN_DB_NAME} SET pgaudit.log = 'write, ddl, role, function';
SQL

echo "init: complete"
