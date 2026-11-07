# A machine, for the node half of the exchange.
#
# systemd, because the property worth testing is that a machine which was up
# before is up again afterwards with nothing typed — and restarting the
# container is the reboot. It is the same image conflux's own integration tests
# use, for the same reason.
#
# Built from the conflux checkout, so what runs is the binary that repository
# produces rather than a release that may predate the change under test.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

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

STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd"]
