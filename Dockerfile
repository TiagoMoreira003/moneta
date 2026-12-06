FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=3210 \
    MONETA_HOST=0.0.0.0 \
    MONETA_DATA=/data \
    MONETA_SECRET_STORE=file

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY LICENSE server.js tickers.json ./
COPY lib ./lib
COPY public ./public
RUN install -d -o node -g node -m 700 /data

USER node
VOLUME /data
EXPOSE 3210
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:$PORT/api/state" || exit 1
CMD ["node", "server.js"]
