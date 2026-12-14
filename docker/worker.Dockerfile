FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
  ffmpeg \
  fonts-dejavu-core \
  fonts-liberation \
  fontconfig \
  openssl \
  ca-certificates \
  && fc-cache -f -v \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY prisma ./prisma
RUN npx prisma@6.19.3 generate

COPY tsconfig.json ./tsconfig.json
COPY src ./src
COPY scripts ./scripts
COPY worker ./worker

RUN mkdir -p /app/storage

ENV NODE_ENV=production
ENV FFMPEG_PATH=/usr/bin/ffmpeg
ENV FFPROBE_PATH=/usr/bin/ffprobe

CMD ["npx", "tsx", "worker/index.ts"]
