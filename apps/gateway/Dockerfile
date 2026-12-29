# Build from the repository root: docker build -f apps/gateway/Dockerfile .
FROM node:22-slim AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/mock-llm/package.json apps/mock-llm/
COPY apps/gateway/package.json apps/gateway/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --ignore-scripts --filter "@relay/gateway..."
COPY packages/shared packages/shared
COPY apps/mock-llm apps/mock-llm
COPY apps/gateway apps/gateway
RUN pnpm --filter "@relay/gateway..." run build \
  && pnpm --filter @relay/gateway deploy --prod --ignore-scripts /app
# The ONNX packages contain builds for all systems and for browsers. Only one is used here.
RUN find /app/node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin \
    -mindepth 3 -maxdepth 3 -type d ! -path "*/linux/$(node -p process.arch)" -exec rm -r {} + \
  && find /app/node_modules/.pnpm/onnxruntime-web@* -type f \( -name '*.wasm' -o -name '*.map' \) -delete
# The model becomes part of the image, so a running container never downloads anything.
RUN EMBED_MODEL_DIR=/models node /app/dist/embeddings/download.js

FROM node:22-slim
ENV NODE_ENV=production EMBED_MODEL_DIR=/models
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/dist ./dist
COPY --from=build /models /models
USER node
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --retries=10 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/readyz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]
