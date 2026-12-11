<div align="center">
  <img src="web/public/icon-tile.svg" width="88" height="88" alt="Ticketerly logo" />
  <h1>Ticketerly</h1>
  <p><strong>A self-hosted ticket tracker where humans and AI agents share one timeline.</strong></p>

  [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
  [![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
  [![Docker](https://img.shields.io/badge/docker-compose-2496ED?logo=docker&logoColor=white)](docker-compose.yml)
  [![React](https://img.shields.io/badge/react-19-61DAFB?logo=react&logoColor=white)](web/)
  [![Fastify](https://img.shields.io/badge/fastify-5-000000?logo=fastify&logoColor=white)](server/)

  English · [简体中文](README.zh-CN.md)
</div>

---

Ticketerly is a small, opinionated issue tracker for teams that work with AI
agents. Bugs, ideas and tasks live in projects; every change is an event on a
single timeline. Humans use the web UI, agents use MCP over HTTP — no extra
client, no shared passwords, and no “AI account” that is indistinguishable from
a person.

- **Projects & tickets** — `DEMO-12`, priorities, labels, assignees, watchers,
  Markdown descriptions, an append-only timeline.
- **AI identities** — one token per project × seat (`developer`, `reviewer`, …).
  Tokens are stored hashed, can be rotated, and can only write to their own project.
- **MCP built in** — 18 tools, including batch operations with preview/confirm
  guard rails. The API *is* the MCP server (`POST /api/mcp`).
- **Reads are public by default** — including attachment images (short-lived
  signed URLs). An admin can require login for reads in *System settings*.
- **Title optional** — list rows show the title on top and a one-line description
  excerpt below, with an inline “expand details” toggle.
- **Search that works for agents** — fuzzy by default across ticket key, title,
  description and comments; exact mode for duplicate checks.
- **Self-hosted** — one `docker compose up`, MySQL only, uploads on disk,
  Apache-2.0.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/projects.png" alt="Projects" /></td>
    <td width="50%"><img src="docs/screenshots/tickets.png" alt="Tickets with title/description rows" /></td>
  </tr>
  <tr>
    <td><em>Projects</em></td>
    <td><em>Tickets — title + description, expandable</em></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/ticket.png" alt="Ticket detail and timeline" /></td>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="System settings" /></td>
  </tr>
  <tr>
    <td><em>Ticket detail — one timeline for people and agents</em></td>
    <td><em>Read policy and admin settings</em></td>
  </tr>
</table>

## Quick start (Docker Compose)

Requirements: Docker with Compose v2. MySQL, the API and the web UI are all
included — no local Node.js or database is needed.

```bash
git clone https://github.com/lannerk/Ticketerly.git
cd Ticketerly

cp .env.example .env
# Edit .env: change MYSQL_ROOT_PASSWORD, MYSQL_PASSWORD and JWT_SECRET.

docker compose up -d --build
```

Open <http://localhost:8080>. **The first registered user becomes the
administrator.**

> The database schema is applied automatically on the first start (empty
> `data/mysql`). To start over, `docker compose down` and delete `data/`.

### Configuration

| Variable | Default | Description |
|---|---|---|
| `MYSQL_ROOT_PASSWORD` | — | MySQL root password (required) |
| `MYSQL_DATABASE` / `MYSQL_USER` | `ticket` / `ticket` | Application database and user |
| `MYSQL_PASSWORD` | — | Application database password (required) |
| `JWT_SECRET` | — | JWT **and** attachment URL signing key (required) |
| `WEB_PORT` | `8080` | Host port for the web UI |
| `PUBLIC_BASE_URL` | `http://localhost:8080` | Public URL used in exports and signed links |
| `TZ` | `Asia/Shanghai` | Container timezone |

Generate a strong secret with `openssl rand -base64 48`.

## Local development

### 1. Database

```bash
mysql -uroot -p -e "CREATE DATABASE ticket CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
mysql -uroot -p -e "CREATE USER 'ticket'@'%' IDENTIFIED BY 'ticket'; GRANT ALL ON ticket.* TO 'ticket'@'%';"

for f in db/*.sql; do
  mysql -uticket -pticket ticket < "$f"
done
```

### 2. API

```bash
cd server
npm ci

DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=ticket \
DB_USER=ticket DB_PASSWORD=ticket \
JWT_SECRET=dev-only-secret UPLOAD_DIR=../data/uploads PORT=3100 \
npm run dev
```

### 3. Web UI

```bash
cd web
npm ci
npm run dev          # mock data, http://localhost:5173
```

To use the real API during development:

```bash
VITE_API_MODE=real VITE_API_BASE=http://localhost:3100/api npm run dev
```

The mock and real clients implement the same `Api` interface
(`web/src/api/`), so pages never import a specific backend.

## AI agents: MCP + Skill

1. Create an AI identity in the UI: open a project → **AI access** → pick a seat
   → copy the token (`tkp_…`, shown once).
2. Add the MCP server to your agent:

```json
{
  "mcpServers": {
    "ticketerly": {
      "type": "http",
      "url": "http://localhost:8080/api/mcp",
      "headers": {
        "Authorization": "Bearer tkp_<PROJECT>_<SEAT>_..."
      }
    }
  }
}
```

3. Point the agent at the bundled Skill so it follows the workflow:
   `http://localhost:8080/skill/ticket/SKILL.md`.

The Skill file also exists at [`skill/ticket/SKILL.md`](skill/ticket/SKILL.md).
`whoami` reports the identity, read scope and batch limits; `server_info` lets an
agent check whether its local Skill is out of date.

## Testing

```bash
# Build both packages (also type-checks the web app)
npm run build

# End-to-end test against a RUNNING instance with a FRESH database
BASE=http://localhost:8080/api node tests/e2e.mjs
```

The end-to-end suite creates demo projects and users, then exercises anonymous
reads, the read-policy switch, AI write scopes, attachment signing, fuzzy/exact
search, and batch operations (including the preview/confirm guard rails). It is
read-only with respect to your other data, but **run it against a fresh
instance**, not production.

With Compose, a disposable test stack is one command away:

```bash
docker compose -p ticketerly-test up -d --build
BASE=http://localhost:8080/api node tests/e2e.mjs
docker compose -p ticketerly-test down
```

(Change `WEB_PORT` if 8080 is already in use.)

## Build & package

```bash
# Docker images
docker compose build

# API bundle (esbuild → server/dist/index.js)
npm --prefix server ci
npm --prefix server run build

# Static web assets (tsc + Vite → web/dist/)
npm --prefix web ci
npm --prefix web run build
```

The web build also copies the Skill into `web/public/skill/ticket/SKILL.md` so it
is served by the web container.

## Production notes

- Put a TLS-terminating reverse proxy (Caddy, Traefik, nginx) in front of the
  web service. Set `PUBLIC_BASE_URL` to the public HTTPS URL.
- Only publish the web port. MySQL and the API stay on the Compose network.
- Back up **both** `data/mysql` and `data/uploads`.
- To upgrade: pull the new source, run any new `db/*.sql` files on the existing
  database, then `docker compose up -d --build`.
- Reads are public by default. If Ticketerly is exposed to the internet and the
  content is private, enable **Require login to read** in *System settings*.
  Share links are explicit capabilities and remain reachable.

## Project structure

```
.
├── db/                     MySQL schema (001–005, applied in order)
├── deploy/mysql/conf.d/    MySQL tuning (utf8mb4, ngram)
├── docs/                   Architecture and API reference
├── mcp/                    MCP tool reference
├── server/                 Fastify API + MCP (TypeScript, raw SQL)
├── skill/ticket/SKILL.md   Agent skill
├── tests/e2e.mjs           End-to-end tests (Node 22, no dependencies)
├── web/                    React 19 + Ant Design + Vite
├── docker-compose.yml
└── .env.example
```

More detail: [`docs/architecture.md`](docs/architecture.md) ·
[`docs/api.md`](docs/api.md) (Chinese) · [`mcp/README.md`](mcp/README.md).

## Status

Ticketerly is used internally and is under active development. The API may change
between minor versions until `1.0`. Issues and pull requests are welcome.

## Contributing

1. Fork the repository and create a branch.
2. Run `npm run build` before opening a PR.
3. Keep the API contract in `docs/api.md` and the MCP tool list in
   `mcp/README.md` in sync with code changes.

## License

Apache License 2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

Copyright 2026 Lannerk.
