# syntax=docker/dockerfile:1.7
#
# Guardian's VeilNet leaf node.
#
# A stock nats-server running the config the traveller rendered when this node
# was enrolled. Nothing is built in and nothing is templated here: the config
# and the leaf credential arrive in the enrolment bundle, are unpacked by
# setup.sh, and are mounted read-only. That is deliberate -- a config assembled
# in two places can disagree with itself, and the bundle is the copy the
# traveller believes it issued.
#
# The server runs in **config mode**: no operator, no resolver, and no account
# JWT on this host. A self-hoster needs no operator trust of their own -- the
# traveller validates this node's leaf connection, and this server validates
# only what the bundle told it about locally. The one secret in the config is
# the password for the account holding the API's auth callout, and that account
# carries no traffic.

ARG NATS_VERSION=2.14

FROM nats:${NATS_VERSION}-alpine

# The upstream image runs as root and defines no unprivileged account. A
# message broker that terminates connections from the network has no business
# doing so as uid 0.
#
# 10002 is chosen to sit alongside the 10001 the application images use, and is
# what setup.sh chowns the staged config volume to. Changing it here without
# changing it there makes the server unable to read its own config.
RUN addgroup -g 10002 -S nats \
 && adduser -u 10002 -S -G nats nats \
 && mkdir -p /etc/nats \
 && chown -R 10002:10002 /etc/nats

USER 10002:10002

# 4222 clients (conflux, and the API's auth callout)
# 8222 monitoring -- never published; the healthcheck below is the only reader
EXPOSE 4222 8222

# /healthz reports the server's own readiness, which on a leaf includes whether
# its outbound connection to the traveller is up. A plain TCP check on 4222
# would report healthy for a node that is running but isolated.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:8222/healthz || exit 1

# Inherited from the base image, restated because the path is load-bearing:
# setup.sh writes the bundle's rendered config to exactly this location.
CMD ["nats-server", "--config", "/etc/nats/nats-server.conf"]
