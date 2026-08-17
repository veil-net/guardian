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
# pgcrypto is enabled here for column-level encryption of the few fields where
# protection from a privileged OS reader is actually warranted.

ARG POSTGRES_IMAGE=postgres:18.6-bookworm@sha256:7d2695c3aa88e792e8b3b233e7e4adb296a20412c6c0ca361e3edaaacfada108

FROM ${POSTGRES_IMAGE} AS runtime

ARG PG_MAJOR=18

# pgaudit is maintained per-PostgreSQL-major on its own branch, mirroring the
# PostgreSQL project's own model. Packaged from PGDG rather than built here.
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

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
  CMD pg_isready -U "${POSTGRES_USER:-postgres}" -d postgres || exit 1

CMD ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf"]
