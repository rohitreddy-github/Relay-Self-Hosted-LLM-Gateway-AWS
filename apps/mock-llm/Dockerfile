# Build from the repository root: docker build -f apps/mock-llm/Dockerfile .
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/mock-llm/package.json apps/mock-llm/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --ignore-scripts
COPY packages/shared packages/shared
COPY apps/mock-llm apps/mock-llm
RUN pnpm --filter "@relay/mock-llm..." run build \
  && pnpm --filter @relay/mock-llm deploy --prod --ignore-scripts /app

FROM node:22-alpine
ENV NODE_ENV=production PORT=4000
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=5s --timeout=3s --retries=10 CMD wget -qO- http://127.0.0.1:4000/healthz || exit 1
CMD ["node", "dist/index.js"]
