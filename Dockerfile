# ---- build stage: compile the browser client --------------------------------
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/engine/package.json packages/engine/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
RUN npm ci
COPY tsconfig.base.json ./
COPY packages packages
RUN npm run build

# ---- runtime stage: game server + static client ------------------------------
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=8080 \
    CLIENT_DIR=/app/packages/client/dist \
    DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/engine/package.json packages/engine/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
RUN npm ci --omit=dev --workspace @hexsettle/server --workspace @hexsettle/engine --include-workspace-root \
    && npm cache clean --force
COPY tsconfig.base.json ./
COPY packages/engine packages/engine
COPY packages/server packages/server
COPY --from=build /app/packages/client/dist packages/client/dist
# saved games and the usage counts for the review page live here, on a volume
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
# The server runs from TypeScript source through tsx, the same way `npm start` does.
CMD ["node_modules/.bin/tsx", "packages/server/src/index.ts"]
