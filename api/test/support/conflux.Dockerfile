# A machine, for the node half of the exchange.
#
# systemd, because the property worth testing is that a machine which was up
# before is up again afterwards with nothing typed — and restarting the
# container is the reboot. It is the same image conflux's own integration tests
# use, for the same reason.
#
# Built from the conflux checkout, so what runs is the binary that repository
# produces rather than a release that may predate the change under test.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0

RUN apt-get update && apt-get install -y --no-install-recommends \
        systemd systemd-sysv ca-certificates iproute2 iputils-ping dbus \
    && rm -rf /var/lib/apt/lists/* \
    # A container needs none of these and several fail noisily without a real
    # machine underneath.
    && rm -f /lib/systemd/system/multi-user.target.wants/* \
             /etc/systemd/system/*.wants/* \
             /lib/systemd/system/local-fs.target.wants/* \
             /lib/systemd/system/sockets.target.wants/*udev* \
             /lib/systemd/system/sockets.target.wants/*initctl* \
             /lib/systemd/system/sysinit.target.wants/systemd-tmpfiles-setup* \
             /lib/systemd/system/systemd-update-utmp*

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
