# Multi-stage frontend build supporting either `business` or `ai` edition
ARG BUILD_MODE=business

FROM node:20-bookworm-slim AS builder
ARG BUILD_MODE
WORKDIR /app

COPY package*.json ./
COPY frontend/package*.json ./frontend/
COPY backend/package*.json ./backend/
RUN npm ci || npm install

COPY frontend/ ./frontend/
WORKDIR /app/frontend
ENV VITE_API_URL=""
RUN npm run build:${BUILD_MODE}

FROM nginx:1.27-alpine AS runtime
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/frontend/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:80/ > /dev/null || exit 1
