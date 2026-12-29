# Build from the repository root: docker build -f apps/dashboard/Dockerfile .
FROM node:22-slim AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/dashboard/package.json apps/dashboard/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --ignore-scripts --filter "@relay/dashboard..."
COPY packages/shared packages/shared
COPY apps/dashboard apps/dashboard
RUN pnpm --filter "@relay/dashboard..." run build

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY apps/dashboard/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/dashboard/dist /usr/share/nginx/html
EXPOSE 8080
