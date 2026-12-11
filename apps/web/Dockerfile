# syntax=docker/dockerfile:1
FROM node:24.22.3-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
RUN pnpm install --frozen-lockfile --filter @wansurvey/web... \
  && pnpm --filter @wansurvey/web... build

# nginx without root: the workers and the master run as the nginx user, on port 8080.
# The stable line (1.30; 1.27 is out of support), pinned by digest: Dependabot proposes updates.
FROM nginxinc/nginx-unprivileged:1.31-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e
# Filled in at start: where /api goes (see infra/nginx/templates/default.conf.template).
ENV API_UPSTREAM=http://api:3000
COPY infra/nginx/templates /etc/nginx/templates
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
