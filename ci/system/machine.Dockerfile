# A machine for the system suite: systemd, conflux, and a few services to
# exchange data over the overlay with.
#
# systemd as PID 1, as api/test/support/conflux.Dockerfile has it and for the
# same reason: restarting the container is the reboot, and what comes back up
# with nothing typed is the property worth testing.
#
# conflux is the published release, checked against ci/system/conflux.lock.json
# by run.sh before it is copied into this build's context: a pinned build, so it
# accepts exactly the production-chained tree the suite's credential belongs to.
#
# nftables because a machine told to serve a network is a router, and anchor
# sets the host up to forward with nft (anchor's internal/hostsetup).
#
# The services (guardian-*.service) are installed and left disabled; the suite
# turns on the ones a machine plays, with /etc/guardian-system/machine.env
# naming its overlay address and its traffic targets. Every one binds to the
# overlay address alone, so an answer proves the overlay carried it.
ARG DEBIAN_BASE=debian:bookworm-slim@sha256:7c7b2c966bc9ee8cedfeef67e0e279108992c77681fa595db4a9d65c06ccc587
FROM ${DEBIAN_BASE}

RUN apt-get update && apt-get install -y --no-install-recommends \
        systemd systemd-sysv dbus ca-certificates iproute2 iputils-ping \
        busybox curl socat dnsmasq-base dnsutils nftables \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /lib/systemd/system/multi-user.target.wants/* \
             /etc/systemd/system/*.wants/* \
             /lib/systemd/system/local-fs.target.wants/* \
             /lib/systemd/system/sockets.target.wants/*udev* \
             /lib/systemd/system/sockets.target.wants/*initctl* \
             /lib/systemd/system/sysinit.target.wants/systemd-tmpfiles-setup* \
             /lib/systemd/system/systemd-update-utmp* \
    && mkdir -p /etc/guardian-system /srv/www \
    && touch /etc/guardian-system/machine.env

COPY guardian-http.service guardian-echo.service guardian-dns.service guardian-traffic.service /etc/systemd/system/
COPY guardian-traffic /usr/local/bin/guardian-traffic
COPY conflux /usr/local/bin/conflux
# The pinned anchord/anchorctl pair, for the operator's workstation in
# 93-cli-control: an anchor of its own, started from the CLI.
COPY anchord anchorctl /usr/local/bin/

STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd"]
