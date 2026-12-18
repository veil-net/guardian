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

ARG CADDY_IMAGE=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
ARG CADDY_BUILDER_IMAGE=caddy:2.11.9-builder-alpine@sha256:9b3b78b3c3217d80a9c3b1ed0bef225f88a08b13b6ab49d2acb9c25236ce2d8b
# Apache-2.0 per-IP sliding-window rate limiter for Keycloak login/token POSTs.
ARG CADDY_RATELIMIT_REF=5625512f24f6f59d6f64fb3aafe5eecff0b286db

FROM ${CADDY_BUILDER_IMAGE} AS builder
ARG CADDY_RATELIMIT_REF
RUN mkdir -p /out \
 && xcaddy build \
    --with "github.com/mholt/caddy-ratelimit@${CADDY_RATELIMIT_REF}" \
    --output /out/caddy

FROM ${CADDY_IMAGE} AS stage

# /data holds what Caddy keeps between restarts -- ACME certificates when that
# mode is chosen, OCSP staples, locks. A named volume takes the ownership of the
# directory it is mounted over when first created, so owning it here is what
# makes the volume writable to the unprivileged user.
# Both the stock binary and xcaddy's output carry a file capability
# (cap_net_bind_service) for binding 443. Under cap_drop: ALL +
# no-new-privileges the kernel refuses to exec a file whose capabilities it
# cannot grant, so replace it via `install` (which copies bytes without
# extended attributes) and verify no file capabilities remain.
COPY --from=builder --chmod=0755 /out/caddy /usr/bin/caddy.plain
RUN rm -f /usr/bin/caddy \
 && install -m 0755 /usr/bin/caddy.plain /usr/bin/caddy \
 && rm -f /usr/bin/caddy.plain \
 && test -z "$(getcap /usr/bin/caddy)" \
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
