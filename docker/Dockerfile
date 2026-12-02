# Reproducible Linux build + verification environment for wasm-fop (amd64 and arm64).
#   docker build -t wasm-fop-build -f docker/Dockerfile .
#   scripts/docker-verify.sh        (builds the image if needed and runs npm run verify inside)
FROM node:24-bookworm

ARG GRAALVM_RELEASE=25i6
ARG GRAALVM_VERSION=25.0.5.1
ARG BINARYEN_VERSION=133
ARG PLAYWRIGHT_VERSION=1.65.2

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl ghostscript imagemagick \
 && rm -rf /var/lib/apt/lists/*

# Oracle GraalVM (Web Image is only in Oracle GraalVM, not CE) and Binaryen, pinned
RUN set -eux; \
    case "$(dpkg --print-architecture)" in \
      amd64) g=x64; b=x86_64 ;; \
      arm64) g=aarch64; b=aarch64 ;; \
      *) echo "unsupported architecture"; exit 1 ;; \
    esac; \
    curl -fsSL "https://gds.oracle.com/download/graal/${GRAALVM_RELEASE}/archive/graalvm-jdk-${GRAALVM_RELEASE}-${GRAALVM_VERSION}_linux-${g}_bin.tar.gz" | tar xz -C /opt; \
    mv /opt/graalvm-* /opt/graalvm; \
    curl -fsSL "https://github.com/WebAssembly/binaryen/releases/download/version_${BINARYEN_VERSION}/binaryen-version_${BINARYEN_VERSION}-${b}-linux.tar.gz" | tar xz -C /opt; \
    mv /opt/binaryen-version_* /opt/binaryen

ENV JAVA_HOME=/opt/graalvm \
    PATH=/opt/graalvm/bin:/opt/binaryen/bin:$PATH \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# Browsers + their system libraries for the browser part of verify
RUN npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium firefox webkit \
 && corepack enable

WORKDIR /work
