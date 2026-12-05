FROM node:24-bookworm-slim AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS dependencies
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci && npm run prisma:generate

FROM dependencies AS migrate
USER node
CMD ["npm", "run", "db:migrate:deploy"]

FROM dependencies AS build
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM base AS runtime
ENV NODE_ENV=production PORT=5000 UPLOAD_DIR=/app/uploads
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN mkdir -p "$UPLOAD_DIR" && chown node:node "$UPLOAD_DIR"
USER node
EXPOSE 5000
CMD ["node", "dist/server.js"]
