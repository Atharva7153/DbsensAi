FROM node:20-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production \
    PORT=5001

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    python3 \
    make \
    g++ \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY backend/package*.json /app/backend/
RUN cd /app/backend && npm install --omit=dev

COPY backend /app/backend
RUN mkdir -p /app/backend/workspaces

WORKDIR /app/backend
EXPOSE 5001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -f http://127.0.0.1:${PORT:-5001}/ping || exit 1

CMD ["node", "server.js"]
