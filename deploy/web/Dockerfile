# Self-hosted web build of the app (PWA) + reverse proxy to the API. Independent from mobile/Dockerfile (Railway).
# Build context is the repository root:
#   docker build -f deploy/web/Dockerfile .
# EXPO_PUBLIC_API_URL is baked into the bundle at build time and defaults to same-origin /api
# (proxied by Caddy to the api container). Override only when hosting the API on another domain.
FROM node:24-alpine AS build
WORKDIR /app
COPY mobile/package.json mobile/package-lock.json ./
# postinstall copies the MapLibre worker into public/.
COPY mobile/scripts ./scripts
RUN npm ci --no-audit --no-fund
COPY mobile/ .
ARG EXPO_PUBLIC_API_URL=/api
ENV EXPO_PUBLIC_API_URL=$EXPO_PUBLIC_API_URL
ARG EXPO_PUBLIC_MAP_THEME=
ENV EXPO_PUBLIC_MAP_THEME=$EXPO_PUBLIC_MAP_THEME
RUN npx expo export --platform web --output-dir dist

FROM caddy:2-alpine
COPY deploy/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
# 80 for HTTP; 443 only matters when SITE_ADDRESS is a domain (automatic HTTPS).
EXPOSE 80 443
