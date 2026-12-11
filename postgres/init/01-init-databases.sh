#!/usr/bin/env bash
#
# Creates the two application databases, their least-privilege roles, and the
# extensions each needs. Runs once, on an empty data directory.
#
# Keycloak and the Guardian API get separate databases and separate roles that
# cannot reach each other's data (AC-6). Neither role is a superuser; each owns
# its own database, and no other role may connect to it.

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
#
# Created without a password, so the statement the audit log keeps carries
# none: postgresql.conf logs every DDL statement whole (log_statement = 'ddl',
# and pgaudit's role class), and that log is what ships to the SIEM. The
# passwords are set after, in the same session, with both turned off for
# exactly those statements.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-SQL
	CREATE ROLE ${KEYCLOAK_DB_USER}
	  LOGIN
	  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;

	CREATE ROLE ${GUARDIAN_DB_USER}
	  LOGIN
	  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;

	SET log_statement = 'none';
	SET log_min_duration_statement = -1;
	SET log_min_error_statement = 'panic';
	SET pgaudit.log = 'none';
	ALTER ROLE ${KEYCLOAK_DB_USER} PASSWORD '${KEYCLOAK_DB_PASSWORD//\'/\'\'}';
	ALTER ROLE ${GUARDIAN_DB_USER} PASSWORD '${GUARDIAN_DB_PASSWORD//\'/\'\'}';
	RESET pgaudit.log;
	RESET log_min_error_statement;
	RESET log_min_duration_statement;
	RESET log_statement;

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

# pgcrypto is installed as the design names it; the API's column-level sealing
# is its own AES-256-GCM (api/src/crypto/seal.ts), with a key Postgres never
# holds. pgaudit is per-database so it can be tuned separately.
echo "init: configuring ${GUARDIAN_DB_NAME}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "${GUARDIAN_DB_NAME}" <<-SQL
	CREATE EXTENSION IF NOT EXISTS pgcrypto;
	CREATE EXTENSION IF NOT EXISTS pgaudit;

	REVOKE ALL ON SCHEMA public FROM PUBLIC;
	GRANT ALL ON SCHEMA public TO ${GUARDIAN_DB_USER};
SQL

# Per database, so either can be tuned alone. Neither audits reads by default
# (docs/compliance.md says how to add them for the identity store); Keycloak's
# drops `function`, since it defines none, and the values its statements bind:
# client secrets it keeps recoverable, and password hashes, which an audit log
# shipped to a SIEM must not carry.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-SQL
	ALTER DATABASE ${KEYCLOAK_DB_NAME} SET pgaudit.log = 'write, ddl, role';
	ALTER DATABASE ${KEYCLOAK_DB_NAME} SET pgaudit.log_parameter = off;
	ALTER DATABASE ${GUARDIAN_DB_NAME} SET pgaudit.log = 'write, ddl, role, function';
SQL

echo "init: complete"
