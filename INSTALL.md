# Setting this project up on your own machine

Three paths. **Path A** is fastest if you have a code editor and Node.js.
**Path B** skips Node entirely. Pick one.

| | You need | Time | Best for |
|---|---|---|
| **A. Local install** | Node.js 20+ and PostgreSQL 17 | ~5 min | development, editing the code |
| **B. Docker** | Docker Desktop | ~5 min (first build) | running it without touching Node |
| **C. Deploy to a server** | a Linux box / VPS | ~10 min | always-on hosting |

This app stores everything in **PostgreSQL** (messages, users, and AI vectors via
pgvector). Path A therefore needs a database; Path B ships one for you.

### Get PostgreSQL (Path A only)

Pick whichever is easiest:

**Docker — one command, works on every OS** (recommended; includes pgvector):
```bash
docker run -d --name chat-pg -p 5432:5432 \
  -e POSTGRES_USER=chat -e POSTGRES_PASSWORD=chat_dev_password \
  -e POSTGRES_DB=chatapp pgvector/pgvector:pg17
```

**Ubuntu / Debian:**
```bash
sudo apt install -y postgresql postgresql-17-pgvector
sudo pg_ctlcluster 17 main start
sudo -u postgres psql -c "CREATE USER chat WITH PASSWORD 'chat_dev_password' CREATEDB;"
sudo -u postgres psql -c "CREATE DATABASE chatapp OWNER chat;"
# pgvector must be installed by a superuser, once per database:
sudo -u postgres psql -d chatapp -c "CREATE EXTENSION vector;"
sudo -u postgres psql -d chatapp -c "CREATE EXTENSION pg_trgm;"
sudo -u postgres psql -d chatapp -c 'CREATE EXTENSION "uuid-ossp";'
```

**macOS (Homebrew):**
```bash
brew install postgresql@17 pgvector
brew services start postgresql@17
createuser -s chat && createdb -O chat chatapp
psql -c "ALTER USER chat WITH PASSWORD 'chat_dev_password';"
psql -d chatapp -c "CREATE EXTENSION vector; CREATE EXTENSION pg_trgm; CREATE EXTENSION \"uuid-ossp\";"
```

**Windows:** install the PostgreSQL 17 installer from <https://www.postgresql.org/download/windows/>,
then in *Stack Builder* add **pgvector**, or run the Docker command above instead.

**No local database?** Create a free **Supabase** project (it is PostgreSQL with
pgvector already installed) and copy the **Session pooler** connection string into
`DATABASE_URL`. Then run `supabase/setup.sql` once in the SQL editor.

---

## Before you start: get the files

Download **`chat-platform-runnable.zip`** (in your workspace root) and unzip it
anywhere. The first `node run.mjs` installs dependencies for *your* operating
system in about 30 seconds — this is deliberate, because esbuild, the Prisma
query engine and rollup ship compiled binaries that differ per platform, so a
pre-filled `node_modules` cannot be shared between machines:

- **Windows** — right-click → *Extract All…*
- **macOS** — double-click the zip
- **Linux** — `unzip chat-platform-runnable.zip`

You should end up with a `chat-platform/` folder containing `package.json`, `apps/`,
`client/` and `START-HERE.txt`.

> Prefer git? `cd chat-platform && git init && git add -A && git commit -m "initial"`

---

## Path A — Local install (recommended for development)

### 1. Install Node.js

You need **Node 20 or newer**. Check with:

```bash
node -v      # should print v20.x or higher
npm -v
```

If not installed, get the **LTS** build (which includes npm):

- **Windows / macOS** — download from <https://nodejs.org> (use the LTS button)
- **Ubuntu / Debian** — the version in `apt` is often too old, use NodeSource:
  ```bash
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt install -y nodejs
  ```
- **macOS with Homebrew** — `brew install node`
- **Windows with winget** — `winget install OpenJS.NodeJS.LTS`

### 2. Open the project folder in a terminal

```bash
cd path/to/chat-platform
```

Tip: in VS Code, `File → Open Folder → chat-platform`, then `Terminal → New Terminal`.

### 3. Check your machine

```bash
npm run doctor
```

This verifies Node, npm, free disk space, whether port 3000 is available, and
whether your platform has a prebuilt `argon2` binary. It prints exactly what to
do for anything missing.

### 4. Install and build

