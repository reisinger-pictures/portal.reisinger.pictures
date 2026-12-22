# The edge Caddy terminates TLS, routes /api and sets every security header.
# This image only delivers the built SPA and its cache metadata.
FROM nginxinc/nginx-unprivileged:1.31-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY dist/ /usr/share/nginx/html/

USER 101
