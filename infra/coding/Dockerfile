FROM node:22-bookworm-slim

ARG OPENCODE_VERSION=1.19.0
# Required: SHA-256 of the official opencode-linux-x64.tar.gz release asset.
ARG OPENCODE_SHA256
RUN test "$OPENCODE_VERSION" = "1.19.0" && test -n "$OPENCODE_SHA256" \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git python3 procps \
    && curl --fail --location --silent --show-error "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-x64.tar.gz" -o /tmp/opencode.tar.gz \
    && echo "$OPENCODE_SHA256  /tmp/opencode.tar.gz" | sha256sum --check --status \
    && tar -xzf /tmp/opencode.tar.gz -C /usr/local/bin opencode \
    && rm /tmp/opencode.tar.gz && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1001 --shell /bin/sh coder \
    && mkdir -p /var/lib/hush-coding /workspace /opt/hush-coding/config \
    && chmod 700 /var/lib/hush-coding \
    && corepack enable \
    && npm install --prefix /opt/hush-coding/config --ignore-scripts --no-audit --no-fund "@opencode-ai/plugin@${OPENCODE_VERSION}"
COPY control.py /opt/hush-coding/control.py
RUN chmod 755 /opt/hush-coding/control.py \
    && test "$(opencode --version)" = "$OPENCODE_VERSION"
WORKDIR /workspace
