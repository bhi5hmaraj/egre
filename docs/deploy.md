# Running and deploying Egre

Egre runs as one container: the API process, which also serves the web app at `/`. It needs a Postgres database and an OpenFGA server. On Railway that is three services in one project.

## The services

| Service | Image | What it does |
|---|---|---|
| **egre** | This repository's `Dockerfile` | Migrates the database, then serves the API under `/v1`, sign-in under `/api/auth`, MCP at `/mcp`, the health check at `/healthz` and the web app at `/` |
| **Postgres** | Railway's Postgres | Egre's tables, Better Auth's tables (schema `auth`), and OpenFGA's datastore in a second database |
| **openfga** | [deploy/openfga/Dockerfile](../deploy/openfga/Dockerfile): the `openfga/openfga:v1.23.0` binary on Alpine | Permissions (D7). On start it creates the database `openfga` in the same Postgres if missing, runs `openfga migrate`, then `openfga run` |

## Postgres

Railway's Postgres gives one superuser, `postgres`. Egre uses it as the **owner** and never for the app's own queries:

- At startup, egre runs its migrations as the owner (`DATABASE_OWNER_URL`). The first migration creates the role `egre_app` (login, no password), and every migration grants it only what it needs (D41).
- Right after the migrations, egre sets `egre_app`'s password to the one in `DATABASE_URL`. It sends only a SCRAM verifier, so the password never reaches Postgres's logs. A fresh, empty database needs no step by hand.
- The owner must be allowed to create roles. Railway's `postgres` user is a superuser, so it is. With an owner that may not, egre logs a warning, and someone runs `ALTER ROLE egre_app PASSWORD '...'` once.
- Better Auth creates its own tables in the schema `auth`, as the owner, at startup.

OpenFGA keeps its data in a second database, `openfga`, in the same Postgres server. The openfga service creates it on its first start, so there is one Postgres and no step by hand.

## OpenFGA

The service builds [deploy/openfga/](../deploy/openfga/) from this repository (root directory `deploy/openfga`, watch path `deploy/openfga/**`), the way Gritty runs it.

| Variable | Value |
|---|---|
| `POSTGRES_ADMIN_URL` | `${{Postgres.DATABASE_URL}}`: start.sh creates the `openfga` database with it |
| `OPENFGA_DATASTORE_ENGINE` | `postgres` |
| `OPENFGA_DATASTORE_URI` | `postgres://${{Postgres.PGUSER}}:${{Postgres.PGPASSWORD}}@${{Postgres.PGHOST}}:${{Postgres.PGPORT}}/openfga` |
| `OPENFGA_HTTP_ADDR` | `[::]:8080`: Railway's private network is IPv6 |
| `OPENFGA_GRPC_ADDR` | `[::]:8081` |
| `OPENFGA_AUTHN_METHOD` | `preshared` |
| `OPENFGA_AUTHN_PRESHARED_KEYS` | A long random key. egre reads it by reference: `FGA_API_TOKEN=${{openfga.OPENFGA_AUTHN_PRESHARED_KEYS}}` |
| `OPENFGA_PLAYGROUND_ENABLED` | `false` |
| `OPENFGA_LOG_FORMAT` | `json` |
| `OPENFGA_LOG_LEVEL` | `warn` |

Do not give OpenFGA a public domain. egre reaches it on the private network.

**The store.** egre uses the store named `egre`, and creates it at startup when there is none, so a fresh OpenFGA needs no step by hand. `FGA_STORE_ID` pins another store. egre writes the permission model (`fga.mod`) to the store at startup when the store's latest model differs, unless `FGA_MODEL_ID` pins one.

## egre

Build from the repository's `Dockerfile`. Set the health check path to `/healthz`: it answers only once the migrations have run. Railway sets `PORT` (8080), so the public domain's target port is 8080.

Live: the Railway project `egre` (services `Postgres`, `openfga`, `egre`; branch `main`) serves https://egre-production.up.railway.app. A merge to `main` deploys: work goes on a branch and reaches `main` through a pull request, with CI green.

