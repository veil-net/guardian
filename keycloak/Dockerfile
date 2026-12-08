# syntax=docker/dockerfile:1.7
#
# Guardian Keycloak image -- upstream Keycloak in strict FIPS mode.
#
# Upstream Keycloak (Apache 2.0, CNCF incubating) is used deliberately rather
# than the Red Hat build, which is a paid subscription. FIPS mode is identical
# in both; only vendor support differs. See docs/architecture.md.
#
# Keycloak ships non-FIPS BouncyCastle by default. Strict FIPS mode requires the
# BC-FIPS jars (MIT licensed, FIPS 140-3 certified) dropped into providers/ and
# a rebuild. In strict mode the keystore type becomes BCFKS.

ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43
ARG DEBIAN_BASE=debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0

# ---------------------------------------------------------------------------
# Stage 1: fetch and verify BC-FIPS jars
#
# Done in a Debian stage rather than the Keycloak image, which ships no curl.
# Fetching in a separate stage also keeps the download tooling out of the final
# image entirely.
# ---------------------------------------------------------------------------
FROM ${DEBIAN_BASE} AS bcfips

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# The versions the Keycloak release above is built and tested against (its pom's
# bouncycastle.*fips.version properties). Independent per artifact -- they do
# not move in lockstep -- and moved with Keycloak, never past it.
ARG BC_FIPS_VERSION=2.1.3
ARG BC_FIPS_SHA256=f55fc476ede820d5c03fe87e6ced5bb0095e1dc30b387445846a3ff0274f8c0e
ARG BCTLS_FIPS_VERSION=2.1.25
ARG BCTLS_FIPS_SHA256=af604aa5b337725872651067a819ebc03aa298685572b0b2ad5343c786faad0a
ARG BCUTIL_FIPS_VERSION=2.1.8
ARG BCUTIL_FIPS_SHA256=f44904f61552c823bcc3686a24052ee3135212d547754eaa2ff6532e210103cb
ARG BCPKIX_FIPS_VERSION=2.1.13
ARG BCPKIX_FIPS_SHA256=cf161ba2f6b4505816f4661663b3e0771184a50ee5b178a0018c817b336f0e5c
ARG MAVEN_BASE=https://repo1.maven.org/maven2/org/bouncycastle

WORKDIR /tmp/bcfips

# Each jar is checked against a SHA-256 recorded here when its version was
# bumped, not against a checksum fetched from the same place as the jar: one
# fetched beside it proves only that the download completed. An unverified
# crypto provider is worse than no crypto provider.
RUN set -eu; \
    for spec in \
      "bc-fips:${BC_FIPS_VERSION}:${BC_FIPS_SHA256}" \
      "bctls-fips:${BCTLS_FIPS_VERSION}:${BCTLS_FIPS_SHA256}" \
      "bcutil-fips:${BCUTIL_FIPS_VERSION}:${BCUTIL_FIPS_SHA256}" \
      "bcpkix-fips:${BCPKIX_FIPS_VERSION}:${BCPKIX_FIPS_SHA256}" ; do \
      artifact="${spec%%:*}"; rest="${spec#*:}"; version="${rest%%:*}"; sha256="${rest#*:}"; \
      url="${MAVEN_BASE}/${artifact}/${version}/${artifact}-${version}.jar"; \
      echo "fetching ${artifact}-${version}.jar"; \
      curl -fsSLO "${url}"; \
      echo "${sha256}  ${artifact}-${version}.jar" | sha256sum -c -; \
    done

# ---------------------------------------------------------------------------
# Stage 2: the login theme, checked against the Keycloak it extends
#
# themes/guardian/login/login.ftl is upstream's keycloak.v2 login.ftl with the
# system-use notice (AC-8) added. A copy falls behind quietly -- upstream fixes
# its page and ours keeps the old one -- so the build stops when the Keycloak
# above ships any other login.ftl than the one it was copied from. Take the new
# one, put the guardian blocks back, and record its SHA-256 here.
# ---------------------------------------------------------------------------
FROM ${KEYCLOAK_IMAGE} AS upstream

FROM ${DEBIAN_BASE} AS theme

