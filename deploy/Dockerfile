# Guardian deployment bundle -- minimal scratch image carrying the compose file,
# settings template, jurisdiction profiles, and Keycloak realm templates that
# setup.sh needs when run standalone (without a repository checkout).
#
# No `# syntax=` directive so BuildKit requires zero network access even on a
# cold cache.
#
# Build from the repository root:
#   docker build -f deploy/Dockerfile -t ghcr.io/veil-net/guardian/deploy:latest .
#
# deploy/Dockerfile.dockerignore restricts the build context to these exact
# files so no secrets, binaries, git metadata, or source trees enter the image.

FROM scratch

COPY docker-compose.yml /deploy/docker-compose.yml
COPY .env.example /deploy/.env.example
COPY profiles/*.env /deploy/profiles/
COPY keycloak/realms/standalone.json /deploy/keycloak/realms/standalone.json
COPY keycloak/realms/brokered.json /deploy/keycloak/realms/brokered.json
