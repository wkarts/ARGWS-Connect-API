ARG NODE_IMAGE=ghcr.io/wkarts/argws-connect-node:22-bookworm-slim
ARG APP_VERSION=1.0.0
FROM ${NODE_IMAGE}
ARG APP_VERSION
ENV NODE_ENV=production \
    NODE_OPTIONS=--enable-source-maps \
    SPEECH_PROVIDER=openai \
    CONNECT_API_VERSION=${APP_VERSION}
WORKDIR /opt/connect-speech
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY src ./src
COPY scripts/cloud-smoke.cjs ./scripts/cloud-smoke.cjs
RUN chown -R node:node /opt/connect-speech
USER node
LABEL org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.title="Connect API Transcription Service" \
      org.opencontainers.image.description="Optional cloud transcription with bounded normalization" \
      org.opencontainers.image.source="https://github.com/wkarts/ARGWS-Connect-API"
ENTRYPOINT ["node", "src/service.js"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD test -f /tmp/transcription-service.ready
