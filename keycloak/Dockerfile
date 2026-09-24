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

ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.7.1@sha256:f1f1f01e472c8a78df40d8f2a49a925274eda4d3d80d5f6edbb5c880ee3c01c6
ARG DEBIAN_BASE=debian:bookworm-slim@sha256:abd67ffcfa541b485a3dff59865ab629aa048a6c613e639d36e7456b0b229241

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

# Versions are independent per artifact -- they do not move in lockstep.
ARG BC_FIPS_VERSION=2.1.0
ARG BCTLS_FIPS_VERSION=2.1.20
ARG BCUTIL_FIPS_VERSION=2.1.4
ARG BCPKIX_FIPS_VERSION=2.1.9
ARG MAVEN_BASE=https://repo1.maven.org/maven2/org/bouncycastle

WORKDIR /tmp/bcfips

# Each jar is fetched with its published .sha1 from Maven Central and verified.
# An unverified crypto provider is worse than no crypto provider.
RUN set -eu; \
    for spec in \
      "bc-fips:${BC_FIPS_VERSION}" \
      "bctls-fips:${BCTLS_FIPS_VERSION}" \
      "bcutil-fips:${BCUTIL_FIPS_VERSION}" \
      "bcpkix-fips:${BCPKIX_FIPS_VERSION}" ; do \
      artifact="${spec%%:*}"; version="${spec##*:}"; \
      url="${MAVEN_BASE}/${artifact}/${version}/${artifact}-${version}.jar"; \
      echo "fetching ${artifact}-${version}.jar"; \
      curl -fsSLO "${url}"; \
      curl -fsSL  "${url}.sha1" -o "${artifact}-${version}.jar.sha1"; \
      echo "$(cat ${artifact}-${version}.jar.sha1)  ${artifact}-${version}.jar" | sha1sum -c -; \
    done; \
    rm -f *.sha1

# ---------------------------------------------------------------------------
# Stage 2: Keycloak build with FIPS strict
# ---------------------------------------------------------------------------
FROM ${KEYCLOAK_IMAGE} AS builder

USER root
COPY --from=bcfips /tmp/bcfips/*.jar /opt/keycloak/providers/

ENV KC_DB=postgres
ENV KC_FEATURES=fips
ENV KC_HEALTH_ENABLED=true
ENV KC_METRICS_ENABLED=true

# kc.sh build bakes the provider set and DB dialect into the image so startup
# does no augmentation -- required for a read-only container filesystem.
#
# Served under /auth, because Caddy puts Keycloak and the console on one name:
# the console owns /, Keycloak /auth. Both paths are build-time options. The
# management interface (health and metrics, port 9000, never proxied) stays at /
# -- it would otherwise inherit /auth and the HEALTHCHECK below would miss it.
RUN /opt/keycloak/bin/kc.sh build \
      --db=postgres \
      --features=fips \
      --fips-mode=strict \
      --health-enabled=true \
      --metrics-enabled=true \
      --http-relative-path=/auth \
      --http-management-relative-path=/

# ---------------------------------------------------------------------------
# Stage 3: runtime
# ---------------------------------------------------------------------------
FROM ${KEYCLOAK_IMAGE} AS runtime

COPY --from=builder /opt/keycloak/ /opt/keycloak/

# Realm definitions. Which one is imported is chosen at deploy time by
# KC_IMPORT_REALM_FILE -- see docs/identity.md for brokered vs standalone.
COPY realms/ /opt/keycloak/data/import-available/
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
# KC_HEALTH_ENABLED exposes /health/ready. start-period is generous because the
# first boot runs Liquibase migrations and the realm import.
HEALTHCHECK --interval=15s --timeout=5s --start-period=120s --retries=8 \
  CMD ["/bin/bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/9000 && printf 'GET /health/ready HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && grep -q '\"status\": \"UP\"' <&3"]

ENTRYPOINT ["/opt/keycloak/bin/guardian-entrypoint.sh"]
CMD ["start", "--optimized"]
