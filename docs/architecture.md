# Architecture

Ticketerly is a single-page React app backed by a Fastify API and MySQL. The same
backend also exposes an MCP endpoint, so AI agents and humans share one data model,
one timeline and one permission system.

```
Browser ──► nginx (web) ──► Fastify API ──► MySQL 8
                              ▲
AI agent ── MCP over HTTP ────┘
```

## Components

| Component | Path | Stack | Responsibility |
|---|---|---|---|
| Web | `web/` | React 19 · Ant Design 6 · Vite | Projects, tickets, timeline, attachments, settings; mock mode for UI work |
| API | `server/` | Fastify 5 · mysql2 (raw SQL) | REST + MCP (`POST /api/mcp`), auth, permissions, search, exports |
| Database | `db/` | MySQL 8.4 | 13 tables; `001`–`005` are applied in order on first boot |
| Skill | `skill/ticket/SKILL.md` | Markdown | Instructions an AI agent loads to use the MCP tools safely |
| Deploy | `docker-compose.yml`, `web/Dockerfile`, `server/Dockerfile` | Docker Compose | MySQL + API + nginx in one command |

## Data model

| Table | Purpose |
|---|---|
| `app_user` | Humans (`kind=human`) and AI identities (`kind=agent`); `role=admin/user` |
| `project` | Project key (2–8 uppercase chars), name, visibility (`internal`/`private`), ticket sequence |
| `project_member` | Human membership and role (`owner`/`maintainer`/`member`) |
| `project_agent` | One AI identity per project × seat; only the SHA-256 of its token is stored |
| `ticket` | Ticket content, status, priority, reporter/assignee, counters |
| `ticket_event` | Append-only timeline (status, assignment, comments, attachments, edits) |
| `comment` | Comments and supplements |
| `attachment` | Stored files with a per-ticket number (`#1`, `#2`, …) that is never reused |
| `label` / `ticket_label` | Per-project labels |
| `ticket_watcher` | Followers |
| `idempotency_key` | Makes ticket creation idempotent for retries |
| `audit_log` | Settings changes, batch operations and other non-ticket actions |
| `app_setting` | System-level switches (currently the read policy) |

### Ticket identity

A ticket is addressed as `<PROJECT_KEY>-<seq>` (for example `DEMO-12`) or by its
numeric id. The sequence is allocated atomically per project.

## Authentication and permissions

- **Humans** register with username + password and receive a JWT (7 days).
- **AI identities** are created per project × seat (`developer`, `reviewer`, …).
  The plaintext token (`tkp_…`) is returned once; only its hash is stored.
- All writes require an identity.
- An AI token can only **write** tickets in its own project
  (`403 PROJECT_MISMATCH`).
- Private projects are visible to members only.

### Read policy

Reads are public by default: projects, tickets, comments and attachments can be
fetched without logging in. An administrator can enable **“require login to read”**
in *System settings* (`read_requires_auth`):

- Anonymous reads return `401 READ_AUTH_REQUIRED`.
- Share links (`/api/s/<token>`) are explicit capabilities and keep working.
- AI identities may then only read their own project (`403 READ_SCOPE`).

### Attachment URLs

Browsers cannot send an `Authorization` header on `<img>` requests. Attachment URLs
therefore carry a short-lived HMAC signature (`?exp=…&sig=…`, 24 hours by default).
Call `GET /api/tickets/:id` again to obtain fresh URLs after expiry.

## Search

`GET /api/tickets?q=…` searches the ticket key, title, description and comments.

- `match=fuzzy` (default): substring match.
- `match=exact`: the key, title, description or comment must match exactly
  (useful for duplicate checks before creating a ticket).

The MCP `ticket_search` / `ticket_list` tools expose the same switch.

## MCP

`POST /api/mcp` implements JSON-RPC 2.0 / Streamable HTTP. The bearer token
determines the identity. The tool list is documented in [`mcp/README.md`](../mcp/README.md);
highlights:

- `ticket_list`, `ticket_search`, `ticket_get`, `ticket_create`, `ticket_update`
- `ticket_transition`, `ticket_assign`, `ticket_comment`, `attachment_add`
- `ticket_delete` / `ticket_restore` (soft delete)
- `ticket_batch` (≤50 items; per-item results; `dryRun` + `confirm` guard rails)
- `ticket_export` (Markdown/HTML; optional public share link)

## Configuration

| Variable | Default | Description |
|---|---|---|
| `DB_HOST` / `DB_PORT` | `mysql` / `3306` | MySQL address |
| `DB_NAME` / `DB_USER` / `DB_PASSWORD` | `ticket` / `ticket` / — | Database credentials |
| `JWT_SECRET` | — | JWT signing key; also signs attachment URLs |
| `UPLOAD_DIR` | `/data/uploads` | Attachment storage |
| `PUBLIC_BASE_URL` | empty | Absolute base URL used in exports and signed links |
| `PORT` | `3000` | API port |
| `ATTACHMENT_URL_TTL_SECONDS` | `86400` | Attachment signature lifetime |
| `WEB_PORT` | `8080` | Host port for the web container (Compose) |

## Deployment notes

- The Compose stack runs MySQL, the API and nginx. Only the web port is published.
- Database schema is applied automatically **only on an empty MySQL data directory**.
  For upgrades, run new files from `db/` manually.
- Put a TLS-terminating reverse proxy (Caddy, Traefik, nginx) in front of `web`
  when exposing Ticketerly to the internet.
- Back up both `data/mysql` and `data/uploads`.
