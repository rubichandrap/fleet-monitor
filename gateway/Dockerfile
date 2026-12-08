FROM node:22-alpine

WORKDIR /app
COPY package.json server.mjs ./

RUN addgroup -S gateway && adduser -S gateway -G gateway
USER gateway

EXPOSE 8081
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8081/healthz || exit 1

CMD ["node", "server.mjs"]
