# syntax=docker/dockerfile:1.7
#
# Guardian PostgreSQL image -- stock upstream PostgreSQL with pgaudit.
#
# Deliberately stock, not a fork. The DISA STIG for PostgreSQL is written
# against community PostgreSQL; running a patched fork (e.g. for pg_tde) would
# put the baseline's applicability in question for a control that is normally
# satisfied at the OS layer with volume encryption instead.
#
# Encryption at rest is the deployer's responsibility -- see docs/deployment.md.
# The fields that warrant protection from a privileged OS reader -- the realm
# root, every bearer -- are sealed by the API before they arrive here
# (api/src/crypto/seal.ts), with a key this database never holds. pgcrypto is
# installed as the design names it, and nothing calls it.

ARG POSTGRES_IMAGE=postgres:18.7-trixie@sha256:c699303802144847d238196173655dbbecf7a96aeca1565f2b02eb671a1f0b6b

FROM ${POSTGRES_IMAGE} AS runtime

# pgaudit is maintained per-PostgreSQL-major on its own branch, mirroring the
# PostgreSQL project's own model. Packaged from PGDG rather than built here, for
# the major the base image sets in its PG_MAJOR, so it cannot name another.
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      "postgresql-${PG_MAJOR}-pgaudit"; \
    rm -rf /var/lib/apt/lists/*

COPY conf/postgresql.conf /etc/postgresql/postgresql.conf
COPY conf/pg_hba.conf     /etc/postgresql/pg_hba.conf
COPY init/                /docker-entrypoint-initdb.d/

RUN chown -R postgres:postgres /etc/postgresql \
 && chmod 0644 /etc/postgresql/postgresql.conf \
 && chmod 0640 /etc/postgresql/pg_hba.conf \
 && chmod 0755 /docker-entrypoint-initdb.d/*.sh

# Audit output goes to a dedicated volume so it can be shipped and retained
# independently of the data directory. AU-9: audit records must survive and be
# protected separately from the data they describe.
RUN mkdir -p /var/log/postgresql \
 && chown postgres:postgres /var/log/postgresql \
 && chmod 0750 /var/log/postgresql

USER postgres

# Two halves. pg_isready on the socket, where pg_hba lets the postgres user in
# by peer, so the server is accepting connections; and a TCP connect to 5432
# that sends nothing, so it is the real server: on a first boot the image's
# init runs a temporary one that listens on the socket alone, and a probe that
# took that for ready would let Keycloak and the API start against a port
# still refusing them. pg_isready over TCP would ask pg_hba, which refuses it
# twice (with TLS and without) into the audit log at every probe; a connection
# that sends no startup packet the server drops without a word.
# Probed every second until it first passes (--start-interval, Docker 25 and
# later; older engines ignore it), then at the interval: whatever waits on this
# being healthy starts as soon as it is, not up to an interval later.
HEALTHCHECK --interval=10s --start-interval=1s --timeout=5s --start-period=30s --retries=5 \
  CMD pg_isready -q -U "${POSTGRES_USER:-postgres}" -d postgres && bash -c ': </dev/tcp/127.0.0.1/5432' || exit 1

CMD ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf"]
