import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { exec, one, pool, q, tx } from './db.ts';
import { actorFromBearer, hashPassword, JWT_SECRET, sha256, signToken, verifyPassword, type Actor } from './auth.ts';
import { toHtml, toMarkdown, type DocComment, type DocEvent, type DocUser, type TicketDoc } from './render.ts';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });
const API = '/api';
const SERVER_VERSION = '0.5.0';
const SKILL_VERSION = '0.5.0';
const UPLOAD_DIR = process.env.UPLOAD_DIR ?? '/data/uploads';
const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL ?? '').replace(/\/$/, '');
const MAX_FILE = 20 * 1024 * 1024;
/** 附件签名 URL 有效期（秒）；<img> 带不了 Authorization，靠签名放行 */
const ATT_SIG_TTL = Number(process.env.ATTACHMENT_URL_TTL_SECONDS ?? 24 * 3600);
const SETTING_READ_AUTH = 'read_requires_auth';

mkdirSync(UPLOAD_DIR, { recursive: true });
await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: MAX_FILE, files: 10 } });

// 空 body 的 JSON 请求（DELETE / 无参 POST）不要报 400
app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
  const text = String(body ?? '').trim();
  if (!text) return done(null, {});
  try { done(null, JSON.parse(text)); } catch (e) { (e as any).statusCode = 400; done(e as Error, undefined); }
});

class HttpError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (s: number, c: string, m: string) => { throw new HttpError(s, c, m); };

app.setErrorHandler((err, _req, reply) => {
  const e = err as HttpError;
  const status = e.status ?? (e as any).statusCode ?? 500;
  if (status >= 500) app.log.error(err);
  reply.status(status).send({ code: e.code ?? 'INTERNAL', message: e.message ?? '服务器错误' });
});

// ---------------------------------------------------------------- helpers
const U = (r: any, p = ''): DocUser | null => (r?.[`${p}id`] ? {
  id: r[`${p}id`], username: r[`${p}username`], nickname: r[`${p}nickname`], kind: r[`${p}kind`],
} : null);

async function optionalActor(req: any): Promise<Actor | null> {
  return actorFromBearer(req.headers.authorization);
}

/** AI 身份只能写它自己项目；人类按可见性/成员规则 */
function assertWriteScope(actor: Actor, projectId: number) {
  if (actor.projectId && actor.projectId !== projectId) {
    fail(403, 'PROJECT_MISMATCH', 'AI 身份只能写自己项目的 ticket');
  }
}

// ---------------------------------------------------------------- read policy
// read_requires_auth：默认 false（读免登录）。表不存在时也按 false 走，升级前不会把站点锁死。
let readAuthCache: { value: boolean; at: number } | null = null;
async function readRequiresAuth(): Promise<boolean> {
  const now = Date.now();
  if (readAuthCache && now - readAuthCache.at < 10_000) return readAuthCache.value;
  let enabled = false;
  try {
    const row = await one<any>('SELECT value FROM app_setting WHERE `key` = ?', [SETTING_READ_AUTH]);
    const v = row ? (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) : null;
    enabled = v?.enabled === true || v?.enabled === 1 || v?.enabled === 'true';
  } catch {
    enabled = false;
  }
  readAuthCache = { value: enabled, at: now };
  return enabled;
}

/** 读接口统一入口：匿名 + 已开启读需登录 → 401 */
async function readerOf(req: any): Promise<Actor | null> {
  const actor = await optionalActor(req);
  if (!actor && (await readRequiresAuth())) fail(401, 'READ_AUTH_REQUIRED', '本系统已开启「读需登录」');
  return actor;
}

/** 读锁打开时，AI 身份只能读本项目（返回 projectId）；否则 null */
async function agentReadScope(actor: Actor | null): Promise<number | null> {
  if (!actor?.projectId) return null;
  return (await readRequiresAuth()) ? actor.projectId : null;
}

/** 附件签名 URL：<img> 带不了 Bearer，用短期 HMAC 放行（不泄露令牌） */
function attachmentUrl(id: number): string {
  const exp = Math.floor(Date.now() / 1000) + ATT_SIG_TTL;
  const sig = createHmac('sha256', JWT_SECRET).update(`${id}.${exp}`).digest('base64url');
  return `${API}/attachments/${id}?exp=${exp}&sig=${sig}`;
}

function verifyAttachmentUrl(id: number, expRaw: unknown, sigRaw: unknown): boolean {
  const exp = Number(expRaw);
  const sig = String(sigRaw ?? '');
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const want = createHmac('sha256', JWT_SECRET).update(`${id}.${exp}`).digest('base64url');
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}

async function isAdmin(userId: number): Promise<boolean> {
  const u = await one<any>('SELECT role FROM app_user WHERE id = ?', [userId]);
  return u?.role === 'admin';
}

async function requireActor(req: any): Promise<Actor> {
  const actor = await actorFromBearer(req.headers.authorization);
  if (!actor) fail(401, 'UNAUTHORIZED', '请先登录');
  return actor!;
}

async function projectByKey(key: string, actor: Actor | null) {
  const p = await one('SELECT * FROM project WHERE `key` = ? AND archived_at IS NULL', [key.toUpperCase()]);
  if (!p) fail(404, 'NOT_FOUND', `项目 ${key} 不存在`);
  if (p.visibility === 'private') {
    if (!actor) fail(401, 'UNAUTHORIZED', '私有项目需要登录');
    const m = await one('SELECT 1 AS x FROM project_member WHERE project_id = ? AND user_id = ?', [p.id, actor.userId]);
    const owner = p.owner_id === actor.userId ? { x: 1 } : null;
    const agentOfProject = actor.projectId === p.id ? { x: 1 } : null;
    if (!m && !owner && !agentOfProject) fail(403, 'FORBIDDEN', '无权访问该私有项目');
  }
  if (actor?.projectId && actor.projectId !== p.id && (await readRequiresAuth())) {
    fail(403, 'READ_SCOPE', '已开启「读需登录」：AI 身份只能访问本项目');
  }
  return p;
}

async function isMember(projectId: number, actor: Actor) {
  if (actor.projectId === projectId) return true;
  const m = await one('SELECT 1 AS x FROM project_member WHERE project_id = ? AND user_id = ?', [projectId, actor.userId]);
  if (m) return true;
  const p = await one('SELECT owner_id FROM project WHERE id = ?', [projectId]);
  return p?.owner_id === actor.userId;
}

async function resolveTicket(projectId: number, keyOrId: string) {
  const raw = String(keyOrId);
  if (/^\d+$/.test(raw)) {
    const t = await one('SELECT * FROM ticket WHERE id = ? AND project_id = ?', [Number(raw), projectId]);
    if (t) return t;
  }
  const t = await one('SELECT * FROM ticket WHERE project_id = ? AND CONCAT((SELECT `key` FROM project WHERE id = ?), "-", seq) = ?', [projectId, projectId, raw.toUpperCase()]);
  if (!t) fail(404, 'NOT_FOUND', 'Ticket 不存在');
  return t;
}

const TICKET_SELECT = `
  SELECT t.*, p.key AS project_key, p.name AS project_name, p.visibility,
         r.id AS rep_id, r.username AS rep_username, r.nickname AS rep_nickname, r.kind AS rep_kind,
         a.id AS asg_id, a.username AS asg_username, a.nickname AS asg_nickname, a.kind AS asg_kind
    FROM ticket t
    JOIN project p ON p.id = t.project_id
    JOIN app_user r ON r.id = t.reporter_id
    LEFT JOIN app_user a ON a.id = t.assignee_id`;

const TICKET_KEY_SQL = "CONCAT((SELECT p2.`key` FROM project p2 WHERE p2.id = t.project_id), '-', t.seq)";

/**
 * 搜索匹配条件（REST 与 MCP 共用，口径一致）：
 * - fuzzy（默认）：编号 / 标题 / 描述 / 评论 任意子串（不区分大小写），编号 12 能命中 DEMO-12
 * - exact：编号完全相等，或标题 / 描述 / 评论 完全相等（查重、精确对编号用）
 */
function searchKeywordWhere(keyword: string, mode: unknown) {
  if (String(mode ?? 'fuzzy').toLowerCase() === 'exact') {
    return {
      sql: `(${TICKET_KEY_SQL} = ? OR t.title = ? OR t.description = ? OR EXISTS (SELECT 1 FROM comment c WHERE c.ticket_id = t.id AND c.body = ?))`,
      params: [keyword, keyword, keyword, keyword],
    };
  }
  const escaped = keyword.replace(/[\\%_]/g, (c) => `\\${c}`);
  const like = `%${escaped}%`;
  return {
    sql: `(${TICKET_KEY_SQL} LIKE ? OR t.title LIKE ? OR t.description LIKE ? OR EXISTS (SELECT 1 FROM comment c WHERE c.ticket_id = t.id AND c.body LIKE ?))`,
    params: [like, like, like, like],
  };
}

async function labelsOf(ids: number[]) {
  if (!ids.length) return new Map<number, any[]>();
  const rows = await q(`SELECT tl.ticket_id, l.id, l.name, l.color FROM ticket_label tl JOIN label l ON l.id = tl.label_id WHERE tl.ticket_id IN (${ids.map(() => '?').join(',')})`, ids);
  const m = new Map<number, any[]>();
  for (const r of rows) {
    if (!m.has(r.ticket_id)) m.set(r.ticket_id, []);
    m.get(r.ticket_id)!.push({ id: r.id, name: r.name, color: r.color });
  }
  return m;
}

