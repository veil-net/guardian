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

ARG CADDY_IMAGE=caddy:2.11.9-alpine@sha256:0bbb055bda6793c999bde78b1b5ce3e89f829fb031af2cf50056ea1246559fee

FROM ${CADDY_IMAGE} AS stage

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

# One layer: the stock image's files with the plain binary in place of the one
# carrying the capability. On top of the stock image instead, the replaced
# binary would stay in the layer beneath and the image would carry both, about
# 70 MB of it twice. What the stock image declares is declared again here.
FROM scratch
COPY --from=stage / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    XDG_CONFIG_HOME=/config \
    XDG_DATA_HOME=/data
WORKDIR /srv

COPY Caddyfile /etc/caddy/Caddyfile

USER edge
EXPOSE 8443

# The admin endpoint answers on the container's own loopback only.
# Probed every second until it first passes (--start-interval, Docker 25 and
# later; older engines ignore it), then at the interval: whatever waits on this
# being healthy starts as soon as it is, not up to an interval later.
HEALTHCHECK --interval=15s --start-interval=1s --timeout=5s --start-period=10s --retries=4 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:2019/config/"]

CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
