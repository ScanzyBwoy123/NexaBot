FROM node:20-bookworm-slim

ENV NODE_ENV=production
ENV NEXABOT_AUTH_DIR=/data/.nexabot-auth

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./

RUN npm install --omit=dev --no-audit --no-fund

COPY . .

RUN mkdir -p /data/.nexabot-auth

EXPOSE 3000

CMD ["npm", "start"]
