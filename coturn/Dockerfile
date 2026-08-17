# syntax=docker/dockerfile:1.7
#
# Guardian's STUN/TURN server.
#
# VeilNet's data path is WebRTC: peers need STUN to learn their own reflexive
# address, and TURN to relay when both ends sit behind NAT that will not
# cooperate. Running both here is what makes a self-hosted VeilNet independent
# -- with this in place nothing in the data path resolves to a third party, and
# no packet leaves the deployment's own infrastructure to establish a session.
#
# The upstream image already runs as nobody:nogroup and carries no shell
# utilities worth speaking of, so this adds only the config location and a
# healthcheck. Configuration is rendered by setup.sh and mounted read-only,
# following the same rule as the leaf node: generated once, at deploy time, in
# one place.

ARG COTURN_VERSION=4.7

FROM coturn/coturn:${COTURN_VERSION}-alpine

# The upstream binary carries `cap_net_bind_service=ep` as a file capability.
# Under `cap_drop: ALL` the kernel refuses to exec a file-capability binary at
# all -- the container dies with "Operation not permitted" before turnserver
# prints a line, which reads like a broken image rather than a policy decision.
#
# Stripping it rather than granting the capability back: every port this
# deployment uses is above 1024, so nothing here needs to bind a privileged one.
# The compose file can then keep dropping everything.
USER root
RUN apk add --no-cache libcap \
 && setcap -r /usr/bin/turnserver \
 && apk del libcap
USER nobody:nogroup

# turnutils_stunclient is shipped in the image and speaks the protocol properly,
# so the probe exercises a real STUN binding request rather than a TCP handshake
# -- a listening socket that has stopped answering bindings is exactly the
# failure a port check would miss.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD turnutils_stunclient 127.0.0.1 >/dev/null 2>&1 || exit 1

# 3478 STUN/TURN over UDP and TCP
# 5349 TURN over TLS
# The relay port range is published by compose rather than declared here: it is
# a deployment decision that has to match turnserver.conf, and duplicating it
# would give it two places to be wrong.
EXPOSE 3478/udp 3478/tcp 5349/udp 5349/tcp

CMD ["-c", "/etc/coturn/turnserver.conf"]
