# syntax=docker/dockerfile:1.7
#
# Guardian FIPS-capable Node.js base image.
#
# Official Node.js builds do not ship the OpenSSL FIPS module. This image builds
# Node against a shared OpenSSL that loads the CMVP-validated FIPS provider.
#
# Two OpenSSL versions are involved, deliberately:
#
#   3.5.10 -- the libcrypto/libssl Node links against. Current, patched.
#   3.1.2  -- the *validated* FIPS provider module (CMVP cert #4985, valid to
#             2030-03-10). Only fips.so is taken from this build.
#
# This split is the configuration OpenSSL documents: the validated 3.1.2 provider
# is supported against any 3.x libcrypto. It avoids pinning Node to an old
# OpenSSL while keeping the cryptographic module the one NIST actually certified.
#
# Do NOT substitute the 3.0.x FIPS providers (certs #4282 / #4811). Those are
# FIPS 140-2, historical since 2026-09-21.
#
# This image is slow to build (Node from source, ~30-60 min). Build it once,
# push it to your registry, and reference it by digest from api/, mcp/, and app/.
# See docs/fips.md.

ARG DEBIAN_BASE=debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0

# ---------------------------------------------------------------------------
# Shared build toolchain (reused by openssl-lib, openssl-fips, and node-build)
# ---------------------------------------------------------------------------
FROM ${DEBIAN_BASE} AS toolchain

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential perl curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# ---------------------------------------------------------------------------
# Stage 1: build OpenSSL 3.5.10 (the runtime library)
# ---------------------------------------------------------------------------
FROM toolchain AS openssl-lib

ARG OPENSSL_LIB_VERSION=3.5.10
ARG OPENSSL_LIB_SHA256=809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03

WORKDIR /usr/src
RUN curl -fsSLO --retry 5 --retry-delay 2 --retry-all-errors "https://github.com/openssl/openssl/releases/download/openssl-${OPENSSL_LIB_VERSION}/openssl-${OPENSSL_LIB_VERSION}.tar.gz" \
 && echo "${OPENSSL_LIB_SHA256}  openssl-${OPENSSL_LIB_VERSION}.tar.gz" | sha256sum -c - \
 && tar -xzf "openssl-${OPENSSL_LIB_VERSION}.tar.gz"

# --libdir=lib keeps paths predictable across architectures (no lib64 surprise).
WORKDIR /usr/src/openssl-${OPENSSL_LIB_VERSION}
RUN ./Configure \
      --prefix=/opt/openssl \
      --openssldir=/opt/openssl/ssl \
      --libdir=lib \
      shared \
 && make -j"$(nproc)" \
 && make install_sw install_ssldirs

# ---------------------------------------------------------------------------
# Stage 2: build the validated OpenSSL 3.1.2 FIPS provider
# ---------------------------------------------------------------------------
FROM toolchain AS openssl-fips

ARG OPENSSL_FIPS_VERSION=3.1.2
ARG OPENSSL_FIPS_SHA256=a0ce69b8b97ea6a35b96875235aa453b966ba3cba8af2de23657d8b6767d6539

WORKDIR /usr/src
RUN curl -fsSLO --retry 5 --retry-delay 2 --retry-all-errors "https://github.com/openssl/openssl/releases/download/openssl-${OPENSSL_FIPS_VERSION}/openssl-${OPENSSL_FIPS_VERSION}.tar.gz" \
 && echo "${OPENSSL_FIPS_SHA256}  openssl-${OPENSSL_FIPS_VERSION}.tar.gz" | sha256sum -c - \
 && tar -xzf "openssl-${OPENSSL_FIPS_VERSION}.tar.gz"

# enable-fips is what produces providers/fips.so. Nothing else from this build
# is kept -- the module is the only validated artifact.
WORKDIR /usr/src/openssl-${OPENSSL_FIPS_VERSION}
RUN ./Configure \
      enable-fips \
      --prefix=/opt/openssl-fips \
      --openssldir=/opt/openssl-fips/ssl \
      --libdir=lib \
      shared \
 && make -j"$(nproc)" \
 && make install_fips

# ---------------------------------------------------------------------------
# Stage 3: assemble OpenSSL, run fipsinstall, build Node
# ---------------------------------------------------------------------------
FROM toolchain AS node-build

