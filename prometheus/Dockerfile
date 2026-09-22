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
ARG PROMETHEUS_VERSION=3.8.1

FROM prom/prometheus:v${PROMETHEUS_VERSION}

COPY prometheus.yml /etc/prometheus/prometheus.yml

EXPOSE 9090

CMD [ "--config.file=/etc/prometheus/prometheus.yml", \
      "--storage.tsdb.path=/prometheus", \
      "--storage.tsdb.retention.time=90d", \
      "--web.listen-address=0.0.0.0:9090", \
      "--web.enable-lifecycle=false" ]