```bash
cp .env.example .env      # macOS/Linux   (Windows: copy .env.example .env)
# then edit .env and set DATABASE_URL to your PostgreSQL instance

node run.mjs
```

`run.mjs` installs dependencies, generates the Prisma client, applies migrations,
seeds demo data, builds the web client and starts both processes. `npm run setup`
does the same steps without starting the servers.

That single command installs dependencies (~300 MB), generates the Prisma client,
applies the database migrations, builds the web client and seeds demo data.
First run takes 1–3 minutes; later runs are instant.

### 5. Start it

```bash
npm run dev
```

You'll see both processes start:

```
[client] built app.js (352 kB)
[api]    api.listening port=3000
[worker] worker.started queues=[notifications, ai.index, ai.autotitle, media.cleanup]
```

Open **<http://localhost:3000>** and sign in:

```
Email:    maya@northwind.dev
Password: password123
```

Press **Ctrl+C** in the terminal to stop both processes.

`npm run dev`, `npm run dev:api`, and `npm run dev:worker` generate the Prisma
client when it is missing or out of date. This does not apply migrations or
seed data. On Windows, stop running API and worker processes before regenerating
the client after a schema or Prisma version change.

### Windows notes

Everything runs natively in PowerShell or CMD — no WSL required. If
`npm run setup` fails while compiling a native module, install the C++ build tools:

