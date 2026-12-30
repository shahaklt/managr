FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src src
COPY web web
RUN mkdir -p data inbox && chown node:node data inbox
USER node
ENV HOST=0.0.0.0
EXPOSE 4000
CMD ["node", "src/server.mjs"]
