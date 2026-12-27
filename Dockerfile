FROM node:24-alpine AS builder
WORKDIR /app

COPY shared ./shared
COPY server/package*.json ./server/
COPY client/package*.json ./client/
RUN npm --prefix server ci --no-audit --no-fund && npm --prefix client ci --no-audit --no-fund

COPY server ./server
COPY client ./client
RUN npm --prefix client run build && npm --prefix server run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data

COPY --from=builder /app/server/package*.json ./server/
RUN npm --prefix server ci --omit=dev --no-audit --no-fund
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist

VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "server/dist/server/src/index.js"]
