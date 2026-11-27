# System Design Server — Completed Setup Log

A step-by-step record of everything completed so far in this project.

---

## 1. Cleaned Up Prisma 7 Structure
- Changed Prisma generator output from `../generated/prisma` to `./generated` in `prisma/schema.prisma` (so all Prisma files stay inside `prisma/`).
- Added `moduleFormat = "cjs"` and `importFileExtension = "js"` to `prisma/schema.prisma` so the Prisma 7 client works cleanly with NestJS (CommonJS) locally and inside Docker.
- Updated `src/prisma/prisma.service.ts` to import `PrismaClient` from `../../prisma/generated/client.js`.
- Updated `.gitignore` (`/prisma/generated`) and `eslint.config.mjs` to ignore auto-generated Prisma files.
- Removed the old root `generated/` folder.

## 2. Set Up Docker (NestJS + PostgreSQL)
- Created `.dockerignore` to keep `node_modules`, `dist`, `prisma/generated`, and `.env` out of the Docker build context.
- Created `Dockerfile` using `node:22-alpine`:
  - Installs dependencies (`npm ci`)
  - Copies `prisma/` and `prisma7.config.ts` and runs `npm run prisma:generate`
  - Copies source code and runs `npm run build`
  - Starts the compiled app (`node dist/src/main.js`)
- Created `docker-compose.yml` with:
  - **`db`** (`postgres:16-alpine`): mapped to host port `5435 -> 5432` (to avoid local port conflicts), persistent volume `postgres_data`, and `pg_isready` healthcheck.
  - **`app`** (NestJS): mapped to port `3000`, waits for healthy services, connects internally via `db:5432`, and mounts `./src:/app/src` with `command: npm run start:dev` for live hot-reload.
- Updated `.env` with `DATABASE_URL="postgresql://postgres:postgres@localhost:5435/system_design?schema=public"` for running Prisma CLI commands from the host machine.

## 3. Set Up Redis (Docker + NestJS)
- Installed `ioredis` (`npm install ioredis`).
- Added **`redis`** (`redis:7-alpine`) to `docker-compose.yml` with port `6379:6379`, persistent volume `redis_data`, and `redis-cli ping` healthcheck.
- Passed `REDIS_HOST=redis` and `REDIS_PORT=6379` to the `app` container (and added `REDIS_HOST=localhost`, `REDIS_PORT=6379` to `.env`).
- Created `src/redis/redis.service.ts` (extends `Redis`, pings on startup, quits on shutdown).
- Created `@Global()` `src/redis/redis.module.ts` and registered `RedisModule` in `src/app.module.ts`.

## 4. Created Learning Roadmap Tracker
- Created `roadmap.html` with interactive checkboxes and `localStorage` progress tracking.

## 5. Verified Live Stack in Docker
- Ran `docker compose up --build -d` and verified in `docker compose logs -f app`:
  - NestJS watch mode compiled with `0 errors`
  - `PrismaService`: Database connected successfully via Prisma
  - `RedisService`: Redis connected successfully (`PONG`)
  - Server live at `http://localhost:3000`
  - Swagger docs live at `http://localhost:3000/api`

---

## Daily Docker Commands
```powershell
# Start containers in background
docker compose up -d

# Rebuild & start (after installing npm packages or changing Prisma schema)
docker compose up --build -d

# View live app logs (Ctrl+C only closes the log viewer)
docker compose logs -f app

# Stop containers (data stays safe in volumes)
docker compose down
```