RUN apt-get update \
 && apt-get install -y --no-install-recommends unzip \
 && rm -rf /var/lib/apt/lists/*

ARG UPSTREAM_LOGIN_FTL_SHA256=c9ec5c28a14aa30f0d6887044f431c2c04cbe1ad7732c1bf4a1c3c89250efe31

COPY --from=upstream /opt/keycloak/lib/lib/main/org.keycloak.keycloak-themes-[0-9]*.jar /tmp/
RUN set -eu; \
    unzip -p /tmp/org.keycloak.keycloak-themes-*.jar theme/keycloak.v2/login/login.ftl > /tmp/login.ftl; \
    if ! echo "${UPSTREAM_LOGIN_FTL_SHA256}  /tmp/login.ftl" | sha256sum -c - >/dev/null 2>&1; then \
      echo "FATAL: this Keycloak's keycloak.v2 login.ftl is not the one themes/guardian/login/login.ftl was copied from." >&2; \
      echo "       Copy the new one, put the guardian blocks back, and set UPSTREAM_LOGIN_FTL_SHA256=$(sha256sum /tmp/login.ftl | cut -d' ' -f1)" >&2; \
      exit 1; \
    fi
COPY themes/ /themes/
# Whatever the checkout's umask: Keycloak runs in group root, which owns these.
RUN chmod -R u=rwX,go=rX /themes

# ---------------------------------------------------------------------------
# Stage 3: Keycloak build with FIPS strict
# ---------------------------------------------------------------------------
FROM ${KEYCLOAK_IMAGE} AS builder

USER root
COPY --from=bcfips /tmp/bcfips/*.jar /opt/keycloak/providers/

# kc.sh build bakes the provider set and DB dialect into the image so startup
# does no augmentation -- required for a read-only container filesystem.
#
# Served under /auth, because Caddy puts Keycloak and the console on one name:
# the console owns /, Keycloak /auth. Both paths are build-time options. The
# management interface (health, port 9000, never proxied) stays at /
# -- it would otherwise inherit /auth and the HEALTHCHECK below would miss it.
RUN /opt/keycloak/bin/kc.sh build \
      --db=postgres \
      --features=fips \
      --fips-mode=strict \
      --health-enabled=true \
      --http-relative-path=/auth \
      --http-management-relative-path=/

# ---------------------------------------------------------------------------
# Stage 4: runtime
# ---------------------------------------------------------------------------
FROM ${KEYCLOAK_IMAGE} AS runtime

COPY --from=builder /opt/keycloak/ /opt/keycloak/

# Themes are read at run time, not built in. Which one a realm uses is the
# realm's loginTheme: guardian, in both realm templates.
COPY --from=theme /themes/ /opt/keycloak/themes/

# No realm here: the templates in realms/ are rendered by setup.sh, per profile
# and mode, into secrets/realms/, which is mounted at import-available. The raw
# ones would not import. KC_IMPORT_REALM_FILE picks one at deploy time -- see
# docs/identity.md for brokered vs standalone.
COPY entrypoint.sh /opt/keycloak/bin/guardian-entrypoint.sh

USER root
RUN mkdir -p /opt/keycloak/data/import \
 && chown -R keycloak:root /opt/keycloak/data \
 && chmod -R g+rwX /opt/keycloak/data \
 && chmod 0755 /opt/keycloak/bin/guardian-entrypoint.sh
USER keycloak

# BCFKS is the mandatory keystore type under strict FIPS.
ENV KC_HTTPS_KEY_STORE_TYPE=bcfks
ENV KC_HTTPS_TRUST_STORE_TYPE=bcfks

# The Keycloak image carries no curl or wget, so the readiness probe is done
# with bash's /dev/tcp against the management port (9000), which is where
# --health-enabled, built in above, exposes /health/ready. start-period is
# generous because the
# first boot runs Liquibase migrations and the realm import.
# Probed every second until it first passes (--start-interval, Docker 25 and
# later; older engines ignore it), then at the interval: whatever waits on this
# being healthy starts as soon as it is, not up to an interval later.
HEALTHCHECK --interval=15s --start-interval=1s --timeout=5s --start-period=120s --retries=8 \
  CMD ["/bin/bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/9000 && printf 'GET /health/ready HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && grep -q '\"status\": \"UP\"' <&3"]

ENTRYPOINT ["/opt/keycloak/bin/guardian-entrypoint.sh"]
CMD ["start", "--optimized"]
