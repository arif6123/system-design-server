# 🐳 Docker Guide: NestJS + Prisma + PostgreSQL

This guide is designed to help you understand, configure, and run this project using **Docker** and **Docker Compose** by yourself.

---

## 📑 Table of Contents
1. [Core Concepts & Architecture](#1-core-concepts--architecture)
2. [Setting Up PostgreSQL Database in Docker](#2-setting-up-postgresql-database-in-docker)
3. [Creating the NestJS `Dockerfile`](#3-creating-the-nestjs-dockerfile)
4. [Creating `.dockerignore`](#4-creating-dockerignore)
5. [Orchestrating App + DB with `docker-compose.yml`](#5-orchestrating-app--db-with-docker-composeyml)
6. [Critical Concept: The `localhost` vs `db` Network Rule](#6-critical-concept-the-localhost-vs-db-network-rule)
7. [Working with Prisma Inside Docker](#7-working-with-prisma-inside-docker)
8. [Essential Docker Commands Reference](#8-essential-docker-commands-reference)
9. [Common Gotchas & Troubleshooting](#9-common-gotchas--troubleshooting)

---

## 1. Core Concepts & Architecture

When running locally without Docker:
- NestJS runs on your host OS (`localhost:3000`).
- PostgreSQL runs on your host OS (`localhost:5432`).

When running with Docker Compose:
- **`app` container**: Runs your NestJS code on internal port `3000`, mapped to your computer's `localhost:3000`.
- **`db` container**: Runs PostgreSQL on internal port `5432`, mapped to your computer's `localhost:5432`.
- **Docker Bridge Network**: Both containers share a private network where they can find each other using their service names (`app` and `db`).

```
+-------------------------------------------------------------+
| HOST COMPUTER (Your PC)                                     |
|                                                             |
|   Browser / Postman / Swagger: http://localhost:3000        |
|   Database GUI (DBeaver / TablePlus): localhost:5432        |
|                                                             |
|   +------------------ Docker Network -------------------+   |
|   |                                                     |   |
|   |   +-------------------+     +-------------------+   |   |
|   |   |   NestJS App      |     |   PostgreSQL      |   |   |
|   |   |   Service: "app"  |---->|   Service: "db"   |   |   |
|   |   |   Port: 3000      |     |   Port: 5432      |   |   |
|   |   +-------------------+     +-------------------+   |   |
|   |                                 |                   |   |
|   +---------------------------------|-------------------+   |
|                                     v                       |
|                          Persistent Volume (Data)           |
+-------------------------------------------------------------+
```

---

## 2. Setting Up PostgreSQL Database in Docker

If you want to keep running NestJS on your machine (`npm run start:dev`) but want **PostgreSQL isolated inside Docker**, you only need to run the database container.

### Option A: Quick CLI Command (Single Container)
Run this command in your terminal:
```bash
docker run --name postgres-db \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=system_design \
  -p 5432:5432 \
  -v postgres_data:/var/lib/postgresql/data \
  -d postgres:16-alpine
```

**Explanation of flags:**
- `--name postgres-db`: Names the container for easy reference.
- `-e POSTGRES_USER=postgres`: Database username.
- `-e POSTGRES_PASSWORD=postgres`: Database password.
- `-e POSTGRES_DB=system_design`: Name of the default database to create.
- `-p 5432:5432`: Maps host port `5432` to container port `5432`.
- `-v postgres_data:/var/lib/postgresql/data`: Volume to persist data even if container is deleted.
- `-d postgres:16-alpine`: Runs in background using the lightweight Alpine image.

### Option B: Database Only via `docker-compose.db.yml`
Create a file named `docker-compose.db.yml`:
```yaml
version: '3.8'

services:
  db:
    image: postgres:16-alpine
    container_name: system_design_db
    restart: always
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: system_design
    ports:
      - "5432:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data

volumes:
  postgres_data:
```

To start it:
```bash
docker compose -f docker-compose.db.yml up -d
```

### Connection String for Local Host (`.env`):
When NestJS runs on your host machine and Postgres is in Docker:
```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/system_design?schema=public"
```

---

## 3. Creating the NestJS `Dockerfile`

A `Dockerfile` contains instructions for building the image for your NestJS application.

### Recommended Multi-Stage `Dockerfile`
Create a file named `Dockerfile` in the root of your project:

```dockerfile
# -------------------------------------------------------------
# Stage 1: Base / Dependencies & Build
# -------------------------------------------------------------
FROM node:22-alpine AS builder

WORKDIR /usr/src/app

# Install dependencies needed for native builds and Prisma
RUN apk add --no-cache openssl libc6-compat

# Copy package manifests
COPY package*.json ./

# Install all dependencies (including devDependencies)
RUN npm ci

# Copy Prisma schema and config first to generate client
COPY prisma ./prisma/
COPY prisma7.config.ts ./

# Run prisma generate to build type-safe client
RUN npx prisma generate

# Copy source code and config files
COPY tsconfig*.json nest-cli.json ./
COPY src ./src/

# Compile TypeScript to JavaScript in /dist
RUN npm run build

# Prune devDependencies to keep image small
RUN npm prune --omit=dev

# -------------------------------------------------------------
# Stage 2: Production Runtime
# -------------------------------------------------------------
FROM node:22-alpine AS runner

WORKDIR /usr/src/app

# Install OpenSSL (required by Prisma engine)
RUN apk add --no-cache openssl libc6-compat

# Set node environment
ENV NODE_ENV=production

# Copy built application and production dependencies from builder stage
COPY --from=builder /usr/src/app/node_modules ./node_modules
COPY --from=builder /usr/src/app/dist ./dist
COPY --from=builder /usr/src/app/package*.json ./
COPY --from=builder /usr/src/app/prisma ./prisma
COPY --from=builder /usr/src/app/generated ./generated
COPY --from=builder /usr/src/app/prisma7.config.ts ./

# Expose NestJS default port
EXPOSE 3000

# Start production server
CMD ["node", "dist/src/main.js"]
```

---

## 4. Creating `.dockerignore`

Always create a `.dockerignore` file next to your `Dockerfile`. This prevents huge folders (like local `node_modules` or `.git`) from being copied into the container during the build.

Create `.dockerignore`:
```text
node_modules
dist
generated
npm-debug.log*
.git
.gitignore
.env
.DS_Store
*.md
test
coverage
```

---

## 5. Orchestrating App + DB with `docker-compose.yml`

To run **both** the NestJS app and PostgreSQL together with a single command, create `docker-compose.yml` in the project root:

```yaml
version: '3.8'

services:
  # -----------------------------------------------------------
  # 1. PostgreSQL Database Service
  # -----------------------------------------------------------
  db:
    image: postgres:16-alpine
    container_name: system_design_postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: system_design
    ports:
      - "5432:5432" # Allows your host PC (GUI tools) to access DB
    volumes:
      - postgres_data:/var/lib/postgresql/data
    networks:
      - app_network
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d system_design"]
      interval: 5s
      timeout: 5s
      retries: 5

  # -----------------------------------------------------------
  # 2. NestJS Application Service
  # -----------------------------------------------------------
  app:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: system_design_api
    restart: unless-stopped
    ports:
      - "3000:3000" # Maps localhost:3000 to container:3000
    environment:
      PORT: 3000
      # NOTICE: Host is 'db', not 'localhost'! (See section 6)
      DATABASE_URL: "postgresql://postgres:postgres@db:5432/system_design?schema=public"
    depends_on:
      db:
        condition: service_healthy # Waits until Postgres is completely ready
    networks:
      - app_network

# -------------------------------------------------------------
# Persistent Volumes & Custom Network
# -------------------------------------------------------------
volumes:
  postgres_data:
    driver: local

networks:
  app_network:
    driver: bridge
```

---

## 6. Critical Concept: The `localhost` vs `db` Network Rule

This is the #1 mistake developers make with Docker:

| Scenario | Where NestJS runs | Hostname in `DATABASE_URL` | Reason |
| :--- | :--- | :--- | :--- |
| **Local Host Run** | On your computer (`npm run start:dev`) | `localhost:5432` | Postgres is exposed to your machine on `localhost:5432`. |
| **Inside Docker** | Inside Docker container (`app`) | **`db:5432`** | Inside Docker, `localhost` refers to the `app` container itself, NOT the database. In Docker, containers talk to each other via their **service name** (`db`). |

> 💡 **Rule of thumb**: 
> - If running NestJS from your terminal: use `localhost:5432`
> - If running NestJS inside Docker: use `db:5432`

---

## 7. Working with Prisma Inside Docker

### A. Running Migrations Against the Docker DB
When you make changes to `prisma/schema.prisma`:

**If NestJS is running on your host machine:**
```bash
npx prisma migrate dev --name <migration_name>
```

**If NestJS is running inside Docker container:**
Execute the migration command inside the running `app` container:
```bash
docker compose exec app npx prisma migrate deploy
```

### B. Opening Prisma Studio
To inspect your database records visually:
```bash
npx prisma studio
```
Then open `http://localhost:5555` in your browser.

---

## 8. Essential Docker Commands Reference

Here is your quick cheat-sheet when working with Docker:

| Goal | Command |
| :--- | :--- |
| **Build and start all services in background** | `docker compose up --build -d` |
| **Start without rebuilding** | `docker compose up -d` |
| **View combined real-time logs** | `docker compose logs -f` |
| **View logs of app only** | `docker compose logs -f app` |
| **View logs of database only** | `docker compose logs -f db` |
| **Stop all containers (preserves data)** | `docker compose stop` |
| **Stop and remove containers (preserves data)** | `docker compose down` |
| **Stop, remove containers AND delete database data** | `docker compose down -v` |
| **Open an interactive terminal inside the app container** | `docker compose exec -it app sh` |
| **Open PostgreSQL psql CLI inside db container** | `docker compose exec -it db psql -U postgres -d system_design` |
| **Check running container status** | `docker compose ps` |

---

## 9. Common Gotchas & Troubleshooting

### 1. `Error: listen EADDRINUSE: address already in use :::5432`
- **Cause**: You already have PostgreSQL running natively as a Windows service on port 5432.
- **Fix**: Either stop your local Windows PostgreSQL service:
  ```powershell
  Stop-Service postgresql*
  ```
  Or change the external port mapping in `docker-compose.yml` to another port (e.g. `"5433:5432"`), and update your host connection string port to `5433`.

### 2. NestJS fails to connect to DB (`ECONNREFUSED db:5432`)
- **Cause**: The `app` container started before PostgreSQL was ready to accept connections.
- **Fix**: Use the `healthcheck` block and `depends_on: db: condition: service_healthy` (already included in our `docker-compose.yml` above).

### 3. Prisma Engine Errors in Alpine Linux (`libssl` missing)
- **Cause**: Alpine uses `musl` instead of `glibc`, and Prisma engine requires OpenSSL.
- **Fix**: Ensure your Dockerfile includes:
  ```dockerfile
  RUN apk add --no-cache openssl libc6-compat
  ```

---

Happy Containerizing! You can refer to this document and build your Docker setup whenever you are ready.