| Variable | Required | Value on Railway |
|---|---|---|
| `DATABASE_OWNER_URL` | yes | `${{Postgres.DATABASE_URL}}`: the owner, for migrations and Better Auth |
| `DATABASE_URL` | yes | `postgres://egre_app:<a new password>@${{Postgres.PGHOST}}:${{Postgres.PGPORT}}/${{Postgres.PGDATABASE}}`: the app's role. Choose the password; egre sets it at startup |
| `DATABASE_MAX_CONNECTIONS` | no | The app's pool size (default 10) |
| `FGA_API_URL` | yes | `http://${{OpenFGA.RAILWAY_PRIVATE_DOMAIN}}:8080` |
| `FGA_STORE_ID` | no | Pins a store; without it, egre uses or creates the store named `egre` |
| `FGA_API_TOKEN` | yes, with preshared keys | The same key as `OPENFGA_AUTHN_PRESHARED_KEYS` |
| `FGA_MODEL_ID` | no | Pins a model; without it, egre writes `fga.mod` when it changed |
| `BETTER_AUTH_SECRET` | yes | At least 32 random characters. egre refuses to start with fewer |
| `BETTER_AUTH_URL` | yes | `https://${{RAILWAY_PUBLIC_DOMAIN}}`: the public URL, which Better Auth checks the browser's origin against |
| `TRUSTED_PROXY_HOPS` | yes | `1`: Railway's edge proxy appends the client's address to `X-Forwarded-For`. With `0`, every client shares the proxy's sign-in limit (D52) |
| `SIGN_INS_PER_MINUTE` | no | Sign-in and sign-up attempts per client per minute (default 10) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | no | Sends traces, logs and metrics there (D58) |
| `GEMINI_API_KEY` | for AI import | A Gemini API key from Google AI Studio. egre reads uploaded PDFs with Gemini (D78, [bank-import.md](bank-import.md)). Without it, egre starts and every import fails with "AI import is not set up" |
| `GEMINI_MODEL` | no | The Gemini model for AI import. Default `gemini-2.5-flash` |
| `EGRE_TEST_EXTRACTOR` | never | `1` swaps Gemini for canned rows, for tests. egre refuses to start with it when `NODE_ENV=production` |
| `PORT` | no | Railway sets it. Default 3000 |
| `WEB_DIST` | no | Where the built web app is. The image has it at the default, `apps/web/dist` |

The image sets `NODE_ENV=production`. On `SIGTERM`, egre stops taking requests, finishes those in flight (10 seconds at most) and exits with code 130 (D56).

## Running it locally

You need Node 22.18 or later (the image uses Node 24), pnpm 10 and Docker.

```bash
pnpm install
docker run -d --name egre-pg -p 5432:5432 -e POSTGRES_PASSWORD=owner postgres:17-alpine
docker run -d --name egre-fga -p 8080:8080 openfga/openfga:v1.23.0 run   # in-memory store
curl -s -X POST localhost:8080/stores -d '{"name":"egre"}'                # note the id
export DATABASE_OWNER_URL=postgres://postgres:owner@localhost:5432/postgres
export DATABASE_URL=postgres://egre_app:app@localhost:5432/postgres
export FGA_API_URL=http://localhost:8080 FGA_STORE_ID=<the id>
export BETTER_AUTH_SECRET=local-secret-that-is-long-enough-0123456789
export BETTER_AUTH_URL=http://localhost:3000
pnpm build    # the web app, into apps/web/dist
pnpm start    # migrates, then serves the API and the app at http://localhost:3000
```

To work on the web app, keep `pnpm start` running and run `pnpm dev:web`. Vite serves the app at http://localhost:5173 and passes `/v1`, `/api/auth` and `/healthz` to the API (`EGRE_API_URL`, default `http://127.0.0.1:3000`). Set `BETTER_AUTH_URL` to the Vite address then, since that is the browser's origin.

The image, the same way:

```bash
docker build -t egre .
docker run --rm -p 3000:3000 -e DATABASE_OWNER_URL=... -e DATABASE_URL=... \
  -e FGA_API_URL=... -e FGA_STORE_ID=... -e BETTER_AUTH_SECRET=... -e BETTER_AUTH_URL=http://localhost:3000 egre
```

Inside a container, `localhost` is the container itself: put Postgres, OpenFGA and egre on one Docker network and use the containers' names as hosts. Behind a proxy that re-signs TLS, the build's downloads fail: build where the network is direct, or on Railway.

## Tests

- `pnpm test`: everything against real Postgres and OpenFGA containers.
- `pnpm test:e2e`: builds the web app and walks the main journeys in Chromium against the started API. It needs Playwright and Chromium on the machine (TD36). `EGRE_SCREENSHOT_DIR` keeps its screenshots.
- `pnpm test:authz`: the permission model's own tests, with the fga CLI.
