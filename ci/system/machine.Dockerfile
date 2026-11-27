# A machine for the system suite: systemd, conflux, and a few services to
# exchange data over the overlay with.
#
# systemd as PID 1, as api/test/support/conflux.Dockerfile has it and for the
# same reason: restarting the container is the reboot, and what comes back up
# with nothing typed is the property worth testing.
#
# conflux is the one run.sh was given, copied into this build's context: CI's
# build around the pair pinned to the CI tree (ci/conflux-build.sh), so it
# accepts exactly the tree the suite's credential belongs to.
#
# nftables because a machine told to serve a network is a router, and anchor
# sets the host up to forward with nft (anchor's internal/hostsetup).
#
# The services (guardian-*.service) are installed and left disabled; the suite
# turns on the ones a machine plays, with /etc/guardian-system/machine.env
# naming its overlay address and its traffic targets. Every one binds to the
# overlay address alone, so an answer proves the overlay carried it.
ARG DEBIAN_BASE=debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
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

# conflux's unit names User=root and Group=root, so systemd switches to root
# before it starts conflux, keeping CAP_SYS_ADMIN for the unit's sandbox --
# which a container without that capability refuses ("Failed to keep
# CAP_SYS_ADMIN", status 217/USER). Unset, a system service runs as root all
# the same, and every other line of conflux's unit holds as conflux wrote it.
# Under /usr/local/lib, the image's own: conflux removes the drop-ins in /etc
# and /run, an administrator's, so the unit that runs is the one it wrote.
RUN mkdir -p /usr/local/lib/systemd/system/conflux.service.d \
    && printf '[Service]\nUser=\nGroup=\n' > /usr/local/lib/systemd/system/conflux.service.d/container.conf

STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd"]
