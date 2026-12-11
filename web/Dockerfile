# 构建：node 22 → 静态产物 → nginx
FROM node:22-alpine AS build
WORKDIR /app
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web ./
COPY skill /build-skill
ARG VITE_API_MODE=real
ARG VITE_API_BASE=/api
ENV VITE_API_MODE=$VITE_API_MODE
ENV VITE_API_BASE=$VITE_API_BASE
RUN SKILL_SRC=/build-skill/ticket/SKILL.md npm run build

FROM nginx:1.27-alpine
ARG NGINX_CONF=nginx.conf
COPY web/${NGINX_CONF} /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
