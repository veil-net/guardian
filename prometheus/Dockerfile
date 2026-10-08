# syntax=docker/dockerfile:1.7
#
# Where the anchor_* metrics are kept.
#
# **Prometheus, Apache-2.0, CNCF graduated.** VictoriaMetrics is the real
# alternative and is better at retention and disk at fleet scale; it is not
# chosen here because Prometheus has the longer accreditation track record and
# this deployment's fleet is machines rather than microservices. A deployment
# that outgrows it swaps this one image. See docs/observability.md.
#
# No dashboard product. Grafana and Perses were both considered: Grafana is
# AGPLv3 and disqualified by the same argument that rejected Zitadel, and Perses
# is a fourth container with a second UI to authenticate and accredit for
# something guardian's own app has to do anyway.
#
# Pinned by digest, as every base image here is: a tag can be moved.
ARG PROMETHEUS_IMAGE=prom/prometheus:v3.15.0@sha256:efd719c99d83b060d9daefdcf00360461adf279f45ef5391f8d111892118753e

FROM ${PROMETHEUS_IMAGE}

COPY prometheus.yml /etc/prometheus/prometheus.yml

EXPOSE 9090

# The lifecycle and admin APIs are off by default and are deliberately not
# turned on: they can delete series and reload configuration over HTTP, and
# nothing here needs either. Passing `--web.enable-lifecycle=false` to say so
# explicitly is not an option -- Prometheus's flag parser refuses `=false` on a
# boolean and exits with "unexpected false", which is a container that never
# starts for a flag that was trying to state the default.
CMD [ "--config.file=/etc/prometheus/prometheus.yml", \
      "--storage.tsdb.path=/prometheus", \
      "--storage.tsdb.retention.time=90d", \
      "--web.listen-address=0.0.0.0:9090" ]
