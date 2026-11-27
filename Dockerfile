FROM node:22-alpine

WORKDIR /app

# 1. Copy package files first (better Docker layer caching)
COPY package*.json ./
RUN npm ci

# 2. Copy Prisma schema and config, hen generate the Prisma client
COPY prisma ./prisma
COPY prisma7.config.ts ./
RUN npm run prisma:generate

# 3. Copy source & build Nestjs
COPY . .
RUN npm run build

EXPOSE 3000

# Note: NestJS outputs to dist/src/main.js because prisma/generated is also compiled
CMD ["node", "dist/src/main.js"]