# An LTS line, never "latest", and always that line's newest release. Node's
# even-numbered lines enter LTS about six months after they ship and the odd
# ones never do, so tracking "latest" would put a runtime with a six-month
# support window under the thing that signs guardian credentials.
#
# The line moves deliberately, not with the stock base: a new major means
# re-checking the shared-OpenSSL build and the FIPS provider against it, so this
# base can stay a line behind the stock one (node:26-* there, 24 here) while
# its own line is supported. What must not lag is the release within the line,
# which is where Node's security fixes land: build-node-fips.sh warns when the
# pin is not its line's newest, and says when a newer LTS line exists.
# Bump NODE_VERSION and NODE_SHA256 together:
#
#   curl -s https://nodejs.org/dist/index.json | jq -r 'map(select(.version | startswith("v24.")))[0].version'
#   curl -s https://nodejs.org/dist/vX.Y.Z/SHASUMS256.txt | grep 'node-vX.Y.Z.tar.xz$'
ARG NODE_VERSION=24.23.0
ARG NODE_SHA256=762120ef4b869f99a4225f6b5c469a6f62e103569b4888ae0f56da82e14b404e

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 xz-utils \
 && rm -rf /var/lib/apt/lists/*

COPY --from=openssl-lib  /opt/openssl /opt/openssl
COPY --from=openssl-fips /opt/openssl-fips/lib/ossl-modules/fips.so /opt/openssl/lib/ossl-modules/fips.so

ENV LD_LIBRARY_PATH=/opt/openssl/lib
ENV OPENSSL_CONF=/opt/openssl/ssl/openssl.cnf
ENV OPENSSL_MODULES=/opt/openssl/lib/ossl-modules

# fipsinstall computes the module integrity MAC and writes fipsmodule.cnf.
# It must run against the exact fips.so that ships in the image -- a copied or
# rebuilt module invalidates the MAC and the provider refuses to load.
RUN /opt/openssl/bin/openssl fipsinstall \
      -module /opt/openssl/lib/ossl-modules/fips.so \
      -out /opt/openssl/ssl/fipsmodule.cnf \
      -provider_name fips

# Wire the FIPS provider into openssl.cnf. base provider stays active because
# non-cryptographic services (encoders, PEM handling) live there.
#
# Under both section names: the openssl CLI reads `openssl_conf`, and Node reads
# `nodejs_conf` and nothing else unless started with --openssl-shared-config.
# With `openssl_conf` alone the provider reaches the CLI and never Node, which
# runs the default provider and fails the getFips() check below.
RUN cat > /opt/openssl/ssl/openssl.cnf <<'EOF'
config_diagnostics = 1
openssl_conf = openssl_init
nodejs_conf = openssl_init

.include /opt/openssl/ssl/fipsmodule.cnf

[openssl_init]
providers = provider_sect
alg_section = algorithm_sect

[provider_sect]
fips = fips_sect
base = base_sect

[base_sect]
activate = 1

[algorithm_sect]
default_properties = fips=yes
EOF

WORKDIR /usr/src
RUN curl -fsSLO --retry 5 --retry-delay 2 --retry-all-errors "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}.tar.xz" \
 && echo "${NODE_SHA256}  node-v${NODE_VERSION}.tar.xz" | sha256sum -c - \
 && tar -xJf "node-v${NODE_VERSION}.tar.xz"

WORKDIR /usr/src/node-v${NODE_VERSION}
RUN ./configure \
      --prefix=/opt/node \
      --shared-openssl \
      --shared-openssl-includes=/opt/openssl/include \
      --shared-openssl-libpath=/opt/openssl/lib \
      --openssl-is-fips \
 && make -j"$(nproc)" \
 && make install

# ---------------------------------------------------------------------------
# Stage 4: runtime
# ---------------------------------------------------------------------------
FROM ${DEBIAN_BASE} AS runtime

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 10001 node \
 && useradd --uid 10001 --gid node --shell /usr/sbin/nologin --create-home node

COPY --from=node-build /opt/openssl /opt/openssl
COPY --from=node-build /opt/node    /opt/node

ENV PATH=/opt/node/bin:$PATH
ENV LD_LIBRARY_PATH=/opt/openssl/lib
ENV OPENSSL_CONF=/opt/openssl/ssl/openssl.cnf
ENV OPENSSL_MODULES=/opt/openssl/lib/ossl-modules
ENV NODE_ENV=production

# Fail the build if the FIPS provider is not actually active. Without this the
# image can look correct while silently running non-validated crypto.
RUN /opt/openssl/bin/openssl list -providers | grep -q "OpenSSL FIPS Provider" \
 && node -e "const c=require('crypto'); if(!c.getFips()) { console.error('FIPS not active'); process.exit(1);} console.log('FIPS active, node', process.version, process.versions.openssl)"

USER node
WORKDIR /srv/app
CMD ["node", "--version"]
