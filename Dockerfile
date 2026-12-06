FROM alpine:3.21 AS production-deps

WORKDIR /app

RUN apk add --no-cache nodejs npm

COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && find node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.ts' -o -name '*.md' -o -iname 'LICENSE*' -o -iname 'CHANGELOG*' \) -delete \
    && find node_modules -type d \( -name 'test' -o -name 'tests' -o -name '__tests__' -o -name 'docs' -o -name 'example' -o -name 'examples' -o -name '.github' \) -prune -exec rm -rf {} +

FROM production-deps AS build

RUN npm ci --prefer-offline --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src
RUN npm run build \
    && find dist -name '*.map' -delete

FROM alpine:3.21 AS runtime

ENV NODE_ENV=production \
    PORT=5000 \
    PM2_HOME=/tmp/.pm2

WORKDIR /app

RUN apk add --no-cache nodejs \
    && addgroup -S -g 10001 app \
    && adduser -S -u 10001 -G app app

COPY --from=production-deps --chown=10001:10001 /app/node_modules ./node_modules
COPY --chown=10001:10001 package.json ecosystem.config.cjs ./
COPY --from=build --chown=10001:10001 /app/dist ./dist

USER 10001:10001

EXPOSE 5000

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-5000}/api/health" || exit 1

CMD ["./node_modules/.bin/pm2-runtime", "ecosystem.config.cjs", "--env", "production"]
