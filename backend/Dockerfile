FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.app.json tsconfig.backend.json vite.config.ts index.html ./
COPY shared ./shared
COPY backend ./backend
COPY src ./src

RUN npx prisma generate --schema backend/prisma/schema.prisma \
  && npx tsc -p tsconfig.backend.json

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist-backend ./dist-backend
COPY --from=builder /app/backend/prisma ./backend/prisma

USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist-backend/backend/src/server.js"]