/** 列表里没标题时用描述开头顶上：去 markdown 标记、压空白、过长加 ... */
function excerptOf(text: unknown, max = 80): string {
  const s = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

function baseTicket(r: any, labels: any[]) {
  return {
    id: r.id,
    key: `${r.project_key}-${r.seq}`,
    seq: r.seq,
    projectKey: r.project_key,
    projectName: r.project_name,
    type: r.type,
    title: r.title,
    excerpt: excerptOf(r.description),
    status: r.status,
    priority: r.priority,
    reporter: U(r, 'rep_'),
    assignee: U(r, 'asg_'),
    labels,
    reopenCount: r.reopen_count,
    commentCount: r.comment_count,
    attachmentCount: r.attachment_count,
    createdAt: r.created_at,
    updatedAt: r.last_event_at, // 与 lastEventAt 同口径：行变更（如分享令牌）不算更新
    lastEventAt: r.last_event_at,
    closedAt: r.closed_at,
  };
}

async function buildDoc(ticketId: number): Promise<TicketDoc> {
  const t = await one(`${TICKET_SELECT} WHERE t.id = ?`, [ticketId]);
  if (!t) fail(404, 'NOT_FOUND', 'Ticket 不存在');
  const labels = (await labelsOf([ticketId])).get(ticketId) ?? [];
  const attRows = await q(
    `SELECT at.*, u.id AS up_id, u.username AS up_username, u.nickname AS up_nickname, u.kind AS up_kind
       FROM attachment at JOIN app_user u ON u.id = at.uploader_id WHERE at.ticket_id = ? ORDER BY at.seq`, [ticketId]);
  const base = baseTicket(t, labels);
  const attachments = attRows.map((a) => ({
    id: a.id, no: a.seq, filename: a.filename, mime: a.mime, size: a.size,
    description: a.description, commentId: a.comment_id,
    uploader: U(a, 'up_') as DocUser, url: publicUrl(attachmentUrl(a.id)), createdAt: a.created_at,
  }));
  const cmRows = await q(
    `SELECT c.*, u.id AS au_id, u.username AS au_username, u.nickname AS au_nickname, u.kind AS au_kind
       FROM comment c JOIN app_user u ON u.id = c.author_id WHERE c.ticket_id = ? ORDER BY c.id`, [ticketId]);
  const comments: DocComment[] = cmRows.map((c) => ({
    id: c.id, kind: c.kind, body: c.body, author: U(c, 'au_') as DocUser, createdAt: c.created_at,
    attachments: attachments.filter((a) => a.commentId === c.id),
  }));
  const evRows = await q(
    `SELECT e.*, u.id AS ac_id, u.username AS ac_username, u.nickname AS ac_nickname, u.kind AS ac_kind
       FROM ticket_event e JOIN app_user u ON u.id = e.actor_id WHERE e.ticket_id = ? ORDER BY e.id`, [ticketId]);
  const events: DocEvent[] = evRows.map((e) => ({
    id: e.id, type: e.type, fromValue: e.from_value, toValue: e.to_value,
    meta: e.meta ? (typeof e.meta === 'string' ? JSON.parse(e.meta) : e.meta) : null,
    actor: U(e, 'ac_') as DocUser, createdAt: e.created_at,
  }));
  const watcherRows = await q(
    `SELECT u.id, u.username, u.nickname, u.kind FROM ticket_watcher w JOIN app_user u ON u.id = w.user_id WHERE w.ticket_id = ?`,
    [ticketId]);
  return {
    ...base,
    description: t.description ?? '',
    projectKey: t.project_key, projectName: t.project_name,
    project: { id: t.project_id, key: t.project_key, name: t.project_name },
    watchers: watcherRows,
    attachments, comments, events,
  } as TicketDoc & { project: unknown; watchers: unknown[] };
}

async function touch(ticketId: number) {
  await exec('UPDATE ticket SET last_event_at = NOW() WHERE id = ?', [ticketId]);
}

async function addEvent(ticketId: number, actorId: number, type: string, opts: { from?: string | null; to?: string | null; meta?: unknown; commentId?: number | null } = {}) {
  await exec(
    'INSERT INTO ticket_event (ticket_id, actor_id, type, from_value, to_value, meta, comment_id) VALUES (?,?,?,?,?,?,?)',
    [ticketId, actorId, type, opts.from ?? null, opts.to ?? null, opts.meta ? JSON.stringify(opts.meta) : null, opts.commentId ?? null],
  );
  await touch(ticketId);
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', heic: 'image/heic',
  pdf: 'application/pdf', txt: 'text/plain', log: 'text/plain', md: 'text/markdown',
  json: 'application/json', zip: 'application/zip', gz: 'application/gzip',
};

function guessMime(filename: string, provided?: string): string {
  const p = String(provided ?? '').split(';')[0].trim().toLowerCase();
  if (p && p !== 'application/octet-stream' && p !== 'binary/octet-stream') return p;
  const ext = (filename.split('.').pop() ?? '').toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

async function saveUpload(file: { filename: string; mimeType: string; buffer: Buffer }, projectKey: string) {
  const hash = createHash('sha256').update(file.buffer).digest('hex');
  const now = new Date();
  const rel = join('projects', projectKey, String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), `${hash}${extname(file.filename).slice(0, 12)}`);
  const abs = join(UPLOAD_DIR, rel);
  mkdirSync(join(UPLOAD_DIR, 'projects', projectKey, String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0')), { recursive: true });
  writeFileSync(abs, file.buffer);
  return { hash, rel, size: file.buffer.length, mime: guessMime(file.filename, file.mimeType) };
}

const publicUrl = (path: string) => `${PUBLIC_BASE}${path}`;

function docForShare(doc: TicketDoc, token: string): TicketDoc {
  return {
    ...doc,
    attachments: doc.attachments.map((a) => ({ ...a, url: publicUrl(`${API}/s/${token}/a/${a.no}`) })),
    comments: doc.comments.map((c) => ({
      ...c,
      attachments: c.attachments.map((a) => ({ ...a, url: publicUrl(`${API}/s/${token}/a/${a.no}`) })),
    })),
  };
}

// ---------------------------------------------------------------- health
app.get(`${API}/health`, async () => {
  const db = await one('SELECT 1 AS ok');
  return { ok: db?.ok === 1, time: new Date().toISOString() };
});

// ---------------------------------------------------------------- auth
app.post(`${API}/auth/register`, async (req) => {
  const b = req.body as any;
  const username = String(b?.username ?? '').toLowerCase().trim();
  const nickname = String(b?.nickname ?? '').trim();
  const password = String(b?.password ?? '');
  if (!/^[a-z][a-z0-9_]{2,31}$/.test(username)) fail(400, 'INVALID_USERNAME', '用户名需小写字母开头，3-32 位小写字母/数字/下划线');
  if (nickname.length < 1 || nickname.length > 32) fail(400, 'INVALID_NICKNAME', '昵称 1-32 字');
  if (password.length < 6) fail(400, 'WEAK_PASSWORD', '密码至少 6 位');
  if (await one('SELECT id FROM app_user WHERE username = ?', [username])) fail(409, 'USERNAME_TAKEN', '用户名已被占用');
  // 首个注册的人类 = 管理员（系统设置只有 admin 能改；已有库由 db/005 补位）
  const firstAdmin = !(await one('SELECT id FROM app_user WHERE role = "admin" LIMIT 1'));
  const role = firstAdmin ? 'admin' : 'user';
  const res = await exec('INSERT INTO app_user (username, nickname, email, password_hash, role) VALUES (?,?,?,?,?)',
    [username, nickname, b.email ? String(b.email).slice(0, 128) : null, hashPassword(password), role]);
  const user = { id: res.insertId, username, nickname, email: b.email ?? null, kind: 'human', role };
  return { user, token: signToken(res.insertId) };
});

app.post(`${API}/auth/login`, async (req) => {
  const b = req.body as any;
  const username = String(b?.username ?? '').toLowerCase().trim();
  const u = await one<any>('SELECT * FROM app_user WHERE username = ? AND kind = "human" AND status = "active"', [username]);
  if (!u || !verifyPassword(String(b?.password ?? ''), u.password_hash)) fail(401, 'BAD_CREDENTIALS', '用户名或密码不对');
  await exec('UPDATE app_user SET last_login_at = NOW() WHERE id = ?', [u.id]);
  return {
    user: { id: u.id, username: u.username, nickname: u.nickname, email: u.email, kind: u.kind, role: u.role },
    token: signToken(u.id),
  };
});

app.get(`${API}/me`, async (req) => {
  const a = await requireActor(req);
  const role = (await isAdmin(a.userId)) ? 'admin' : 'user';
  return { id: a.userId, username: a.username, nickname: a.nickname, kind: a.kind, projectId: a.projectId, seatKey: a.seatKey, role };
});

// ---------------------------------------------------------------- settings
// 读策略对外公开（前端要知道匿名能不能读）；写只有管理员能动。
app.get(`${API}/settings`, async () => ({ readRequiresAuth: await readRequiresAuth() }));

app.put(`${API}/settings`, async (req) => {
  const a = await requireActor(req);
  if (!(await isAdmin(a.userId))) fail(403, 'FORBIDDEN', '只有管理员能改系统设置');
  const b = req.body as any;
  if (typeof b?.readRequiresAuth !== 'boolean') fail(400, 'INVALID', 'readRequiresAuth 必须是布尔值');
  await exec(
    'INSERT INTO app_setting (`key`, value, updated_by) VALUES (?,?,?) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)',
    [SETTING_READ_AUTH, JSON.stringify({ enabled: b.readRequiresAuth }), a.userId],
  );
  readAuthCache = { value: b.readRequiresAuth, at: Date.now() };
  await exec('INSERT INTO audit_log (actor_id, action, target, detail) VALUES (?,?,?,?)',
    [a.userId, 'setting_changed', SETTING_READ_AUTH, JSON.stringify({ enabled: b.readRequiresAuth })]);
  return { readRequiresAuth: b.readRequiresAuth };
});

app.get(`${API}/users`, async (req) => {
  const actor = await readerOf(req);
  const admin = actor ? await isAdmin(actor.userId) : false;
  const rows = await q('SELECT id, username, nickname, email, kind, role FROM app_user WHERE status = "active" ORDER BY kind, id');
  return rows.map((u: any) => ({
    ...u,
    email: admin || actor?.userId === u.id ? u.email : null,
    role: admin || actor?.userId === u.id ? u.role : 'user',
  }));
});

// ---------------------------------------------------------------- projects
app.get(`${API}/projects`, async (req) => {
  const actor = await readerOf(req);
  const agentScope = await agentReadScope(actor);
  const qq = String((req.query as any)?.q ?? '').trim();
  const rows = await q(
    `SELECT p.*, u.id AS ow_id, u.username AS ow_username, u.nickname AS ow_nickname, u.kind AS ow_kind,
            (SELECT COUNT(*) FROM project_member m WHERE m.project_id = p.id) AS member_count,
            (SELECT COUNT(*) FROM ticket t WHERE t.project_id = p.id AND t.status = 'open') AS c_open,
            (SELECT COUNT(*) FROM ticket t WHERE t.project_id = p.id AND t.status = 'in_progress') AS c_progress,
            (SELECT COUNT(*) FROM ticket t WHERE t.project_id = p.id AND t.status = 'done') AS c_done,
            (SELECT COUNT(*) FROM ticket t WHERE t.project_id = p.id AND t.status <> 'deleted') AS c_total
       FROM project p JOIN app_user u ON u.id = p.owner_id
      WHERE p.archived_at IS NULL
        AND (p.visibility = 'internal'
             OR (? IS NOT NULL AND (p.owner_id = ? OR EXISTS (SELECT 1 FROM project_member m WHERE m.project_id = p.id AND m.user_id = ?)))
             OR (? IS NOT NULL AND p.id = ?))
        AND (? IS NULL OR p.id = ?)
        AND (? = '' OR p.name LIKE ? OR p.\`key\` LIKE ?)
      ORDER BY c_open + c_progress DESC, p.id`,
    [actor?.userId ?? null, actor?.userId ?? null, actor?.userId ?? null, agentScope, agentScope,
      agentScope, agentScope, qq, `%${qq}%`, `%${qq}%`],
  );
  return {
    items: rows.map((p) => ({
      id: p.id, key: p.key, name: p.name, description: p.description, visibility: p.visibility,
      owner: U(p, 'ow_'), memberCount: p.member_count,
      counts: { open: p.c_open, in_progress: p.c_progress, done: p.c_done, total: p.c_total },
      createdAt: p.created_at,
    })),
    total: rows.length, page: 1, pageSize: rows.length,
  };
});

app.post(`${API}/projects`, async (req) => {
  const a = await requireActor(req);
  const b = req.body as any;
  const key = String(b?.key ?? '').toUpperCase().trim();
  const name = String(b?.name ?? '').trim();
  if (!/^[A-Z][A-Z0-9]{1,7}$/.test(key)) fail(400, 'INVALID_KEY', '项目 key 需 2-8 位大写字母/数字，且以字母开头');
  if (!name) fail(400, 'INVALID_NAME', '项目名不能为空');
  if (await one('SELECT id FROM project WHERE `key` = ?', [key])) fail(409, 'KEY_TAKEN', '项目 key 已存在');
  const id = await tx(async (conn) => {
    const [r] = await conn.execute(
      'INSERT INTO project (`key`, name, description, visibility, owner_id) VALUES (?,?,?,?,?)',
      [key, name.slice(0, 64), b.description ?? null, b.visibility === 'private' ? 'private' : 'internal', a.userId],
    );
    const pid = (r as any).insertId as number;
    await conn.execute('INSERT INTO project_member (project_id, user_id, role) VALUES (?,?,?)', [pid, a.userId, 'owner']);
    return pid;
  });
  const p = await one('SELECT * FROM project WHERE id = ?', [id]);
  return { id, key: p!.key, name: p!.name, description: p!.description, visibility: p!.visibility, owner: { id: a.userId, username: a.username, nickname: a.nickname, kind: a.kind }, memberCount: 1, counts: { open: 0, in_progress: 0, done: 0, total: 0 }, createdAt: p!.created_at };
});

app.get(`${API}/projects/:key`, async (req) => {
  const a = await readerOf(req);
  const p = await projectByKey((req.params as any).key, a);
  const members = await q(
    `SELECT m.role, m.created_at, u.id, u.username, u.nickname, u.kind
       FROM project_member m JOIN app_user u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.role, m.user_id`, [p.id]);
  const counts = await one<any>(
    `SELECT SUM(status='open') AS o, SUM(status='in_progress') AS i, SUM(status='done') AS d, SUM(status<>'deleted') AS t FROM ticket WHERE project_id = ?`, [p.id]);
  return {
    id: p.id, key: p.key, name: p.name, description: p.description, visibility: p.visibility,
    owner: { id: p.owner_id, username: '', nickname: '', kind: 'human' },
    memberCount: members.length,
    counts: { open: Number(counts?.o ?? 0), in_progress: Number(counts?.i ?? 0), done: Number(counts?.d ?? 0), total: Number(counts?.t ?? 0) },
    createdAt: p.created_at,
    members: members.map((m) => ({ user: { id: m.id, username: m.username, nickname: m.nickname, kind: m.kind }, role: m.role, createdAt: m.created_at })),
  };
});

app.patch(`${API}/projects/:key`, async (req) => {
  const a = await requireActor(req);
  const p = await projectByKey((req.params as any).key, a);
  if (!(await isMember(p.id, a))) fail(403, 'FORBIDDEN', '只有项目成员能改设置');
  const b = req.body as any;
  await exec('UPDATE project SET name = COALESCE(?, name), description = COALESCE(?, description), visibility = COALESCE(?, visibility) WHERE id = ?',
    [b.name ?? null, b.description ?? null, b.visibility ?? null, p.id]);
  return { ok: true };
});

app.get(`${API}/projects/:key/members`, async (req) => {
  const a = await readerOf(req);
  const p = await projectByKey((req.params as any).key, a);
  const rows = await q(`SELECT m.role, m.created_at, u.id, u.username, u.nickname, u.kind FROM project_member m JOIN app_user u ON u.id=m.user_id WHERE m.project_id=? ORDER BY m.role, u.id`, [p.id]);
  return rows.map((m) => ({ user: { id: m.id, username: m.username, nickname: m.nickname, kind: m.kind }, role: m.role, createdAt: m.created_at }));
});

app.post(`${API}/projects/:key/members`, async (req) => {
  const a = await requireActor(req);
  const p = await projectByKey((req.params as any).key, a);
  if (!(await isMember(p.id, a))) fail(403, 'FORBIDDEN', '只有项目成员能加人');
  const userId = Number((req.body as any)?.userId);
  if (!userId) fail(400, 'INVALID', '缺少 userId');
  await exec('INSERT IGNORE INTO project_member (project_id, user_id, role) VALUES (?,?,?)', [p.id, userId, 'member']);
  const rows = await q(`SELECT m.role, m.created_at, u.id, u.username, u.nickname, u.kind FROM project_member m JOIN app_user u ON u.id=m.user_id WHERE m.project_id=?`, [p.id]);
  return rows.map((m) => ({ user: { id: m.id, username: m.username, nickname: m.nickname, kind: m.kind }, role: m.role, createdAt: m.created_at }));
});

app.delete(`${API}/projects/:key/members/:userId`, async (req) => {
  const a = await requireActor(req);
  const p = await projectByKey((req.params as any).key, a);
  if (!(await isMember(p.id, a))) fail(403, 'FORBIDDEN', '只有项目成员能移除');
  await exec('DELETE FROM project_member WHERE project_id = ? AND user_id = ?', [p.id, Number((req.params as any).userId)]);
  return { ok: true };
});

// ---------------------------------------------------------------- agents
app.get(`${API}/projects/:key/agents`, async (req) => {
  const a = await readerOf(req);
  const p = await projectByKey((req.params as any).key, a);
  const rows = await q(
    `SELECT ag.*, u.id AS ac_id, u.username AS ac_username, u.nickname AS ac_nickname, u.kind AS ac_kind
       FROM project_agent ag JOIN app_user u ON u.id = ag.actor_user_id WHERE ag.project_id = ? ORDER BY ag.id`, [p.id]);
  return rows.map((r) => ({
    id: r.id, seatKey: r.seat_key, displayName: r.display_name, actor: U(r, 'ac_'),
    lastUsedAt: r.last_used_at, revokedAt: r.revoked_at, createdAt: r.created_at,
  }));
});

app.post(`${API}/projects/:key/agents`, async (req) => {
  const a = await requireActor(req);
  const p = await projectByKey((req.params as any).key, a);
  if (!(await isMember(p.id, a))) fail(403, 'FORBIDDEN', '只有项目成员能创建身份');
  const b = req.body as any;
  const seatKey = String(b?.seatKey ?? '').trim();
  const displayName = String(b?.displayName ?? '').trim() || seatKey;
  if (!/^[a-z][a-z0-9_]{1,31}$/.test(seatKey)) fail(400, 'INVALID_SEAT', '席位 key 需小写字母开头，2-32 位');

  const token = `tkp_${p.key}_${seatKey}_${randomBytes(18).toString('base64url')}`;
  const result = await tx(async (conn) => {
    const [exist] = await conn.query('SELECT * FROM project_agent WHERE project_id = ? AND seat_key = ?', [p.id, seatKey]);
    const row = (exist as any[])[0];
    let actorUserId: number;
    if (row) {
      actorUserId = row.actor_user_id;
      await conn.execute('UPDATE project_agent SET token_hash = ?, token_prefix = ?, revoked_at = NULL, display_name = ? WHERE id = ?',
        [sha256(token), token.slice(0, 16), displayName, row.id]);
    } else {
      const [u] = await conn.execute('INSERT INTO app_user (username, nickname, kind, password_hash) VALUES (?,?,?,NULL)',
        [`agent_${seatKey}_${p.id}`, displayName.slice(0, 32), 'agent']);
      actorUserId = (u as any).insertId;
      await conn.execute('INSERT INTO project_agent (project_id, seat_key, display_name, actor_user_id, token_hash, token_prefix, created_by) VALUES (?,?,?,?,?,?,?)',
        [p.id, seatKey, displayName.slice(0, 64), actorUserId, sha256(token), token.slice(0, 16), a.userId]);
    }
    return actorUserId;
  });
  const agent = await one(
    `SELECT ag.*, u.id AS ac_id, u.username AS ac_username, u.nickname AS ac_nickname, u.kind AS ac_kind
       FROM project_agent ag JOIN app_user u ON u.id = ag.actor_user_id WHERE ag.project_id = ? AND ag.seat_key = ?`, [p.id, seatKey]);
  return {
    agent: {
      id: agent!.id, seatKey: agent!.seat_key, displayName: agent!.display_name, actor: U(agent, 'ac_'),
      lastUsedAt: agent!.last_used_at, revokedAt: agent!.revoked_at, createdAt: agent!.created_at,
    },
    token,
  };
});

app.delete(`${API}/projects/:key/agents/:id`, async (req) => {
  const a = await requireActor(req);
  const p = await projectByKey((req.params as any).key, a);
  if (!(await isMember(p.id, a))) fail(403, 'FORBIDDEN', '只有项目成员能吊销');
  await exec('UPDATE project_agent SET revoked_at = NOW() WHERE id = ? AND project_id = ?', [Number((req.params as any).id), p.id]);
  return { ok: true };
});

// ---------------------------------------------------------------- tickets
app.get(`${API}/tickets`, async (req) => {
  const actor = await readerOf(req);
  const agentScope = await agentReadScope(actor);
  const z = req.query as any;
  if ((z.assignee === 'me' || z.reporter === 'me') && !actor) fail(401, 'UNAUTHORIZED', '“我”相关筛选需要登录');
  if (!actor && String(z.status ?? '').includes('deleted')) fail(401, 'UNAUTHORIZED', '已删除的 ticket 需要登录');
  const where: string[] = ['1=1'];
  const args: unknown[] = [];
  // 默认不显示已删除；只有显式筛选 status 时才按它来
  if (!z.status) where.push("t.status <> 'deleted'");

  if (z.project) {
    const p = await projectByKey(String(z.project), actor);
    where.push('t.project_id = ?'); args.push(p.id);
  } else if (agentScope) {
    // 读锁打开：AI 只能看本项目，跨项目列表强制收窄
    where.push('t.project_id = ?'); args.push(agentScope);
  } else {
    // 跨项目列表：private 项目只给成员/负责人（匿名和非成员一律看不到）
    where.push(`EXISTS (SELECT 1 FROM project p WHERE p.id = t.project_id AND p.archived_at IS NULL
                 AND (p.visibility = 'internal'
                      OR (? IS NOT NULL AND (p.owner_id = ? OR EXISTS (SELECT 1 FROM project_member m WHERE m.project_id = p.id AND m.user_id = ?)))))`);
    args.push(actor?.userId ?? null, actor?.userId ?? null, actor?.userId ?? null);
  }
  if (z.type) { where.push(`t.type IN (${String(z.type).split(',').map(() => '?').join(',')})`); args.push(...String(z.type).split(',')); }
  if (z.status) { where.push(`t.status IN (${String(z.status).split(',').map(() => '?').join(',')})`); args.push(...String(z.status).split(',')); }
  if (z.priority) { where.push(`t.priority IN (${String(z.priority).split(',').map(() => '?').join(',')})`); args.push(...String(z.priority).split(',')); }
  if (z.assignee === 'me') { where.push('t.assignee_id = ?'); args.push(actor!.userId); }
  else if (z.assignee === 'unassigned') where.push('t.assignee_id IS NULL');
  else if (z.assignee && /^\d+$/.test(String(z.assignee))) { where.push('t.assignee_id = ?'); args.push(Number(z.assignee)); }
  if (z.reporter === 'me') { where.push('t.reporter_id = ?'); args.push(actor!.userId); }
  else if (z.reporter && /^\d+$/.test(String(z.reporter))) { where.push('t.reporter_id = ?'); args.push(Number(z.reporter)); }
  if (z.hasAttachment === 'true' || z.hasAttachment === true) where.push('t.attachment_count > 0');
  if (z.label) { where.push('EXISTS (SELECT 1 FROM ticket_label tl JOIN label l ON l.id=tl.label_id WHERE tl.ticket_id=t.id AND l.name = ?)'); args.push(String(z.label)); }

  const keyword = String(z.q ?? '').trim();
  const matchMode = String(z.match ?? z.mode ?? 'fuzzy').toLowerCase() === 'exact' ? 'exact' : 'fuzzy';
  const w = [...where];
  const a2 = [...args];
  if (keyword) {
    const m = searchKeywordWhere(keyword, matchMode);
    w.push(m.sql);
    a2.push(...m.params);
  }
  const order = z.sort === 'created' ? 't.created_at DESC'
    : z.sort === 'priority' ? "FIELD(t.priority,'p0','p1','p2','p3'), t.last_event_at DESC"
    : 't.last_event_at DESC';
  const page = Math.max(1, Number(z.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(z.pageSize ?? 20)));
  const rows = await q(`${TICKET_SELECT} WHERE ${w.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, [...a2, pageSize, (page - 1) * pageSize]);
  const [{ total }] = await q<any>(`SELECT COUNT(*) AS total FROM ticket t WHERE ${w.join(' AND ')}`, a2);
  const lm = await labelsOf(rows.map((r) => r.id));
  return {
    items: rows.map((r) => baseTicket(r, lm.get(r.id) ?? [])),
    total: Number(total), page, pageSize, match: matchMode,
  };
});

app.post(`${API}/tickets`, async (req) => {
  const actor = await requireActor(req);
  const b = req.body as any;
  const projectKey = String(b?.projectKey ?? b?.project ?? '').trim();
  const p = await projectByKey(projectKey, actor);
  assertWriteScope(actor, p.id);
  const type = String(b?.type ?? '');
  if (!['bug', 'idea', 'task'].includes(type)) fail(400, 'INVALID_TYPE', '类型必须是 bug/idea/task');
  const title = String(b?.title ?? '').trim().slice(0, 200);
  const clientRequestId = b?.clientRequestId ? String(b.clientRequestId).slice(0, 64) : null;
  const assignee = b?.assigneeId
    ? await one<any>('SELECT id, nickname FROM app_user WHERE id = ?', [Number(b.assigneeId)])
    : null;

  if (clientRequestId) {
    const key = sha256(`${actor.userId}:${clientRequestId}`);
    const hit = await one<any>('SELECT response FROM idempotency_key WHERE `key` = ?', [key]);
    // mysql2 对 JSON 列会直接返回对象，避免 JSON.parse 再套一层
    if (hit) return typeof hit.response === 'string' ? JSON.parse(hit.response) : hit.response;
  }

  const id = await tx(async (conn) => {
    await conn.execute('UPDATE project SET seq_counter = LAST_INSERT_ID(seq_counter + 1) WHERE id = ?', [p.id]);
    const [[seqRow]] = await conn.query('SELECT LAST_INSERT_ID() AS seq') as any;
    const seq = Number(seqRow.seq);
    const [ins] = await conn.execute(
      `INSERT INTO ticket (project_id, seq, type, title, description, status, priority, reporter_id, assignee_id)
       VALUES (?,?,?,?,?, 'open', ?, ?, ?)`,
      [p.id, seq, type, title.slice(0, 200), b.description ?? '', b.priority ?? 'p2', actor.userId, assignee?.id ?? null],
    );
    const tid = (ins as any).insertId as number;
    await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type) VALUES (?,?,?)', [tid, actor.userId, 'created']);
    if (assignee) {
      await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, to_value, meta) VALUES (?,?,?,?,?)',
        [tid, actor.userId, 'assigned', String(assignee.id), JSON.stringify({ assignee: assignee.nickname })]);
    }
    for (const name of (b.labels ?? []) as string[]) {
      const [lr] = await conn.query('SELECT id FROM label WHERE project_id = ? AND name = ?', [p.id, name]);
      let lid = (lr as any[])[0]?.id as number | undefined;
      if (!lid) {
        const [ins] = await conn.execute('INSERT INTO label (project_id, name, color) VALUES (?,?,?)', [p.id, String(name).slice(0, 32), 'default']);
        lid = (ins as any).insertId;
      }
      await conn.execute('INSERT IGNORE INTO ticket_label (ticket_id, label_id) VALUES (?,?)', [tid, lid]);
    }
    return tid;
  });

  const doc = await buildDoc(id);
  const dto = { ...doc, project: { key: p.key, name: p.name } };
  if (clientRequestId) {
    await exec('INSERT INTO idempotency_key (`key`, actor_id, endpoint, response) VALUES (?,?,?,?)',
      [sha256(`${actor.userId}:${clientRequestId}`), actor.userId, 'ticket_create', JSON.stringify(dto)]);
  }
  return dto;
});

async function ticketForActor(req: any) {
  const actor = await optionalActor(req);
  const raw = String((req.params as any).keyOrId);
  if (actor?.projectId) {
    // AI 先按本项目解析；本项目没有再看显式前缀/数字 id（读锁打开时禁止跨项目）
    const own = await resolveTicket(actor.projectId, raw).catch(() => null);
    if (own) return { actor, ticket: own, project: await one('SELECT * FROM project WHERE id = ?', [actor.projectId]) };
    if (await readRequiresAuth()) fail(403, 'READ_SCOPE', '已开启「读需登录」：AI 身份只能读本项目');
  }
  // 数字 id：先按 id 找，再按它所在项目做可见性检查
  if (/^\d+$/.test(raw)) {
    const t = await one('SELECT * FROM ticket WHERE id = ?', [Number(raw)]);
    if (t) {
      const p = await one('SELECT * FROM project WHERE id = ?', [t.project_id]);
      if (!p) fail(404, 'NOT_FOUND', '项目不存在');
      if (p.visibility === 'private' && !(actor && (await isMember(p.id, actor)))) fail(403, 'FORBIDDEN', '无权访问该私有项目');
      if (actor?.projectId && actor.projectId !== t.project_id && (await readRequiresAuth())) {
        fail(403, 'READ_SCOPE', '已开启「读需登录」：AI 身份只能读本项目');
      }
      return { actor, ticket: t, project: p };
    }
  }
  const m = /^([A-Za-z0-9]{2,8})-(\d+)$/.exec(raw);
  if (!m) fail(400, 'INVALID_ID', '请用 DEMO-12 或数字 id');
  const p = await projectByKey(m[1], actor);
  const t = await resolveTicket(p.id, raw);
  return { actor, ticket: t, project: p };
}

app.get(`${API}/tickets/:keyOrId`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor && (await readRequiresAuth())) fail(401, 'READ_AUTH_REQUIRED', '本系统已开启「读需登录」');
  const doc = await buildDoc(ticket.id);
  const member = actor ? await isMember(ticket.project_id, actor) : false;
  return { ...doc, shareToken: member ? ticket.share_token : null };
});

app.patch(`${API}/tickets/:keyOrId`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  const b = req.body as any;
  const nextTitle = b.title === undefined ? undefined : String(b.title).trim().slice(0, 200);
  if (nextTitle !== undefined && nextTitle !== (ticket.title ?? '')) {
    await exec('UPDATE ticket SET title = ? WHERE id = ?', [nextTitle, ticket.id]);
    await addEvent(ticket.id, actor.userId, 'title_changed', { from: ticket.title, to: nextTitle });
  }
  if (b.description !== undefined && b.description !== ticket.description) {
    await exec('UPDATE ticket SET description = ? WHERE id = ?', [String(b.description), ticket.id]);
    await addEvent(ticket.id, actor.userId, 'description_changed');
  }
  if (b.type && b.type !== ticket.type) {
    await exec('UPDATE ticket SET type = ? WHERE id = ?', [b.type, ticket.id]);
    await addEvent(ticket.id, actor.userId, 'type_changed', { from: ticket.type, to: b.type });
  }
  if (b.priority && b.priority !== ticket.priority) {
    await exec('UPDATE ticket SET priority = ? WHERE id = ?', [b.priority, ticket.id]);
    await addEvent(ticket.id, actor.userId, 'priority_changed', { from: ticket.priority, to: b.priority });
  }
  if (Array.isArray(b.labels)) {
    const projectId = ticket.project_id;
    await exec('DELETE tl FROM ticket_label tl JOIN label l ON l.id = tl.label_id WHERE tl.ticket_id = ? AND l.project_id = ?', [ticket.id, projectId]);
    for (const name of b.labels as string[]) {
      let l = await one<any>('SELECT id FROM label WHERE project_id = ? AND name = ?', [projectId, name]);
      if (!l) {
        await exec('INSERT INTO label (project_id, name, color) VALUES (?,?,?)', [projectId, String(name).slice(0, 32), 'default']);
        l = await one<any>('SELECT id FROM label WHERE project_id = ? AND name = ?', [projectId, name]);
      }
      if (l) await exec('INSERT IGNORE INTO ticket_label (ticket_id, label_id) VALUES (?,?)', [ticket.id, l.id]);
    }
    await addEvent(ticket.id, actor.userId, 'labels_changed', { to: (b.labels as string[]).join(',') });
  }
  return buildDoc(ticket.id);
});

const ALLOWED: Record<string, string[]> = {
  open: ['in_progress', 'done'],
  in_progress: ['done', 'open'],
  done: ['open'],
  deleted: ['open'],
};

app.post(`${API}/tickets/:keyOrId/transition`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  const to = String((req.body as any)?.to ?? '');
  if (!ALLOWED[ticket.status]?.includes(to)) fail(409, 'ILLEGAL_TRANSITION', `不能从 ${ticket.status} 转到 ${to}`);
  const note = String((req.body as any)?.note ?? '').trim();
  await tx(async (conn) => {
    if (to === 'open' && ticket.status === 'done') {
      await conn.execute('UPDATE ticket SET status = ?, closed_at = NULL, reopen_count = reopen_count + 1 WHERE id = ?', [to, ticket.id]);
      await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, from_value, to_value, meta) VALUES (?,?,?,?,?,?)',
        [ticket.id, actor.userId, 'reopened', ticket.status, to, note ? JSON.stringify({ note }) : null]);
    } else {
      await conn.execute('UPDATE ticket SET status = ?, closed_at = ? WHERE id = ?', [to, to === 'done' ? new Date() : null, ticket.id]);
      await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, from_value, to_value, meta) VALUES (?,?,?,?,?,?)',
        [ticket.id, actor.userId, 'status_changed', ticket.status, to, note ? JSON.stringify({ note }) : null]);
    }
    if (note) {
      const [c] = await conn.execute('INSERT INTO comment (ticket_id, author_id, kind, body) VALUES (?,?,?,?)', [ticket.id, actor.userId, 'comment', note]);
      await conn.execute('UPDATE ticket SET comment_count = comment_count + 1 WHERE id = ?', [ticket.id]);
      await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, comment_id) VALUES (?,?,?,?)', [ticket.id, actor.userId, 'commented', (c as any).insertId]);
    }
    await conn.execute('UPDATE ticket SET last_event_at = NOW() WHERE id = ?', [ticket.id]);
  });
  return buildDoc(ticket.id);
});

app.post(`${API}/tickets/:keyOrId/assign`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  const assigneeId = (req.body as any)?.assigneeId ?? null;
  if (assigneeId === null) {
    await exec('UPDATE ticket SET assignee_id = NULL WHERE id = ?', [ticket.id]);
    await addEvent(ticket.id, actor.userId, 'unassigned', { from: String(ticket.assignee_id ?? '') });
  } else {
    const u = await one<any>('SELECT id, nickname FROM app_user WHERE id = ?', [Number(assigneeId)]);
    if (!u) fail(404, 'NOT_FOUND', '用户不存在');
    await exec('UPDATE ticket SET assignee_id = ? WHERE id = ?', [u.id, ticket.id]);
    await addEvent(ticket.id, actor.userId, 'assigned', { to: String(u.id), meta: { assignee: u.nickname } });
  }
  return buildDoc(ticket.id);
});

app.post(`${API}/tickets/:keyOrId/comments`, async (req, reply) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  let body = '';
  let kind = 'comment';
  const files: { filename: string; mimeType: string; buffer: Buffer }[] = [];
  const descriptions: string[] = [];

  if (req.isMultipart()) {
    for await (const part of (req as any).parts()) {
      if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (buf.length > MAX_FILE) fail(413, 'FILE_TOO_LARGE', `${part.filename} 超过 20MB`);
        files.push({ filename: part.filename, mimeType: (part.mimeType ?? part.mimetype ?? '') as string, buffer: buf });
      } else if (part.fieldname === 'body') body = String(part.value);
      else if (part.fieldname === 'kind') kind = String(part.value);
      else if (part.fieldname === 'descriptions') descriptions.push(String(part.value));
    }
  } else {
    body = String((req.body as any)?.body ?? '');
    kind = String((req.body as any)?.kind ?? 'comment');
  }
  if (!body.trim() && !files.length) fail(400, 'EMPTY', '评论不能为空');
  if (!['comment', 'supplement'].includes(kind)) kind = 'comment';

  const project = await one<any>('SELECT `key` FROM project WHERE id = ?', [ticket.project_id]);
  const commentId = await tx(async (conn) => {
    const [c] = await conn.execute('INSERT INTO comment (ticket_id, author_id, kind, body) VALUES (?,?,?,?)', [ticket.id, actor.userId, kind, body]);
    const cid = (c as any).insertId as number;
    await conn.execute('UPDATE ticket SET comment_count = comment_count + 1 WHERE id = ?', [ticket.id]);
    await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, comment_id) VALUES (?,?,?,?)',
      [ticket.id, actor.userId, kind === 'supplement' ? 'supplemented' : 'commented', cid]);
    return cid;
  });

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const saved = await saveUpload(f, project!.key);
    const [[mx]] = await pool.query('SELECT COALESCE(MAX(seq),0)+1 AS n FROM attachment WHERE ticket_id = ?', [ticket.id]) as any;
    const no = Number(mx.n);
    await exec(
      `INSERT INTO attachment (ticket_id, seq, comment_id, uploader_id, filename, mime, size, sha256, storage_key, description)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [ticket.id, no, commentId, actor.userId, f.filename.slice(0, 255), saved.mime, saved.size, saved.hash, saved.rel, descriptions[i] || null],
    );
    await exec('UPDATE ticket SET attachment_count = attachment_count + 1 WHERE id = ?', [ticket.id]);
    await addEvent(ticket.id, actor.userId, 'attachment_added', { meta: { filename: f.filename, no }, commentId });
  }
  await touch(ticket.id);
  return buildDoc(ticket.id);
});

app.post(`${API}/tickets/:keyOrId/attachments`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  let file: { filename: string; mimeType: string; buffer: Buffer } | null = null;
  let description: string | null = null;
  // 用 parts() 一次读完：description 在 file 之前还是之后都能拿到
  for await (const part of (req as any).parts()) {
    if (part.type === 'file') {
      const buf = await part.toBuffer();
      if (buf.length > MAX_FILE) fail(413, 'FILE_TOO_LARGE', '单个附件不能超过 20MB');
      if (!file) file = { filename: part.filename, mimeType: (part.mimeType ?? part.mimetype ?? '') as string, buffer: buf };
    } else if (part.fieldname === 'description') {
      description = String(part.value ?? '').trim() || null;
    }
  }
  if (!file) fail(400, 'NO_FILE', '没有文件');
  const project = await one<any>('SELECT `key` FROM project WHERE id = ?', [ticket.project_id]);
  const saved = await saveUpload(file, project!.key);
  const [[mx]] = await pool.query('SELECT COALESCE(MAX(seq),0)+1 AS n FROM attachment WHERE ticket_id = ?', [ticket.id]) as any;
  const no = Number(mx.n);
  await exec(
    `INSERT INTO attachment (ticket_id, seq, comment_id, uploader_id, filename, mime, size, sha256, storage_key, description)
     VALUES (?,?,NULL,?,?,?,?,?,?,?)`,
    [ticket.id, no, actor.userId, file.filename.slice(0, 255), saved.mime, saved.size, saved.hash, saved.rel, description],
  );
  await exec('UPDATE ticket SET attachment_count = attachment_count + 1 WHERE id = ?', [ticket.id]);
  await addEvent(ticket.id, actor.userId, 'attachment_added', { meta: { filename: file.filename, no } });
  return buildDoc(ticket.id);
});

async function attachmentRow(id: number) {
  const row = await one<any>('SELECT * FROM attachment WHERE id = ?', [id]);
  if (!row) fail(404, 'NOT_FOUND', '附件不存在');
  return row;
}

app.get(`${API}/attachments/:id`, async (req, reply) => {
  const id = Number((req.params as any).id);
  const row = await attachmentRow(id);
  const t = await one<any>('SELECT project_id FROM ticket WHERE id = ?', [row.ticket_id]);
  const z = req.query as any;
  // 签名 URL 自己就是凭据（<img> 带不了 Bearer）；没过期且签名对就直接放行
  if (!verifyAttachmentUrl(id, z?.exp, z?.sig)) {
    const actor = await readerOf(req);
    const agentScope = await agentReadScope(actor);
    if (agentScope && t!.project_id !== agentScope) {
      fail(403, 'READ_SCOPE', '已开启「读需登录」：AI 身份只能读本项目');
    }
    if (!(actor && (await isMember(t!.project_id, actor)))) {
      const p = await one<any>('SELECT visibility FROM project WHERE id = ?', [t!.project_id]);
      if (p?.visibility !== 'internal') fail(401, 'UNAUTHORIZED', '私有项目的附件需要登录');
    }
  }
  const abs = join(UPLOAD_DIR, row.storage_key);
  if (!existsSync(abs)) fail(404, 'NOT_FOUND', '文件已丢失');
  reply.header('Content-Type', row.mime);
  reply.header('Cache-Control', 'private, max-age=300');
  reply.header('Content-Disposition', `${row.mime.startsWith('image/') ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
  return reply.send(createReadStream(abs));
});

app.patch(`${API}/attachments/:id`, async (req) => {
  const actor = await requireActor(req);
  assertWriteScope(actor, (await one<any>('SELECT project_id FROM ticket WHERE id = (SELECT ticket_id FROM attachment WHERE id = ?)', [Number((req.params as any).id)]))!.project_id);
  const row = await attachmentRow(Number((req.params as any).id));
  if (row.uploader_id !== actor.userId && !(await isMember((await one<any>('SELECT project_id FROM ticket WHERE id=?', [row.ticket_id]))!.project_id, actor))) {
    fail(403, 'FORBIDDEN', '只能改自己上传的附件描述');
  }
  const desc = String((req.body as any)?.description ?? '').trim() || null;
  await exec('UPDATE attachment SET description = ? WHERE id = ?', [desc, row.id]);
  return buildDoc(row.ticket_id);
});

app.delete(`${API}/attachments/:id`, async (req) => {
  const actor = await requireActor(req);
  assertWriteScope(actor, (await one<any>('SELECT project_id FROM ticket WHERE id = (SELECT ticket_id FROM attachment WHERE id = ?)', [Number((req.params as any).id)]))!.project_id);
  const row = await attachmentRow(Number((req.params as any).id));
  if (row.uploader_id !== actor.userId && !(await isMember((await one<any>('SELECT project_id FROM ticket WHERE id=?', [row.ticket_id]))!.project_id, actor))) {
    fail(403, 'FORBIDDEN', '只能删自己的附件');
  }
  await exec('DELETE FROM attachment WHERE id = ?', [row.id]);
  await exec('UPDATE ticket SET attachment_count = GREATEST(attachment_count - 1, 0) WHERE id = ?', [row.ticket_id]);
  await addEvent(row.ticket_id, actor.userId, 'attachment_removed', { meta: { filename: row.filename, no: row.seq } });
  return buildDoc(row.ticket_id);
});

// 软删除：status='deleted'，数据与附件都保留
app.delete(`${API}/tickets/:keyOrId`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  if (!(await isMember(ticket.project_id, actor))) fail(403, 'FORBIDDEN', '只有项目成员能删除');
  if (ticket.status === 'deleted') return buildDoc(ticket.id);
  await exec("UPDATE ticket SET status='deleted', deleted_at=NOW(), updated_at=updated_at WHERE id = ?", [ticket.id]);
  await addEvent(ticket.id, actor.userId, 'deleted', { from: ticket.status, to: 'deleted' });
  return buildDoc(ticket.id);
});

app.post(`${API}/tickets/:keyOrId/restore`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  if (!(await isMember(ticket.project_id, actor))) fail(403, 'FORBIDDEN', '只有项目成员能恢复');
  if (ticket.status !== 'deleted') return buildDoc(ticket.id);
  await exec("UPDATE ticket SET status='open', deleted_at=NULL WHERE id = ?", [ticket.id]);
  await addEvent(ticket.id, actor.userId, 'restored', { from: 'deleted', to: 'open' });
  return buildDoc(ticket.id);
});

// ---------------------------------------------------------------- inbox
app.get(`${API}/inbox`, async (req) => {
  const actor = await requireActor(req);
  const agentScope = await agentReadScope(actor);
  const rows = await q(
    `${TICKET_SELECT}
      WHERE t.status <> 'deleted' AND (t.assignee_id = ? OR t.reporter_id = ?)
        AND (t.assignee_id = ? AND t.status <> 'done' OR t.reporter_id = ?)
        AND (? IS NULL OR t.project_id = ?)
      ORDER BY t.last_event_at DESC LIMIT 100`,
    [actor.userId, actor.userId, actor.userId, actor.userId, agentScope, agentScope],
  );
  const lm = await labelsOf(rows.map((r) => r.id));
  const all = rows.map((r) => baseTicket(r, lm.get(r.id) ?? []));
  return {
    assigned: all.filter((t: any) => t.assignee?.id === actor.userId && t.status !== 'done' && t.reporter.id !== actor.userId),
    reported: all.filter((t: any) => t.reporter.id === actor.userId),
    working: all.filter((t: any) => t.status !== 'done'),
  };
});

// ---------------------------------------------------------------- share
const randomToken = () => randomBytes(18).toString('base64url').slice(0, 24);

app.post(`${API}/tickets/:keyOrId/share`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  if (!(await isMember(ticket.project_id, actor))) fail(403, 'FORBIDDEN', '只有项目成员能分享');
  let token = ticket.share_token as string | null;
  if (!token) {
    token = randomToken();
    await exec('UPDATE ticket SET share_token = ?, updated_at = updated_at WHERE id = ?', [token, ticket.id]);
  }
  return {
    token,
    previewUrl: publicUrl(`${API}/s/${token}`),
    mdUrl: publicUrl(`${API}/s/${token}.md`),
    htmlUrl: publicUrl(`${API}/s/${token}.html`),
  };
});

app.delete(`${API}/tickets/:keyOrId/share`, async (req) => {
  const { actor, ticket } = await ticketForActor(req);
  if (!actor) fail(401, 'UNAUTHORIZED', '需要登录');
  assertWriteScope(actor, ticket.project_id);
  if (!(await isMember(ticket.project_id, actor))) fail(403, 'FORBIDDEN', '只有项目成员能撤销');
  await exec('UPDATE ticket SET share_token = NULL, updated_at = updated_at WHERE id = ?', [ticket.id]);
  return { ok: true };
});

async function byShareToken(token: string) {
  const t = await one<any>('SELECT * FROM ticket WHERE share_token = ?', [token]);
  if (!t) fail(404, 'NOT_FOUND', '分享链接无效或已撤销');
  return t;
}

const shareDoc = async (token: string) => {
  const t = await byShareToken(token);
  const doc = await buildDoc(t.id);
  return docForShare(doc, token);
};

// /s/:token(.md|.html)：同一路由按后缀给不同 Content-Type（Fastify 的 :token 会连后缀一起匹配）
app.get(`${API}/s/:token`, async (req, reply) => {
  const raw = String((req.params as any).token);
  const ext = raw.endsWith('.md') ? 'md' : raw.endsWith('.html') ? 'html' : 'html';
  const token = raw.replace(/\.(md|html)$/, '');
  const doc = await shareDoc(token);
  if (ext === 'md') {
    reply.header('Content-Type', 'text/markdown; charset=utf-8');
    reply.header('X-Robots-Tag', 'noindex');
    return reply.send(toMarkdown(doc, { pageUrl: publicUrl(`/t/${doc.key}`), origin: PUBLIC_BASE || 'Ticketerly' }));
  }
  reply.header('Content-Type', 'text/html; charset=utf-8');
  reply.header('X-Robots-Tag', 'noindex');
  return reply.send(toHtml(doc, { pageUrl: publicUrl(`/t/${doc.key}`), origin: PUBLIC_BASE || 'Ticketerly' }));
});

app.get(`${API}/s/:token/a/:no`, async (req, reply) => {
  const token = String((req.params as any).token).replace(/\.(md|html)$/, '');
  const t = await byShareToken(token);
  const row = await one<any>('SELECT * FROM attachment WHERE ticket_id = ? AND seq = ?', [t.id, Number((req.params as any).no)]);
  if (!row) fail(404, 'NOT_FOUND', '附件不存在');
  const abs = join(UPLOAD_DIR, row.storage_key);
  if (!existsSync(abs)) fail(404, 'NOT_FOUND', '文件已丢失');
  reply.header('Content-Type', row.mime);
  reply.header('Cache-Control', 'private, max-age=60');
  return reply.send(createReadStream(abs));
});

// ---------------------------------------------------------------- start
const PORT = Number(process.env.PORT ?? 3000);
app.listen({ host: '0.0.0.0', port: PORT }).then(() => {
  app.log.info(`ticketerly api on :${PORT}`);
}).catch((e) => {
  app.log.error(e);
  process.exit(1);
});

// ---------------------------------------------------------------- MCP（HTTP，跑在同一个后端）
// 任何支持 Streamable HTTP MCP 的客户端：POST /api/mcp，Authorization: Bearer tkp_...
// 身份 = 令牌；不用装任何东西，配置里填 URL + 头即可。
type ToolCtx = { actor: Actor };

const SEAT_RULES: Record<string, { status?: string; type?: string; assigneeMe?: boolean; notDone?: boolean }> = {
  developer: { assigneeMe: true, notDone: true },
  reviewer: { type: 'bug', status: 'done' },
  supervisor: { type: 'idea', status: 'open' },
  maintainer: { notDone: true },
};

const toolDefs = [
  { name: 'whoami', description: '当前身份：项目、席位、显示名、权限', inputSchema: { type: 'object', properties: {} } },
  { name: 'project_list', description: '可用项目列表（含计数）', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
  { name: 'project_get', description: '项目详情与成员', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
  { name: 'seat_brief', description: '本席位在当前项目的待办（按 seat 规则）', inputSchema: { type: 'object', properties: { project: { type: 'string' } } } },
  { name: 'ticket_list', description: '按条件列出 ticket（pageSize ≤ 100）；q 默认模糊匹配编号/标题/描述/评论，match=exact 改为精确', inputSchema: { type: 'object', properties: {
    project: { type: 'string' }, q: { type: 'string' }, match: { type: 'string', enum: ['fuzzy', 'exact'] }, type: { type: 'string' }, status: { type: 'string' },
    priority: { type: 'string' }, assignee: { type: 'string' }, label: { type: 'string' },
    page: { type: 'number' }, pageSize: { type: 'number' } } } },
  { name: 'ticket_search', description: '搜索编号/标题/描述/评论：match=fuzzy（默认，子串）| exact（编号或标题/描述/评论完全相等，适合查重）', inputSchema: { type: 'object', properties: { project: { type: 'string' }, q: { type: 'string' }, match: { type: 'string', enum: ['fuzzy', 'exact'] }, pageSize: { type: 'number' } }, required: ['q'] } },
  { name: 'ticket_get', description: '一条 ticket 的完整内容（含附件编号与描述、时间线）', inputSchema: { type: 'object', properties: { keyOrId: { type: 'string' }, project: { type: 'string' } }, required: ['keyOrId'] } },
  { name: 'ticket_create', description: '创建 ticket（幂等）；title 可空，列表会显示描述开头', inputSchema: { type: 'object', properties: {
    project: { type: 'string' }, type: { type: 'string', enum: ['bug', 'idea', 'task'] }, title: { type: 'string' },
    description: { type: 'string' }, priority: { type: 'string' }, assigneeId: { type: 'number' },
    labels: { type: 'array', items: { type: 'string' } }, clientRequestId: { type: 'string' } }, required: ['project', 'type'] } },
  { name: 'ticket_update', description: '改标题/描述/类型/优先级/标签', inputSchema: { type: 'object', properties: {
    keyOrId: { type: 'string' }, project: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' },
    type: { type: 'string' }, priority: { type: 'string' }, labels: { type: 'array', items: { type: 'string' } } }, required: ['keyOrId'] } },
  { name: 'ticket_comment', description: '评论或补充（kind=comment|supplement）', inputSchema: { type: 'object', properties: {
    keyOrId: { type: 'string' }, project: { type: 'string' }, body: { type: 'string' }, kind: { type: 'string', enum: ['comment', 'supplement'] } }, required: ['keyOrId', 'body'] } },
  { name: 'ticket_transition', description: '状态流转 open / in_progress / done（非法边报错）', inputSchema: { type: 'object', properties: {
    keyOrId: { type: 'string' }, project: { type: 'string' }, to: { type: 'string', enum: ['open', 'in_progress', 'done'] }, note: { type: 'string' } }, required: ['keyOrId', 'to'] } },
  { name: 'ticket_assign', description: '指派或取消指派', inputSchema: { type: 'object', properties: {
    keyOrId: { type: 'string' }, project: { type: 'string' }, assigneeId: { type: ['number', 'null'] } }, required: ['keyOrId'] } },
  { name: 'attachment_add', description: '上传附件（base64），可带描述', inputSchema: { type: 'object', properties: {
    keyOrId: { type: 'string' }, project: { type: 'string' }, filename: { type: 'string' },
    mime: { type: 'string' }, dataBase64: { type: 'string' }, description: { type: 'string' } }, required: ['keyOrId', 'filename', 'dataBase64'] } },
  { name: 'ticket_delete', description: '软删除 ticket（可恢复）', inputSchema: { type: 'object', properties: { keyOrId: { type: 'string' }, project: { type: 'string' } }, required: ['keyOrId'] } },
  { name: 'ticket_restore', description: '恢复被软删除的 ticket', inputSchema: { type: 'object', properties: { keyOrId: { type: 'string' }, project: { type: 'string' } }, required: ['keyOrId'] } },
  { name: 'ticket_batch', description: '批量操作（一次≤50 条；逐条返回结果）：transition / update / comment / assign / delete / restore。keys 或 select 二选一；select 写操作必须先 dryRun 预览再 confirm；delete/restore 超 10 条要 confirm', inputSchema: { type: 'object', properties: {
    keys: { type: 'array', items: { type: 'string' }, description: '显式 ticket 编号，如 ["DEMO-12"]' },
    select: { type: 'object', description: '按条件选（最多 50 条）：q/type/status/priority/assignee/label/hasAttachment/createdFrom/createdTo',
      properties: { q: { type: 'string' }, type: { type: 'string' }, status: { type: 'string' }, priority: { type: 'string' },
        assignee: { type: 'string' }, label: { type: 'string' }, hasAttachment: { type: 'boolean' },
        createdFrom: { type: 'string' }, createdTo: { type: 'string' } } },
    action: { type: 'string', enum: ['transition', 'update', 'comment', 'assign', 'delete', 'restore'] },
    dryRun: { type: 'boolean', description: '只返回匹配结果，不写入' },
    confirm: { type: 'boolean', description: '确认执行（select 写操作与 delete/restore >10 条必需）' },
    to: { type: 'string', enum: ['open', 'in_progress', 'done'] },
    note: { type: 'string' }, body: { type: 'string' }, kind: { type: 'string', enum: ['comment', 'supplement'] },
    title: { type: 'string' }, description: { type: 'string' }, priority: { type: 'string' }, type: { type: 'string' },
    assigneeId: { type: ['number', 'null'] },
    labels: { type: 'array', items: { type: 'string' } }, addLabels: { type: 'array', items: { type: 'string' } },
    removeLabels: { type: 'array', items: { type: 'string' } }, project: { type: 'string' } }, required: ['action'] } },
  { name: 'server_info', description: '服务端与 Skill 版本（用于判断自己的 Skill 是否过期）', inputSchema: { type: 'object', properties: {} } },
  { name: 'ticket_export', description: '导出整篇文档：format=md|html，mode=inline|link', inputSchema: { type: 'object', properties: {
    keyOrId: { type: 'string' }, project: { type: 'string' }, format: { type: 'string', enum: ['md', 'html'] }, mode: { type: 'string', enum: ['inline', 'link'] } }, required: ['keyOrId'] } },
];

async function mcpTicket(actor: Actor, args: any) {
  const raw = String(args.keyOrId ?? '');
  const projKey = args.project ?? (actor.projectId ? (await one<any>('SELECT `key` FROM project WHERE id = ?', [actor.projectId]))?.key : null);
  if (!projKey) fail(400, 'NEED_PROJECT', '需要 project（或用带项目身份的令牌）');
  const p = await projectByKey(String(projKey), actor);
  return { project: p, ticket: await resolveTicket(p.id, raw) };
}

async function mcpCall(actor: Actor, name: string, args: any) {
  const projectKeyOf = async (explicit?: string) => {
    const k = explicit ?? (actor.projectId ? (await one<any>('SELECT `key` FROM project WHERE id = ?', [actor.projectId]))?.key : null);
    if (!k) fail(400, 'NEED_PROJECT', '需要 project（或用带项目身份的令牌）');
    return projectByKey(String(k), actor);
  };

  switch (name) {
    case 'whoami': {
      const p = actor.projectId ? await one<any>('SELECT `key`, name FROM project WHERE id = ?', [actor.projectId]) : null;
      const seat = actor.seatKey;
      const rules = seat ? SEAT_RULES[seat] : null;
      const lock = await readRequiresAuth();
      return {
        project: p ? { key: p.key, name: p.name } : null,
        seat, displayName: actor.nickname, kind: actor.kind,
        can: { read: true, comment: true, transition: rules ? rules.notDone !== false : true, create: true, delete: true },
        readRequiresAuth: lock,
        readScope: actor.projectId && lock ? (p ? p.key : null) : 'all',
        limits: { batchMax: 50, batchSelectNeedsConfirm: true, batchDeleteConfirmOver: 10 },
        serverVersion: SERVER_VERSION, skillVersion: SKILL_VERSION, skillUrl: publicUrl('/skill/ticket/SKILL.md'),
      };
    }
    case 'project_list': {
      const scope = await agentReadScope(actor);
      const rows = await q(
        `SELECT p.*, (SELECT COUNT(*) FROM ticket t WHERE t.project_id=p.id AND t.status<>'done') AS open_n, (SELECT COUNT(*) FROM ticket t WHERE t.project_id=p.id) AS total_n
           FROM project p WHERE p.archived_at IS NULL AND p.visibility='internal' AND (? IS NULL OR p.id = ?)
          ORDER BY open_n DESC, p.id`,
        [scope, scope],
      );
      return rows.map((r) => ({ key: r.key, name: r.name, open: Number(r.open_n), total: Number(r.total_n) }));
    }
    case 'project_get': {
      const p = await projectByKey(String(args.key), actor);
      const members = await q(`SELECT u.nickname, u.username, u.kind, m.role FROM project_member m JOIN app_user u ON u.id=m.user_id WHERE m.project_id=?`, [p.id]);
      return { key: p.key, name: p.name, description: p.description, members };
    }
    case 'seat_brief': {
      const p = await projectKeyOf(args.project);
      const seat = actor.seatKey ?? 'developer';
      const rule = SEAT_RULES[seat] ?? { notDone: true };
      const where: string[] = ['t.project_id = ?'];
      const params: unknown[] = [p.id];
      if (seat === 'developer') {
        // 开发席：分给我的 + 还没人认领的 + 我自己提的（否则 AI 建的 ticket 永远看不见）
        where.push('(t.assignee_id = ? OR t.assignee_id IS NULL OR t.reporter_id = ?)');
        params.push(actor.userId, actor.userId);
        where.push("t.status NOT IN ('done','deleted')");
      } else {
        if (rule.assigneeMe) { where.push('t.assignee_id = ?'); params.push(actor.userId); }
        if (rule.status) { where.push('t.status = ?'); params.push(rule.status); }
        if (rule.type) { where.push('t.type = ?'); params.push(rule.type); }
        if (rule.notDone) where.push("t.status NOT IN ('done','deleted')");
      }
      const rows = await q(`${TICKET_SELECT} WHERE ${where.join(' AND ')} ORDER BY FIELD(t.priority,'p0','p1','p2','p3'), t.last_event_at DESC LIMIT 50`, params);
      return {
        project: p.key, seat,
        count: rows.length,
        tickets: rows.map((r) => ({ key: `${r.project_key}-${r.seq}`, title: r.title, type: r.type, status: r.status, priority: r.priority, assignee: U(r, 'asg_')?.nickname ?? null, lastEventAt: r.last_event_at })),
        hint: rows.length ? '先看 in_progress，再看 open；开始做前 ticket_get 一次' : '这个项目当前没有等你的 ticket',
      };
    }
    case 'ticket_list':
    case 'ticket_search': {
      const p = await projectKeyOf(args.project);
      const z: any = { ...args, project: undefined };
      const matchMode = String(args.match ?? args.mode ?? 'fuzzy').toLowerCase() === 'exact' ? 'exact' : 'fuzzy';
      const where = ['t.project_id = ?'];
      const params: unknown[] = [p.id];
      if (!z.status) where.push("t.status <> 'deleted'");
      for (const f of ['status', 'type', 'priority']) {
        if (z[f]) { where.push(`t.${f} IN (${String(z[f]).split(',').map(() => '?').join(',')})`); params.push(...String(z[f]).split(',')); }
      }
      if (z.assignee === 'me') { where.push('t.assignee_id = ?'); params.push(actor.userId); }
      else if (z.assignee === 'unassigned') where.push('t.assignee_id IS NULL');
      else if (z.assignee && /^\d+$/.test(String(z.assignee))) { where.push('t.assignee_id = ?'); params.push(Number(z.assignee)); }
      if (z.label) { where.push('EXISTS (SELECT 1 FROM ticket_label tl JOIN label l ON l.id=tl.label_id WHERE tl.ticket_id=t.id AND l.name=?)'); params.push(String(z.label)); }
      if (z.q) {
        const m = searchKeywordWhere(String(z.q), matchMode);
        where.push(m.sql);
        params.push(...m.params);
      }
      const pageSize = Math.min(100, Math.max(1, Number(z.pageSize ?? 20)));
      const page = Math.max(1, Number(z.page ?? 1));
      const rows = await q(`${TICKET_SELECT} WHERE ${where.join(' AND ')} ORDER BY t.last_event_at DESC LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]);
      const [{ total }] = await q<any>(`SELECT COUNT(*) AS total FROM ticket t WHERE ${where.join(' AND ')}`, params);
      return {
        total: Number(total), match: z.q ? matchMode : null,
        items: rows.map((r) => ({ key: `${r.project_key}-${r.seq}`, title: r.title, excerpt: excerptOf(r.description), type: r.type, status: r.status, priority: r.priority, assignee: U(r, 'asg_')?.nickname ?? null, attachments: r.attachment_count, lastEventAt: r.last_event_at })),
      };
    }
    case 'ticket_get': {
      const { ticket } = await mcpTicket(actor, args);
      const doc = await buildDoc(ticket.id);
      return doc;
    }
    case 'ticket_create': {
      const p = await projectKeyOf(args.project);
      assertWriteScope(actor, p.id);
      const clientRequestId = args.clientRequestId ? String(args.clientRequestId).slice(0, 64) : `mcp-${Date.now()}`;
      const key = sha256(`${actor.userId}:${clientRequestId}`);
      const hit = await one<any>('SELECT response FROM idempotency_key WHERE `key` = ?', [key]);
      if (hit) return typeof hit.response === 'string' ? JSON.parse(hit.response) : hit.response;
      const id = await tx(async (conn) => {
        await conn.execute('UPDATE project SET seq_counter = LAST_INSERT_ID(seq_counter + 1) WHERE id = ?', [p.id]);
        const [[s]] = await conn.query('SELECT LAST_INSERT_ID() AS seq') as any;
        const [ins] = await conn.execute(
          `INSERT INTO ticket (project_id, seq, type, title, description, status, priority, reporter_id, assignee_id)
           VALUES (?,?,?,?,?, 'open', ?, ?, ?)`,
          [p.id, Number(s.seq), String(args.type), String(args.title ?? '').slice(0, 200), args.description ?? '', args.priority ?? 'p2', actor.userId, args.assigneeId ? Number(args.assigneeId) : null],
        );
        const tid = (ins as any).insertId as number;
        await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type) VALUES (?,?,?)', [tid, actor.userId, 'created']);
        if (args.assigneeId) {
          const u = await one<any>('SELECT nickname FROM app_user WHERE id = ?', [Number(args.assigneeId)]);
          await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, to_value, meta) VALUES (?,?,?,?,?)',
            [tid, actor.userId, 'assigned', String(args.assigneeId), JSON.stringify({ assignee: u?.nickname ?? '' })]);
        }
        for (const name of (args.labels ?? []) as string[]) {
          const [lr] = await conn.query('SELECT id FROM label WHERE project_id = ? AND name = ?', [p.id, name]);
          let lid = (lr as any[])[0]?.id as number | undefined;
          if (!lid) {
            const [ins] = await conn.execute('INSERT INTO label (project_id, name, color) VALUES (?,?,?)', [p.id, String(name).slice(0, 32), 'default']);
            lid = (ins as any).insertId;
          }
          await conn.execute('INSERT IGNORE INTO ticket_label (ticket_id, label_id) VALUES (?,?)', [tid, lid]);
        }
        return tid;
      });
      const doc = await buildDoc(id);
      await exec('INSERT INTO idempotency_key (`key`, actor_id, endpoint, response) VALUES (?,?,?,?)', [key, actor.userId, 'mcp_ticket_create', JSON.stringify(doc)]);
      return doc;
    }
    case 'ticket_update': {
      const { ticket } = await mcpTicket(actor, args);
      assertWriteScope(actor, ticket.project_id);
      if (args.title !== undefined && String(args.title).trim().slice(0, 200) !== (ticket.title ?? '')) { const t2 = String(args.title).trim().slice(0, 200); await exec('UPDATE ticket SET title=? WHERE id=?', [t2, ticket.id]); await addEvent(ticket.id, actor.userId, 'title_changed', { from: ticket.title, to: t2 }); }
      if (args.description !== undefined && args.description !== ticket.description) { await exec('UPDATE ticket SET description=? WHERE id=?', [String(args.description), ticket.id]); await addEvent(ticket.id, actor.userId, 'description_changed'); }
      if (args.type && args.type !== ticket.type) { await exec('UPDATE ticket SET type=? WHERE id=?', [args.type, ticket.id]); await addEvent(ticket.id, actor.userId, 'type_changed', { from: ticket.type, to: args.type }); }
      if (args.priority && args.priority !== ticket.priority) { await exec('UPDATE ticket SET priority=? WHERE id=?', [args.priority, ticket.id]); await addEvent(ticket.id, actor.userId, 'priority_changed', { from: ticket.priority, to: args.priority }); }
      if (Array.isArray(args.labels)) {
        await exec('DELETE tl FROM ticket_label tl JOIN label l ON l.id = tl.label_id WHERE tl.ticket_id = ? AND l.project_id = ?', [ticket.id, ticket.project_id]);
        for (const name of args.labels as string[]) {
          let l = await one<any>('SELECT id FROM label WHERE project_id = ? AND name = ?', [ticket.project_id, name]);
          if (!l) { await exec('INSERT INTO label (project_id, name, color) VALUES (?,?,?)', [ticket.project_id, String(name).slice(0, 32), 'default']); l = await one<any>('SELECT id FROM label WHERE project_id = ? AND name = ?', [ticket.project_id, name]); }
          if (l) await exec('INSERT IGNORE INTO ticket_label (ticket_id, label_id) VALUES (?,?)', [ticket.id, l.id]);
        }
        await addEvent(ticket.id, actor.userId, 'labels_changed', { to: (args.labels as string[]).join(',') });
      }
      return buildDoc(ticket.id);
    }
    case 'ticket_comment': {
      const { ticket } = await mcpTicket(actor, args);
      assertWriteScope(actor, ticket.project_id);
      const kind = args.kind === 'supplement' ? 'supplement' : 'comment';
      const cid = await tx(async (conn) => {
        const [c] = await conn.execute('INSERT INTO comment (ticket_id, author_id, kind, body) VALUES (?,?,?,?)', [ticket.id, actor.userId, kind, String(args.body ?? '')]);
        const id = (c as any).insertId as number;
        await conn.execute('UPDATE ticket SET comment_count = comment_count + 1 WHERE id = ?', [ticket.id]);
        await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, comment_id) VALUES (?,?,?,?)', [ticket.id, actor.userId, kind === 'supplement' ? 'supplemented' : 'commented', id]);
        return id;
      });
      await touch(ticket.id);
      return { ok: true, commentId: cid };
    }
    case 'ticket_transition': {
      const { ticket } = await mcpTicket(actor, args);
      assertWriteScope(actor, ticket.project_id);
      const to = String(args.to);
      if (!ALLOWED[ticket.status]?.includes(to)) fail(409, 'ILLEGAL_TRANSITION', `不能从 ${ticket.status} 转到 ${to}`);
      await tx(async (conn) => {
        if (to === 'open' && ticket.status === 'done') {
          await conn.execute('UPDATE ticket SET status=?, closed_at=NULL, reopen_count=reopen_count+1 WHERE id=?', [to, ticket.id]);
          await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, from_value, to_value, meta) VALUES (?,?,?,?,?,?)', [ticket.id, actor.userId, 'reopened', ticket.status, to, args.note ? JSON.stringify({ note: args.note }) : null]);
        } else {
          await conn.execute('UPDATE ticket SET status=?, closed_at=? WHERE id=?', [to, to === 'done' ? new Date() : null, ticket.id]);
          await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, from_value, to_value, meta) VALUES (?,?,?,?,?,?)', [ticket.id, actor.userId, 'status_changed', ticket.status, to, args.note ? JSON.stringify({ note: args.note }) : null]);
        }
        if (args.note) {
          const [c] = await conn.execute('INSERT INTO comment (ticket_id, author_id, kind, body) VALUES (?,?,?,?)', [ticket.id, actor.userId, 'comment', String(args.note)]);
          await conn.execute('UPDATE ticket SET comment_count = comment_count + 1 WHERE id = ?', [ticket.id]);
          await conn.execute('INSERT INTO ticket_event (ticket_id, actor_id, type, comment_id) VALUES (?,?,?,?)', [ticket.id, actor.userId, 'commented', (c as any).insertId]);
        }
        await conn.execute('UPDATE ticket SET last_event_at = NOW() WHERE id = ?', [ticket.id]);
      });
      return { ok: true, status: to };
    }
    case 'ticket_assign': {
      const { ticket } = await mcpTicket(actor, args);
      assertWriteScope(actor, ticket.project_id);
      const v = args.assigneeId ?? null;
      if (v === null) { await exec('UPDATE ticket SET assignee_id=NULL WHERE id=?', [ticket.id]); await addEvent(ticket.id, actor.userId, 'unassigned'); }
      else {
        const u = await one<any>('SELECT id, nickname FROM app_user WHERE id=?', [Number(v)]);
        if (!u) fail(404, 'NOT_FOUND', '用户不存在');
        await exec('UPDATE ticket SET assignee_id=? WHERE id=?', [u.id, ticket.id]);
        await addEvent(ticket.id, actor.userId, 'assigned', { to: String(u.id), meta: { assignee: u.nickname } });
      }
      return { ok: true };
    }
    case 'attachment_add': {
      const { ticket } = await mcpTicket(actor, args);
      assertWriteScope(actor, ticket.project_id);
      const buf = Buffer.from(String(args.dataBase64).replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (!buf.length) fail(400, 'INVALID', 'dataBase64 为空');
      if (buf.length > MAX_FILE) fail(413, 'FILE_TOO_LARGE', '超过 20MB');
      const p = await one<any>('SELECT `key` FROM project WHERE id=?', [ticket.project_id]);
      const saved = await saveUpload({ filename: String(args.filename), mimeType: args.mime ?? 'application/octet-stream', buffer: buf }, p!.key);
      const [[mx]] = await pool.query('SELECT COALESCE(MAX(seq),0)+1 AS n FROM attachment WHERE ticket_id=?', [ticket.id]) as any;
      const no = Number(mx.n);
      await exec(`INSERT INTO attachment (ticket_id, seq, comment_id, uploader_id, filename, mime, size, sha256, storage_key, description)
        VALUES (?,?,NULL,?,?,?,?,?,?,?)`,
        [ticket.id, no, actor.userId, String(args.filename).slice(0, 255), saved.mime, saved.size, saved.hash, saved.rel, args.description ?? null]);
      await exec('UPDATE ticket SET attachment_count = attachment_count + 1 WHERE id=?', [ticket.id]);
      await addEvent(ticket.id, actor.userId, 'attachment_added', { meta: { filename: args.filename, no } });
      const att = await one<any>('SELECT id FROM attachment WHERE ticket_id = ? AND seq = ?', [ticket.id, no]);
      return { ok: true, id: att?.id, no, url: publicUrl(attachmentUrl(att!.id)), requiresAuth: false, expiresInSeconds: ATT_SIG_TTL, mime: saved.mime, bytes: saved.size };
    }
    case 'ticket_batch': {
      const keysIn = (Array.isArray(args.keys) ? args.keys : []).map((k: any) => String(k).trim()).filter(Boolean);
      const keys = [...new Set(keysIn)] as string[];
      const hasSelect = !!args.select && typeof args.select === 'object';
      const action = String(args.action);
      const ACTIONS = ['transition', 'update', 'comment', 'assign', 'delete', 'restore'];
      if (!ACTIONS.includes(action)) fail(400, 'INVALID_ACTION', `action 只能是 ${ACTIONS.join(' / ')}`);
      if (keys.length && hasSelect) fail(400, 'INVALID', 'keys 与 select 只能给一个');
      if (!keys.length && !hasSelect) fail(400, 'INVALID', '需要 keys（≤50）或 select 筛选条件');
      if (keys.length > 50) fail(400, 'TOO_MANY', '一次最多 50 条；更多请用 select 分页处理');

      const p = await projectKeyOf(args.project);
      let targets: string[] = keys;
      let preview: any[] | null = null;

      if (hasSelect) {
        const sel = args.select as any;
        const where = ['t.project_id = ?'];
        const params: unknown[] = [p.id];
        if (!sel.status) where.push("t.status <> 'deleted'");
        for (const f of ['status', 'type', 'priority'] as const) {
          if (sel[f]) { where.push(`t.${f} IN (${String(sel[f]).split(',').map(() => '?').join(',')})`); params.push(...String(sel[f]).split(',')); }
        }
        if (sel.assignee === 'me') { where.push('t.assignee_id = ?'); params.push(actor.userId); }
        else if (sel.assignee === 'unassigned') where.push('t.assignee_id IS NULL');
        else if (sel.assignee && /^\d+$/.test(String(sel.assignee))) { where.push('t.assignee_id = ?'); params.push(Number(sel.assignee)); }
        if (sel.label) { where.push('EXISTS (SELECT 1 FROM ticket_label tl JOIN label l ON l.id=tl.label_id WHERE tl.ticket_id=t.id AND l.name=?)'); params.push(String(sel.label)); }
        if (sel.q) { where.push('(t.title LIKE ? OR t.description LIKE ?)'); params.push(`%${sel.q}%`, `%${sel.q}%`); }
        if (sel.hasAttachment === true) where.push('t.attachment_count > 0');
        if (sel.createdFrom) { where.push('t.created_at >= ?'); params.push(String(sel.createdFrom)); }
        if (sel.createdTo) { where.push('t.created_at <= ?'); params.push(String(sel.createdTo)); }
        const rows = await q<any>(`${TICKET_SELECT} WHERE ${where.join(' AND ')} ORDER BY t.last_event_at DESC LIMIT 50`, params);
        targets = rows.map((r) => `${r.project_key}-${r.seq}`);
        preview = rows.map((r) => ({ key: `${r.project_key}-${r.seq}`, title: r.title, type: r.type, status: r.status, priority: r.priority }));
      }

      if (!targets.length) return { action, total: 0, ok: 0, failed: 0, matched: [], results: [] };

      if (hasSelect && !args.confirm) {
        if (args.dryRun) return { action, dryRun: true, total: targets.length, matched: preview, hint: '确认无误后带 confirm:true 再调用一次' };
        fail(400, 'CONFIRM_REQUIRED', '按条件批量写要先 dryRun:true 预览，再带 confirm:true 执行');
      }
      if ((action === 'delete' || action === 'restore') && targets.length > 10 && !args.confirm) {
        fail(400, 'CONFIRM_REQUIRED', `${action} ${targets.length} 条超过 10 条，请带 confirm:true`);
      }
      if (action === 'update') {
        const fields = ['title', 'description', 'type', 'priority', 'labels', 'addLabels', 'removeLabels'];
        if (!fields.some((f) => args[f] !== undefined)) fail(400, 'INVALID', 'update 需要至少一个字段（title/description/type/priority/labels/addLabels/removeLabels）');
        if (args.labels && (args.addLabels || args.removeLabels)) fail(400, 'INVALID', 'labels 与 addLabels/removeLabels 不能同时给');
      }
      if (action === 'transition' && !args.to) fail(400, 'INVALID', 'transition 需要 to');
      if (action === 'comment' && !args.body) fail(400, 'INVALID', 'comment 需要 body');
      if (action === 'assign' && !('assigneeId' in (args as any))) fail(400, 'INVALID', 'assign 需要 assigneeId（取消指派传 null）');

      const batchId = `bat_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
      const results: { key: string; ok: boolean; error?: string }[] = [];
      for (const key of targets) {
        try {
          const base = { keyOrId: key, project: p.key };
          switch (action) {
            case 'transition':
              await mcpCall(actor, 'ticket_transition', { ...base, to: args.to, note: args.note });
              break;
            case 'update': {
              const patch: any = { ...base };
              for (const f of ['title', 'description', 'type', 'priority'] as const) if (args[f] !== undefined) patch[f] = args[f];
              if (args.labels) patch.labels = args.labels;
              if (args.addLabels || args.removeLabels) {
                const cur = await mcpCall(actor, 'ticket_get', base);
                let names: string[] = (cur.labels ?? []).map((l: any) => l.name);
                if (args.removeLabels) names = names.filter((n) => !args.removeLabels.includes(n));
                for (const n of (args.addLabels ?? [])) if (!names.includes(n)) names.push(n);
                patch.labels = names;
              }
              await mcpCall(actor, 'ticket_update', patch);
              break;
            }
            case 'comment':
              await mcpCall(actor, 'ticket_comment', { ...base, body: args.body, kind: args.kind });
              break;
            case 'assign':
              await mcpCall(actor, 'ticket_assign', { ...base, assigneeId: args.assigneeId ?? null });
              break;
            case 'delete':
              await mcpCall(actor, 'ticket_delete', base);
              break;
            case 'restore':
              await mcpCall(actor, 'ticket_restore', base);
              break;
          }
          results.push({ key, ok: true });
        } catch (e) {
          const err = e as HttpError;
          results.push({ key, ok: false, error: err.code ? `${err.code}: ${err.message}` : String((e as Error)?.message ?? e) });
        }
      }
      const ok = results.filter((r) => r.ok).length;
      // 批次本身进审计；每条 ticket 的变化已经在 ticket_event 里
      await exec('INSERT INTO audit_log (actor_id, action, target, detail) VALUES (?,?,?,?)',
        [actor.userId, 'ticket_batch', p.key, JSON.stringify({ batchId, action, select: hasSelect ? args.select : null, requested: targets.length, ok, failed: targets.length - ok, results })]).catch(() => null);
      return { batchId, action, requested: targets.length, total: targets.length, ok, failed: targets.length - ok, results };
    }
    case 'server_info':
      return {
        name: 'ticketerly', version: SERVER_VERSION, skillVersion: SKILL_VERSION,
        skillUrl: publicUrl('/skill/ticket/SKILL.md'), setupUrl: publicUrl('/ai-setup.md'),
        hint: '如果你本地 Skill 的「版本」低于 skillVersion，让用户重新下载 skillUrl 覆盖旧文件。',
      };
    case 'ticket_delete': {
      const { project, ticket } = await mcpTicket(actor, args);
      assertWriteScope(actor, ticket.project_id);
      if (ticket.status !== 'deleted') {
        await exec("UPDATE ticket SET status='deleted', deleted_at=NOW(), updated_at=updated_at WHERE id = ?", [ticket.id]);
        await addEvent(ticket.id, actor.userId, 'deleted', { from: ticket.status, to: 'deleted' });
      }
      return { ok: true, key: `${project.key}-${ticket.seq}`, status: 'deleted' };
    }
    case 'ticket_restore': {
      const { ticket } = await mcpTicket(actor, args);
      assertWriteScope(actor, ticket.project_id);
      if (ticket.status === 'deleted') {
        await exec("UPDATE ticket SET status='open', deleted_at=NULL WHERE id = ?", [ticket.id]);
        await addEvent(ticket.id, actor.userId, 'restored', { from: 'deleted', to: 'open' });
      }
      return { ok: true, status: 'open' };
    }
    case 'ticket_export': {
      const { ticket } = await mcpTicket(actor, args);
      const doc = await buildDoc(ticket.id);
      const token = ticket.share_token as string | null;
      if (args.mode === 'link') {
        let t = token;
        if (!t) { t = randomToken(); await exec('UPDATE ticket SET share_token=? WHERE id=?', [t, ticket.id]); }
        return { mdUrl: publicUrl(`${API}/s/${t}.md`), htmlUrl: publicUrl(`${API}/s/${t}.html`) };
      }
      const shared = token ? docForShare(doc, token) : doc;
      return args.format === 'html' ? toHtml(shared) : toMarkdown(shared);
    }
    default:
      fail(404, 'UNKNOWN_TOOL', `未知工具 ${name}`);
  }
}

app.post(`${API}/mcp`, async (req, reply) => {
  const actor = await requireActor(req);
  const payload = req.body as any;
  const handleOne = async (m: any) => {
    if (!m || typeof m.method !== 'string') return { jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    const id = m.id;
    const isNotification = id === undefined || id === null;
    try {
      switch (m.method) {
        case 'initialize':
          return { jsonrpc: '2.0', id, result: {
            protocolVersion: m.params?.protocolVersion ?? '2024-11-05',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'ticketerly', version: '0.1.0' },
          } };
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };
        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools: toolDefs } };
        case 'tools/call': {
          const name = String(m.params?.name ?? '');
          const args = m.params?.arguments ?? {};
          try {
            const out = await mcpCall(actor, name, args);
            return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] } };
          } catch (e) {
            const err = e as HttpError;
            return { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: `${err.code ?? 'ERROR'}: ${err.message}` }] } };
          }
        }
        default:
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${m.method}` } };
      }
    } catch (e) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: (e as Error).message } };
    }
  };

  const out = Array.isArray(payload) ? (await Promise.all(payload.map(handleOne))).filter(Boolean) : await handleOne(payload);
  if (out === null) { reply.status(202); return reply.send(''); }
  reply.header('Content-Type', 'application/json');
  return reply.send(out);
});

app.get(`${API}/mcp`, async (_req, reply) => {
  reply.status(405).header('Allow', 'POST');
  return { code: 'METHOD_NOT_ALLOWED', message: '请用 POST /api/mcp（Streamable HTTP MCP）' };
});
