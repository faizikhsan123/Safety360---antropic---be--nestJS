# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN PUPPETEER_SKIP_DOWNLOAD=1 npm ci
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
# --no-install: only the prisma CLI pinned by package-lock.json may run, never one fetched from the registry
RUN npx --no-install prisma generate && npm run build

FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    PUPPETEER_SKIP_DOWNLOAD=1 \
    CHROMIUM_PATH=/usr/bin/chromium
# M10b: Chromium for the PDF export (Puppeteer drives the system browser; no browser download at npm ci) and fonts for the text.
RUN apk add --no-cache chromium font-noto font-noto-emoji ttf-dejavu
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
# The Prisma client is generated in the build stage and travels inside dist/generated; its wasm runtime comes from the
# @prisma/client package installed here. No `prisma generate` (and no registry download) happens in the runtime image.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
# Private upload root (attachments, tech-docs, export temp files). Mount a named volume or bind mount here: with a read-only root
# filesystem this is the only place the API writes besides tmpfs /tmp. The directory is owned by the unprivileged user.
ENV STORAGE_ROOT=/data/storage
RUN mkdir -p /data/storage && chown -R node:node /data
VOLUME ["/data/storage"]
USER node
EXPOSE 8004
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8004/health || exit 1
CMD ["node", "dist/main.js"]
