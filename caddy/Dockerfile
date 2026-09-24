# syntax=docker/dockerfile:1.7
#
# Guardian Edge -- Caddy, the one door into this stack.
#
# Every other service is on the compose networks only. This is the single
# published port: operators' browsers, Keycloak's sign-in pages, nodes renewing
# their credentials and nodes exporting telemetry all arrive here, on 443, under
# one name and one certificate. See Caddyfile for what goes where.
#
# Unprivileged, on a high port. The stock image binds 443 by giving the binary a
# file capability, which no-new-privileges (docker-compose.yml's hardening block)
# rightly refuses to honour -- so it listens on 8443 as a plain user, and compose
# publishes the host's 443 onto that.

ARG CADDY_IMAGE=caddy:2.11.4-alpine@sha256:6aeddd44c3078b0f9a35206472a11420648a79c184603ef95957d0a20044cb2b

FROM ${CADDY_IMAGE}

# /data holds what Caddy keeps between restarts -- ACME certificates when that
# mode is chosen, OCSP staples, locks. A named volume takes the ownership of the
# directory it is mounted over when first created, so owning it here is what
# makes the volume writable to the unprivileged user.
# The stock binary carries a file capability (cap_net_bind_service) for binding
# 443. Under cap_drop: ALL the kernel refuses to exec a file whose capabilities
# it cannot grant, so the binary is replaced by a plain copy -- `install` does
# not carry the extended attribute across -- which needs nothing on 8443.
RUN install -m 0755 /usr/bin/caddy /usr/bin/caddy.plain \
 && mv /usr/bin/caddy.plain /usr/bin/caddy \
 && addgroup -S -g 10080 edge \
 && adduser -S -D -H -u 10080 -G edge edge \
 && mkdir -p /data/caddy /config/caddy \
 && chown -R edge:edge /data /config

COPY Caddyfile /etc/caddy/Caddyfile

USER edge
EXPOSE 8443

# The admin endpoint answers on the container's own loopback only.
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=4 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:2019/config/"]