1. Download **Visual Studio Build Tools** (<https://visualstudio.microsoft.com/downloads/>)
2. Select the **"Desktop development with C++"** workload
3. Re-run `npm run setup`

…or just use Path B (Docker), which avoids this entirely.

### Command reference

| Command | What it does |
|---|---|
| `npm run doctor` | Preflight environment check |
| `npm run setup` | Install + build (do this once) |
| `npm run dev` | Start API + worker + freshly built client |
| `npm run build` | Rebuild the client bundle after editing `client/src` |
| `npm test` | 39 domain/integration + 13 HTTP (Vitest/Supertest) tests |
| `npm run test:e2e` | 12 browser checks (needs `npx playwright install chromium` once) |
| `npm run db:migrate` | Apply pending migrations |
| `npm run seed` | Reseed demo data (clears existing rows) |
| `npm run reset:db` | Drop all tables, re-migrate, reseed |
| `npm start` | Production-style start |

---

## Path B — Docker (no Node, no build tools)

You only need **Docker Desktop** (<https://www.docker.com/products/docker-desktop/>).

### 1. Create a JWT secret

The app refuses production mode without one. Generate a value:

```bash
# macOS / Linux
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"

# Windows PowerShell
[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(48))
```

No Node installed? Any long random string works — 40+ characters of mixed
letters, digits and symbols.

### 2. Set it and start

```bash
# macOS / Linux
export JWT_SECRET="paste-your-value-here"
docker compose up --build

# Windows PowerShell
$env:JWT_SECRET="paste-your-value-here"
docker compose up --build
```

First build takes a few minutes (it compiles the native modules inside the
image). Then open **<http://localhost:3000>**.

Data survives restarts in a Docker volume named `chat-platform-data`.

### Useful Docker commands

```bash
docker compose up -d          # start in the background
docker compose logs -f api    # follow logs
docker compose down           # stop (keeps your data)
docker compose down -v        # stop and delete all data
```

---

## Path C — Deploy to a server (always-on)

Any Linux VPS (DigitalOcean, Hetzner, Lightsail, EC2) with 1 GB RAM works.

```bash
# 1. On the server, install Docker
curl -fsSL https://get.docker.com | sh

# 2. Copy the project up
scp -r chat-platform user@your-server:/opt/chat-platform

# 3. On the server
cd /opt/chat-platform
export JWT_SECRET="$(head -c 48 /dev/urandom | base64 | tr -d '=+/')"
docker compose up -d --build
```

Then put a reverse proxy in front for HTTPS. With Caddy it is two lines:

```
chat.example.com {
    reverse_proxy localhost:3000
}
```

Caddy obtains a certificate automatically. Put `chat.example.com` in a DNS `A`
record pointing at the server first. WebSockets work through Caddy without extra
config — the API and the realtime gateway share one port.

**Before exposing it publicly, set:**

| Variable | Why |
|---|---|
| `JWT_SECRET` | Long random value. The app will not start in production without it |
| `CORS_ORIGINS` | Your real origin, e.g. `https://chat.example.com` |
| `SMTP_URL` | Without it, notification emails are logged instead of sent |

---

## Configuration

Copy `.env.example` to `.env` in the project root to customise. Every value has
a safe development default.

```bash
cp .env.example .env      # macOS / Linux
copy .env.example .env    # Windows
```

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP + WebSocket port |
| `DATA_DIR` | `./data` | Where the database and uploads live |
| `JWT_SECRET` | dev value | **Change in production** |
| `ACCESS_TOKEN_TTL` | `15m` | Access-token lifetime |
| `REFRESH_TOKEN_DAYS` | `30` | Refresh-session lifetime |
| `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL` | — / empty / `gpt-4o-mini` | Any OpenAI-compatible endpoint; leave empty to use the offline heuristic provider |
| `SMTP_URL` / `SMTP_FROM` | — | Outbound email for offline notifications |

### Enabling the real AI provider (optional)

The assistant works with no key at all using local heuristics. To use a hosted
model, add to `.env`:

```bash
AI_BASE_URL=https://api.openai.com/v1     # or https://api.groq.com/openai/v1, https://openrouter.ai/api/v1, http://localhost:11434/v1 for Ollama
AI_API_KEY=sk-...
AI_MODEL=gpt-4o-mini
```

Then restart `npm run dev`. Local Ollama needs no key but set
`AI_PROVIDER=openai` to force the remote adapter with an empty key.

---

## Verifying the install

```bash
curl http://localhost:3000/api/health
```

Expect `"status":"ok"` with `"database":"ok"`. Then:

```bash
npm test          # 39 passing
```

For the browser tests, install the bundled browser once:

```bash
npx playwright install chromium
npm run test:e2e
```

---

## Troubleshooting

**`node: command not found` / `npm: command not found`**
Node isn't installed or isn't on your `PATH`. Reinstall from nodejs.org, then
close and reopen the terminal.

**`npm run setup` fails on `argon2`**
Those two are native modules. Either install a C++ toolchain (see Windows notes
above; macOS: `xcode-select --install`; Linux:
`sudo apt install -y build-essential python3`), or use Docker (Path B).

**`EADDRINUSE: address already in use :::3000`**
Something else is on port 3000. Either stop it or choose another port:

```bash
PORT=3001 npm run dev      # macOS / Linux
$env:PORT=3001; npm run dev   # Windows PowerShell
```

**`@prisma/client` does not provide an export named `PrismaClient`**
The generated Prisma client is missing or stale. Run `npm run db:generate`,
then restart. The development commands now run this generation automatically.
If generation fails, fix the reported error before starting the API or worker.

**`EPERM` renaming `query_engine-windows.dll.node`**
A running API or worker may be using the Prisma engine. Stop those processes
before regenerating the client, then retry. If the app is already running and
the client is up to date, open <http://localhost:3000> instead of starting it
again.

**The page loads but stays blank**
The client bundle wasn't built. Run `npm run build`, then reload. Check the
browser console — if `/app.js` is a 404, this is the cause.

**Login fails with "Email or password is incorrect"**
On a fresh database the demo accounts are seeded automatically. If you previously
changed the data, run `npm run seed` to reset it.

**"Something went wrong on our side" on every request**
Usually a stale database from an older schema. `npm run reset:db` and restart.

**AI panel says "provider unavailable" or returns generic text**
That is the intended graceful degradation — it means no `AI_API_KEY` is
configured. Core chat is unaffected. Add a key to use a hosted model.

**Messages don't appear live in a second browser**
The WebSocket is blocked. Check for a proxy that strips `Upgrade` headers, and
confirm `curl http://localhost:3000/socket.io/?EIO=4&transport=polling`
returns `200`. Through a reverse proxy, make sure WebSocket upgrade is enabled
(Caddy does this automatically; nginx needs
`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`).

---

## Where things are

```
chat-platform/
├── apps/api/src/modules/     # backend business modules
├── apps/worker/src/          # background job consumers
├── client/src/               # React web app
├── docs/                     # architecture, API spec, event catalog
├── data/                     # created on first run: database + uploads
└── scripts/                  # setup, dev, build, seed helpers
```

After setup, the most useful files to read are `docs/architecture.md` (how the
layers fit together) and `README.md` (feature tour).
