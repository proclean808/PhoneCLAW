# Minimal container for hosts that deploy from a Dockerfile
# (Manus services, Fly, Render, Cloud Run, Railway, ...).
FROM node:20-alpine
WORKDIR /app

# The relay has no dependencies; copy the page and the server.
COPY index.html ./index.html
COPY server ./server

ENV PORT=8787 HOST=0.0.0.0 STATIC_DIR=/app
EXPOSE 8787

CMD ["node", "server/relay.mjs"]
