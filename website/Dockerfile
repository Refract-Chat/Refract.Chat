# 1️⃣ Build stage: the static site, with the SDK reference TypeDoc generates from sdk/src.
FROM node:24-alpine AS build
WORKDIR /app

# TypeDoc resolves the SDK's imports, so it needs the SDK's dependencies installed, not a build.
COPY sdk/package.json sdk/yarn.lock sdk/tsconfig.json ./sdk/
RUN yarn --cwd sdk install --frozen-lockfile --non-interactive --ignore-scripts

# Keep dependency installation cached until the website's manifest or lockfile changes.
COPY website/package.json website/yarn.lock ./website/
RUN yarn --cwd website install --frozen-lockfile --non-interactive

# `yarn build` copies the app icons from the frontend (`yarn sync`) and documents sdk/src (`yarn api`).
COPY sdk/src ./sdk/src
COPY frontend/public/brand/standard ./frontend/public/brand/standard
COPY website/ ./website/
RUN yarn --cwd website build

# 2️⃣ Runtime stage: nginx serving the built files, without root privileges.
FROM nginxinc/nginx-unprivileged:stable-alpine

COPY website/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/website/src/.vitepress/dist /usr/share/nginx/html

# The deployment's reverse proxy terminates HTTPS; nginx listens on HTTP internally.
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/"]
