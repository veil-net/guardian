# syntax=docker/dockerfile:1.7
#
# The OTLP collector every node in this tree exports to.
#
# **Apache-2.0, and that is not incidental.** The obvious stack here is Grafana
# plus Loki plus Tempo, and all three are AGPLv3 -- Grafana since 2021. This
# deployment already rejected Zitadel by name for exactly that, because AGPL's
# network clause is restricted or prohibited in much defence procurement, and
# the same argument disqualifies the same way. See docs/architecture.md.
#
# contrib rather than core, for one extension: `bearertokenauth`, which takes a
# file of per-node tokens and re-reads it as guardian rewrites it. Core ships no
# server-side authenticator that can tell two callers apart.
#
# Pinned by digest, as every base image here is: a tag can be moved.
ARG COLLECTOR_IMAGE=otel/opentelemetry-collector-contrib:0.163.1@sha256:1175b03003053962012f5a231f5567f66a3e8fdb960c7835c0e48f7aa1555806

FROM ${COLLECTOR_IMAGE}

# Baked in, not mounted. The configuration is part of what is accredited, and a
# collector whose config arrives from a bind mount is one whose behaviour is not
# in the image that was reviewed.
COPY config.yaml /etc/otelcol-contrib/config.yaml

# 4317 OTLP/gRPC -- what anchord dials. 8889 is the Prometheus scrape surface,
# on the internal network only.
EXPOSE 4317 8889

CMD ["--config", "/etc/otelcol-contrib/config.yaml"]
