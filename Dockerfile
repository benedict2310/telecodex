FROM node:22-alpine AS build

RUN apk add --no-cache git bash

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
RUN pnpm run build && pnpm prune --prod

FROM node:22-alpine

RUN apk add --no-cache git bash

ENV HOME=/home/telecodex \
  NODE_ENV=production

WORKDIR /app

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

RUN adduser -D -u 1001 telecodex \
  && mkdir -p /workspace /home/telecodex/.codex \
  && chown -R telecodex:telecodex /workspace /home/telecodex

USER telecodex

CMD ["node", "dist/index.js"]
