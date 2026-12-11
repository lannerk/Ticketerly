// 假 API：内存数据 + localStorage 持久化。接口签名与真实 API 完全一致，
// 切到真 API 只需把 VITE_API_MODE 改成 real（见 src/api/http.ts）。
import type {
  AgentIdentity, Api, Attachment, Comment, CreateTicketInput, Inbox, Label, Member, Page,
  Project, RegisterInput, SystemSettings, Ticket, TicketDetail, TicketEvent, TicketQuery, User,
} from '../types';

const STORAGE_KEY = 'tc_mock_db_v5';
const TOKEN_KEY = 'tc_mock_token';
const LATENCY = 220;

const wait = (ms = LATENCY) => new Promise((r) => setTimeout(r, ms));
const iso = (d: Date | number) => new Date(d).toISOString();
const hoursAgo = (h: number) => iso(Date.now() - h * 3600_000);
const daysAgo = (d: number) => iso(Date.now() - d * 24 * 3600_000);

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Db {
  users: (User & { password: string })[];
  projects: (Project & { seq: number })[];
  members: { projectId: number; userId: number; role: Member['role']; createdAt: string }[];
  agents: (AgentIdentity & { projectId: number; token: string })[];
  tickets: (Ticket & { projectId: number; description: string; watcherIds: number[]; shareToken: string })[];
  comments: Comment[];
  events: TicketEvent[];
  attachments: Attachment[];
  labels: Label[];
  labelLinks: { ticketId: number; labelId: number }[];
  seq: number;
}

let db: Db;

const userOf = (id: number): User => {
  const u = db.users.find((x) => x.id === id);
  if (!u) throw new ApiError(404, '用户不存在');
  const { password, ...rest } = u;
  return { ...rest };
};

const excerptOf = (text: string, max = 80): string => {
  const s = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max)}...` : s;
};

const stripTicket = (t: Db['tickets'][number]): Ticket => {
  const { projectId, description, watcherIds, ...rest } = t;
  return { ...rest, excerpt: excerptOf(description) };
};

const projectByKey = (key: string) => {
  const p = db.projects.find((x) => x.key === key.toUpperCase());
  if (!p) throw new ApiError(404, `项目 ${key} 不存在`);
  return p;
};

const labelsOf = (ticketId: number): Label[] =>
  db.labelLinks
    .filter((l) => l.ticketId === ticketId)
    .map((l) => db.labels.find((x) => x.id === l.labelId)!)
    .filter(Boolean);

function buildCounts(projectId: number) {
  const list = db.tickets.filter((t) => t.projectId === projectId);
  return {
    open: list.filter((t) => t.status === 'open').length,
    in_progress: list.filter((t) => t.status === 'in_progress').length,
    done: list.filter((t) => t.status === 'done').length,
    total: list.filter((t) => t.status !== 'deleted').length,
  };
}

const toProject = (p: Db['projects'][number]): Project => {
  const { seq, ...rest } = p;
  return { ...rest, counts: buildCounts(p.id), memberCount: db.members.filter((m) => m.projectId === p.id).length };
};

const attachmentsOf = (ticketId: number): Attachment[] =>
  db.attachments
    .filter((a) => a.ticketId === ticketId)
    .slice()
    .sort((a, b) => a.no - b.no);

const nextAttNo = (ticketId: number): number => {
  const used = db.attachments.filter((a) => a.ticketId === ticketId).map((a) => a.no);
  return used.length ? Math.max(...used) + 1 : 1;
};

const detailOf = (t: Db['tickets'][number]): TicketDetail => {
  const project = db.projects.find((p) => p.id === t.projectId)!;
  const attachments = attachmentsOf(t.id);
  return {
    ...stripTicket(t),
    description: t.description,
    shareToken: t.shareToken,
    // 评论上挂自己的附件；顶层再给一份全量（AI 两种索引都能对上）
    comments: db.comments
      .filter((c) => c.ticketId === t.id)
      .sort((a, b) => a.id - b.id)
      .map((c) => ({ ...c, attachments: attachments.filter((a) => a.commentId === c.id) })),
    events: db.events.filter((e) => e.ticketId === t.id).sort((a, b) => a.id - b.id),
    attachments,
    watchers: t.watcherIds.map(userOf),
    project: toProject(project),
  };
};

const currentUser = (): User => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) throw new ApiError(401, '未登录');
  const id = Number(token.split(':')[1]);
  const u = db.users.find((x) => x.id === id);
  if (!u) throw new ApiError(401, '登录已失效');
  return userOf(u.id);
};

// 读策略（原型里也要能演示「读需登录」）
const SETTINGS_KEY = 'tc_mock_settings';
let mockSettings: SystemSettings = (() => {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return JSON.parse(raw) as SystemSettings;
  } catch { /* ignore */ }
  return { readRequiresAuth: false };
})();
const currentUserOrNull = (): User | null => {
  try { return currentUser(); } catch { return null; }
};
const requireRead = () => {
  if (mockSettings.readRequiresAuth && !currentUserOrNull()) throw new ApiError(401, '本系统已开启「读需登录」');
};

function pushEvent(ticket: Db['tickets'][number], e: Omit<TicketEvent, 'id' | 'ticketId'>) {
  const ev: TicketEvent = { ...e, id: ++db.seq, ticketId: ticket.id };
  db.events.push(ev);
  if (ev.createdAt > ticket.lastEventAt) ticket.lastEventAt = ev.createdAt;
  return ev;
}

// ---------------------------------------------------------------------------
// 种子数据
// ---------------------------------------------------------------------------
function svgShot(title: string, accent = '#1677ff') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360">
<rect width="640" height="360" fill="#f5f7fa"/>
<rect x="24" y="24" width="592" height="48" rx="8" fill="#fff" stroke="#e5e7eb"/>
<circle cx="52" cy="48" r="10" fill="${accent}"/>
<rect x="76" y="40" width="180" height="16" rx="4" fill="#e5e7eb"/>
<rect x="24" y="92" width="280" height="244" rx="8" fill="#fff" stroke="#e5e7eb"/>
<rect x="44" y="112" width="120" height="14" rx="4" fill="${accent}" opacity="0.35"/>
<rect x="44" y="140" width="220" height="10" rx="4" fill="#eef1f5"/>
<rect x="44" y="160" width="200" height="10" rx="4" fill="#eef1f5"/>
<rect x="44" y="180" width="230" height="10" rx="4" fill="#eef1f5"/>
<rect x="320" y="92" width="296" height="244" rx="8" fill="#fff" stroke="#e5e7eb"/>
<text x="340" y="128" font-family="Segoe UI, sans-serif" font-size="15" fill="#334155">${title}</text>
<rect x="340" y="148" width="250" height="10" rx="4" fill="#eef1f5"/>
<rect x="340" y="168" width="230" height="10" rx="4" fill="#eef1f5"/>
<rect x="340" y="188" width="250" height="10" rx="4" fill="#eef1f5"/>
<rect x="340" y="208" width="180" height="10" rx="4" fill="#eef1f5"/>
</svg>`;
  return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
}

function seed(): Db {
  const d: Db = {
    users: [], projects: [], members: [], agents: [], tickets: [], comments: [],
    events: [], attachments: [], labels: [], labelLinks: [], seq: 1000,
  };
  db = d; // seed 期间也要能发事件/查用户，先把全局指向这份新库
  const users: Record<string, User & { password: string }> = {
    lin: { id: 1, username: 'lin', nickname: '林青', email: 'lin@example.com', kind: 'human', role: 'admin', password: 'demo1234' },
    chen: { id: 2, username: 'chen', nickname: '陈默', email: null, kind: 'human', role: 'user', password: 'demo1234' },
    zhao: { id: 3, username: 'zhao', nickname: '赵一鸣', email: null, kind: 'human', role: 'user', password: 'demo1234' },
    demo: { id: 4, username: 'demo', nickname: '演示用户', email: null, kind: 'human', role: 'user', password: 'demo1234' },
  };
  d.users = Object.values(users);

  // 种子期间全局 db 还没赋值，这里用局部的 d 查用户
  const seedUser = (id: number): User => {
    const u = d.users.find((x) => x.id === id);
    if (!u) throw new Error(`seed 用户不存在: ${id}`);
    const { password, ...rest } = u;
    return { ...rest };
  };

  const mkAgent = (projectId: number, seat: string, name: string): AgentIdentity & { projectId: number; token: string } => {
    const uid = ++d.seq;
    d.users.push({ id: uid, username: `agent_${seat}_${projectId}`, nickname: name, kind: 'agent', role: 'user', password: '' });
    return {
      id: ++d.seq, projectId, seatKey: seat, displayName: name,
      actor: seedUser(uid), lastUsedAt: hoursAgo(6), revokedAt: null, createdAt: daysAgo(30),
      token: `tkp_${projectId}_${seat}_seedtoken`,
    };
  };

  const mkProject = (key: string, name: string, desc: string, ownerId: number, projectId: number) => {
    d.projects.push({
      id: projectId, key, name, description: desc, visibility: 'internal', owner: seedUser(ownerId),
      memberCount: 0, counts: { open: 0, in_progress: 0, done: 0, total: 0 },
      createdAt: daysAgo(90), seq: 0,
    });
    d.members.push({ projectId, userId: ownerId, role: 'owner', createdAt: daysAgo(90) });
    return d.projects[d.projects.length - 1];
  };

  const p1 = mkProject('DEMO', 'Demo 研发', '示例项目：需求、bug、任务都在这里跟踪。', 1, 1);
  const p2 = mkProject('OPS', '运维与部署', '服务器、容器、CI 与线上故障。', 1, 2);
  const p3 = mkProject('IDEA', '点子池', '还没排期的想法先扔这里，够格了再转任务。', 2, 3);
  d.members.push({ projectId: 1, userId: 2, role: 'maintainer', createdAt: daysAgo(60) });
  d.members.push({ projectId: 1, userId: 3, role: 'member', createdAt: daysAgo(40) });
  d.members.push({ projectId: 2, userId: 2, role: 'member', createdAt: daysAgo(30) });

  const agents = [
    mkAgent(1, 'developer', '开发席 · AI'),
    mkAgent(1, 'reviewer', '审查席 · AI'),
    mkAgent(1, 'supervisor', '监督席 · AI'),
  ];
  d.agents = agents;

  const labels: Record<string, Label> = {};
  const mklabel = (projectId: number, name: string, color: string) => {
    const l = { id: ++d.seq, name, color };
    d.labels.push(l);
    labels[`${projectId}:${name}`] = l;
  };
  mklabel(1, '前端', 'blue'); mklabel(1, '后端', 'geekblue'); mklabel(1, 'MCP', 'purple');
  mklabel(1, '体验', 'cyan'); mklabel(2, 'docker', 'blue'); mklabel(3, '待评估', 'gold');

  const attach = (ticketId: number, filename: string, desc: string, uploaderId: number, at: string) => {
    const used = d.attachments.filter((a) => a.ticketId === ticketId).map((a) => a.no);
    d.attachments.push({
      id: ++d.seq, no: used.length ? Math.max(...used) + 1 : 1, ticketId, commentId: null,
      filename, mime: 'image/svg+xml', size: 48_213,
      description: desc, uploader: seedUser(uploaderId), url: svgShot(filename), createdAt: at,
    });
  };

  interface SeedTicket {
    project: typeof p1; type: Ticket['type']; title: string; desc: string;
    status: Ticket['status']; priority: Ticket['priority']; reporterId: number; assigneeId?: number;
    createdAt: string; labels?: string[]; comments?: { authorId: number; body: string; kind?: 'comment' | 'supplement'; at: string }[];
    shot?: { name: string; desc: string; at: string };
    reopened?: boolean;
  }

  const seeded = Math.random().toString(36).slice(2, 8);
  const mkTicket = (o: SeedTicket) => {
    const seq = ++o.project.seq;
    const started = o.status !== 'open' ? hoursAgo(1) : null;
    const closed = o.status === 'done' ? hoursAgo(0.5) : null;
    const t: Db['tickets'][number] = {
      id: ++d.seq, key: `${o.project.key}-${seq}`, seq, projectKey: o.project.key, projectName: o.project.name,
      projectId: o.project.id, type: o.type, title: o.title, description: o.desc,
      status: o.status, priority: o.priority, reporter: seedUser(o.reporterId),
      assignee: o.assigneeId ? seedUser(o.assigneeId) : null,
      labels: (o.labels ?? []).map((n) => labels[`${o.project.id}:${n}`]).filter(Boolean),
      reopenCount: o.reopened ? 1 : 0, commentCount: o.comments?.length ?? 0, attachmentCount: o.shot ? 1 : 0,
      createdAt: o.createdAt, updatedAt: o.createdAt, lastEventAt: o.createdAt,
      closedAt: closed, watcherIds: [o.reporterId],
      shareToken: `shr${(d.seq + 1000).toString(36)}${seeded}`,
    } as unknown as Db['tickets'][number];
    d.tickets.push(t);

    pushEvent(t, { type: 'created', actor: seedUser(o.reporterId), createdAt: o.createdAt });
    if (o.assigneeId) {
      pushEvent(t, {
        type: 'assigned', actor: seedUser(o.reporterId), toValue: String(o.assigneeId),
        meta: { assignee: seedUser(o.assigneeId).nickname }, createdAt: hoursAgo(20),
      });
    }
    for (const c of o.comments ?? []) {
      const cm: Comment = {
        id: ++d.seq, ticketId: t.id, kind: c.kind ?? 'comment', body: c.body,
        author: seedUser(c.authorId), createdAt: c.at,
      };
      d.comments.push(cm);
      pushEvent(t, {
        type: c.kind === 'supplement' ? 'supplemented' : 'commented', actor: cm.author,
        commentId: cm.id, createdAt: c.at,
      });
    }
    if (o.shot) {
      attach(t.id, o.shot.name, o.shot.desc, o.assigneeId ?? o.reporterId, o.shot.at);
      pushEvent(t, { type: 'attachment_added', actor: seedUser(o.assigneeId ?? o.reporterId), meta: { filename: o.shot.name }, createdAt: o.shot.at });
    }
    if (started) {
      pushEvent(t, {
        type: 'status_changed', actor: seedUser(o.assigneeId ?? o.reporterId),
        fromValue: 'open', toValue: 'in_progress', createdAt: started,
      });
    }
    if (closed) {
      pushEvent(t, { type: 'status_changed', actor: seedUser(o.assigneeId ?? o.reporterId), fromValue: 'in_progress', toValue: 'done', createdAt: closed });
      t.closedAt = closed;
    }
    t.updatedAt = t.lastEventAt;
    return t;
  };

  mkTicket({
    project: p1, type: 'bug', title: '登录页在暗色主题下按钮文字看不清',
    desc: '在暗色主题下，主按钮文字是深灰，几乎看不见。\n\n**复现**：登录页 → 切暗色 → 看「登录」按钮。\n\n期望：主按钮文字保持 `#fff`，对比度 ≥ 4.5:1。',
    status: 'in_progress', priority: 'p1', reporterId: 2, assigneeId: 4, createdAt: daysAgo(3),
    labels: ['前端', '体验'],
    comments: [
      { authorId: 2, body: '截图见附件。浏览器是 Edge 131，系统主题跟随。', kind: 'supplement', at: daysAgo(3) },
      { authorId: 3, body: '这是 antd token 覆盖时只改了 colorPrimary 没改 colorTextLightSolid，我补一版。', at: daysAgo(2) },
    ],
    shot: { name: 'dark-theme-button.svg', desc: '暗色主题下按钮文字对比度不足', at: daysAgo(3) },
  });

  mkTicket({
    project: p1, type: 'task', title: '接入 MySQL 8 全文检索（ngram）',
    desc: 'ticket 的标题、描述、评论要支持中文模糊搜索。\n\n- 用 `FULLTEXT ... WITH PARSER ngram`\n- `ngram_token_size=2` 写进 my.cnf（改它要重建索引）\n- 搜不到时回退 `LIKE` 兜底，并在响应里标注 `degraded: true`',
    status: 'done', priority: 'p2', reporterId: 1, assigneeId: 4, createdAt: daysAgo(9),
    labels: ['后端'],
    comments: [
      { authorId: 4, body: '已建索引并跑通 10 条中文用例，命中最短 2 字词。', at: daysAgo(6) },
      { authorId: 1, body: '验收通过，`EXPLAIN` 走 ft_ticket，P95 18ms。', at: daysAgo(5) },
    ],
  });

  mkTicket({
    project: p1, type: 'bug', title: 'MCP 工具 ticket_list 的 pageSize 上限没生效',
    desc: 'AI 一次拉 500 条，服务器直接把整个项目塞进上下文。\n\n期望：`pageSize` 服务端强制 `min(max(pageSize,1),100)`，超了返回 400 并提示。',
    status: 'open', priority: 'p1', reporterId: 1, createdAt: daysAgo(1),
    labels: ['MCP', '后端'],
    comments: [{ authorId: 1, body: '这个必须兜底：模型不会自己守约束。', kind: 'supplement', at: hoursAgo(18) }],
  });

  mkTicket({
    project: p1, type: 'task', title: 'ticket 列表加「分配给我」快捷筛选',
    desc: '列表页只有状态筛选，每次都要展开高级筛选选执行者。\n\n加一个 Segmented：全部 / 分配给我 / 我创建 / 未分配。',
    status: 'open', priority: 'p3', reporterId: 3, createdAt: daysAgo(2),
    labels: ['前端'],
  });

  mkTicket({
    project: p1, type: 'idea', title: '支持 ticket 之间互相引用（#DEMO-12）',
    desc: '描述和评论里写 `#DEMO-12` 能自动变成链接，详情右侧显示「被引用 / 引用了谁」。\n\n关联的 ticket 状态变化时，timeline 里留一条提示。',
    status: 'open', priority: 'p3', reporterId: 1, createdAt: daysAgo(4),
    labels: ['体验'],
    comments: [{ authorId: 2, body: '先把解析和链接做了，反向引用二期。', at: daysAgo(3) }],
  });

  mkTicket({
    project: p1, type: 'bug', title: '附件超过 20MB 时前端没有提示，直接卡住',
    desc: '拖一个大文件进去，上传按钮一直转，最后 413。\n\n期望：选文件时就用 `beforeUpload` 拦下并提示上限。',
    status: 'open', priority: 'p2', reporterId: 3, createdAt: daysAgo(5),
    labels: ['前端', '体验'],
    shot: { name: 'upload-spinner.svg', desc: '超限后一直转圈', at: daysAgo(5) },
  });

  mkTicket({
    project: p1, type: 'task', title: 'AI 身份令牌轮换与吊销',
    desc: '每个项目的席位身份（开发/审查/监督）一个令牌，泄露了要能在页面上轮换，旧令牌立刻失效。\n\n- 页面提供「轮换」按钮，明文只显示一次\n- 库里只存 sha256\n- 记录 last_used_at，超过 90 天未用标黄',
    status: 'in_progress', priority: 'p2', reporterId: 1, assigneeId: 2, createdAt: daysAgo(7),
    labels: ['后端', 'MCP'],
    comments: [
      { authorId: 2, body: '表结构已经加了 `project_agent`，token_hash + token_prefix。', at: daysAgo(6) },
    ],
  });

  mkTicket({
    project: p1, type: 'bug', title: '重开后的 ticket 在列表里仍显示「结束」时间',
    desc: '状态改回「打开」后，右侧属性栏的结束时间没清空。\n\n期望：重开时 `closed_at = NULL`，timeline 记一条 reopened。',
    status: 'done', priority: 'p2', reporterId: 2, assigneeId: 4, createdAt: daysAgo(12), reopened: true,
    labels: ['后端'],
    comments: [
      { authorId: 4, body: '已修：transition 到 open 时清空 closed_at 并累加 reopen_count。', at: daysAgo(8) },
      { authorId: 2, body: '复测通过。', at: daysAgo(7) },
    ],
  });

  mkTicket({
    project: p2, type: 'task', title: '用 Docker Compose 部署测试环境',
    desc: '目标：Docker 29.x + compose v2，数据目录 ./data。\n\n注意：官方 `download.docker.com` 与 Docker Hub 在这台机器上不通，走清华镜像装 docker-ce、用 daocloud 拉镜像。',
    status: 'done', priority: 'p1', reporterId: 1, assigneeId: 1, createdAt: daysAgo(1),
    labels: ['docker'],
    comments: [
      { authorId: 1, body: '已用 Compose 起 mysql:8.4 与 api/web，健康检查通过。', at: hoursAgo(2) },
    ],
  });

  mkTicket({
    project: p2, type: 'bug', title: '后台任务重启后订阅关系丢失',
    desc: '重启后台任务容器，SSE 推送全部静默。\n\n期望：应用侧重连并重建订阅，或改用 key 失效通知之外的机制。',
    status: 'in_progress', priority: 'p1', reporterId: 2, assigneeId: 3, createdAt: daysAgo(2),
    labels: [],
  });

  mkTicket({
    project: p3, type: 'idea', title: '把「点子池」接到会话里：AI 主动把想法变成 ticket',
    desc: '跟 AI 聊出来的点子，一句话就能落到 IDEA 项目，带上上下文摘录。\n\n需要：MCP 工具的 `ticket_create` 支持 `source: conversation` 与 `excerpt` 字段。',
    status: 'open', priority: 'p3', reporterId: 2, createdAt: daysAgo(6),
    labels: ['待评估'],
  });

  mkTicket({
    project: p3, type: 'idea', title: '周报自动从 ticket 生成',
    desc: '每周五把本周 done 的 ticket 按项目汇总成一段话。',
    status: 'open', priority: 'p3', reporterId: 1, createdAt: daysAgo(10),
    labels: ['待评估'],
  });

  labelIndex = labels;
  return d;
}

function load(): Db {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) { const parsed = JSON.parse(raw) as Db; rebuildLabelIndex(parsed); return parsed; }
  } catch { /* 落回种子 */ }
  const d = seed();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(d));
  return d;
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

function nextTicketSeq(projectId: number) {
  const p = db.projects.find((x) => x.id === projectId)!;
  p.seq += 1;
  return p.seq;
}

let labelIndex: Record<string, Label> = {};
const labelLookup = (projectId: number, names: string[]): Label[] =>
  names.map((n) => labelIndex[`${projectId}:${n}`]).filter(Boolean);

function rebuildLabelIndex(d: Db) {
  labelIndex = {};
  for (const t of d.tickets) for (const l of t.labels) labelIndex[`${t.projectId}:${l.name}`] = l;
}

const typeOrder: Record<string, number> = { p0: 0, p1: 1, p2: 2, p3: 3 };

export const mockApi: Api = {
  async login(username, password) {
    await wait();
    const u = db.users.find((x) => x.username === username.toLowerCase());
    if (!u || u.password !== password) throw new ApiError(401, '用户名或密码不对');
    localStorage.setItem(TOKEN_KEY, `mock:${u.id}`);
    return { user: userOf(u.id), token: `mock:${u.id}` };
  },
  async register(input: RegisterInput) {
    await wait();
    if (db.users.some((u) => u.username === input.username.toLowerCase())) throw new ApiError(409, '用户名已被占用');
    if (input.password.length < 6) throw new ApiError(400, '密码至少 6 位');
    const u = {
      id: ++db.seq, username: input.username.toLowerCase(), nickname: input.nickname,
      email: input.email || null, kind: 'human' as const, role: 'user' as const, password: input.password,
    };
    db.users.push(u);
    save();
    localStorage.setItem(TOKEN_KEY, `mock:${u.id}`);
    return { user: userOf(u.id), token: `mock:${u.id}` };
  },
  async me() { await wait(60); return currentUser(); },
  async logout() { localStorage.removeItem(TOKEN_KEY); },
  async getSettings() { await wait(40); return { ...mockSettings }; },
  async updateSettings(patch) {
    await wait();
    const me = currentUser();
    if (me.role !== 'admin') throw new ApiError(403, '只有管理员能改系统设置');
    mockSettings = { readRequiresAuth: !!patch.readRequiresAuth };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(mockSettings));
    return { ...mockSettings };
  },

  async listProjects(q) {
    await wait();
    requireRead();
    return db.projects
      .filter((p) => !q || p.name.includes(q) || p.key.toLowerCase().includes(q.toLowerCase()))
      .map(toProject)
      .sort((a, b) => b.counts.open + b.counts.in_progress - (a.counts.open + a.counts.in_progress));
  },
  async createProject(input) {
    await wait();
    const key = input.key.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,7}$/.test(key)) throw new ApiError(400, '项目 key 需 2-8 位大写字母/数字，且以字母开头');
    if (db.projects.some((p) => p.key === key)) throw new ApiError(409, '项目 key 已存在');
    const me = currentUser();
    const p: Db['projects'][number] = {
      id: ++db.seq, key, name: input.name, description: input.description ?? '', visibility: input.visibility ?? 'internal',
      owner: me, memberCount: 1, counts: { open: 0, in_progress: 0, done: 0, total: 0 }, createdAt: iso(Date.now()), seq: 0,
    };
    db.projects.push(p);
    db.members.push({ projectId: p.id, userId: me.id, role: 'owner', createdAt: iso(Date.now()) });
    save();
    return toProject(p);
  },
  async getProject(key) {
    await wait();
    requireRead();
    const p = projectByKey(key);
    return {
      ...toProject(p),
      members: db.members.filter((m) => m.projectId === p.id).map((m) => ({ user: userOf(m.userId), role: m.role, createdAt: m.createdAt })),
    };
  },
  async updateProject(key, patch) {
    await wait();
    const p = projectByKey(key);
    Object.assign(p, patch);
    save();
    return toProject(p);
  },
  async listMembers(key) {
    await wait();
    requireRead();
    const p = projectByKey(key);
    return db.members.filter((m) => m.projectId === p.id).map((m) => ({ user: userOf(m.userId), role: m.role, createdAt: m.createdAt }));
  },
  async addMember(key, userId) {
    await wait();
    const p = projectByKey(key);
    if (!db.members.some((m) => m.projectId === p.id && m.userId === userId)) {
      db.members.push({ projectId: p.id, userId, role: 'member', createdAt: iso(Date.now()) });
      save();
    }
    return this.listMembers(key);
  },
  async removeMember(key, userId) {
    await wait();
    const p = projectByKey(key);
    db.members = db.members.filter((m) => !(m.projectId === p.id && m.userId === userId));
    save();
    return this.listMembers(key);
  },
  async listAgents(key) {
    await wait();
    requireRead();
    const p = projectByKey(key);
    return db.agents.filter((a) => a.projectId === p.id).map(({ projectId, token, ...rest }) => rest);
  },
  async createAgent(key, seatKey, displayName) {
    await wait();
    const p = projectByKey(key);
    const uid = ++db.seq;
    db.users.push({ id: uid, username: `agent_${seatKey}_${p.id}`, nickname: displayName, kind: 'agent', role: 'user', password: '' });
    const token = `tkp_${p.key}_${seatKey}_${Math.random().toString(36).slice(2, 10)}`;
    const agent: AgentIdentity & { projectId: number; token: string } = {
      id: ++db.seq, projectId: p.id, seatKey, displayName, actor: userOf(uid),
      lastUsedAt: null, revokedAt: null, createdAt: iso(Date.now()), token,
    };
    db.agents = db.agents.filter((a) => !(a.projectId === p.id && a.seatKey === seatKey));
    db.agents.push(agent);
    save();
    const { projectId, token: t, ...rest } = agent;
    return { agent: rest, token: t };
  },
  async revokeAgent(key, id) {
    await wait();
    const p = projectByKey(key);
    const a = db.agents.find((x) => x.projectId === p.id && x.id === id);
    if (a) a.revokedAt = iso(Date.now());
    save();
  },

  async listTickets(q) {
    await wait();
    requireRead();
    const me = currentUserOrNull();
    if ((q.assignee === 'me' || q.reporter === 'me') && !me) throw new ApiError(401, '“我”相关筛选需要登录');
    let items = db.tickets.slice();
    if (q.projectKey) {
      const p = projectByKey(q.projectKey);
      items = items.filter((t) => t.projectId === p.id);
    }
    if (q.status) items = items.filter((t) => t.status === q.status);
    else items = items.filter((t) => t.status !== 'deleted');
    if (q.type) items = items.filter((t) => t.type === q.type);
    if (q.priority) items = items.filter((t) => t.priority === q.priority);
    if (q.assignee === 'me' && me) items = items.filter((t) => t.assignee?.id === me.id);
    else if (q.assignee === 'unassigned') items = items.filter((t) => !t.assignee);
    else if (typeof q.assignee === 'number') items = items.filter((t) => t.assignee?.id === q.assignee);
    if (q.reporter === 'me' && me) items = items.filter((t) => t.reporter.id === me.id);
    if (q.label) items = items.filter((t) => t.labels.some((l) => l.name === q.label));
    if (q.hasAttachment) items = items.filter((t) => t.attachmentCount > 0);
    if (q.q) {
      const needle = q.q.toLowerCase();
      items = items.filter((t) => {
        if (q.match === 'exact') {
          return t.key.toLowerCase() === needle
            || t.title.toLowerCase() === needle
            || t.description.toLowerCase() === needle
            || db.comments.some((c) => c.ticketId === t.id && c.body.toLowerCase() === needle);
        }
        const inComments = db.comments.some((c) => c.ticketId === t.id && c.body.toLowerCase().includes(needle));
        return t.title.toLowerCase().includes(needle) || t.description.toLowerCase().includes(needle) || t.key.toLowerCase().includes(needle) || inComments;
      });
    }
    items.sort((a, b) => {
      if (q.sort === 'created') return b.createdAt.localeCompare(a.createdAt);
      if (q.sort === 'priority') return typeOrder[a.priority] - typeOrder[b.priority];
      return b.lastEventAt.localeCompare(a.lastEventAt);
    });
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    return { items: items.slice((page - 1) * pageSize, page * pageSize).map(stripTicket), total: items.length, page, pageSize };
  },

  async getTicket(keyOrId) {
    await wait();
    requireRead();
    const asId = typeof keyOrId === 'number' ? keyOrId : (/^\d+$/.test(keyOrId) ? Number(keyOrId) : null);
    const t = asId !== null
      ? db.tickets.find((x) => x.id === asId)
      : db.tickets.find((x) => x.key.toUpperCase() === String(keyOrId).toUpperCase());
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    return detailOf(t);
  },

  async createTicket(input: CreateTicketInput) {
    await wait();
    const me = currentUser();
    const p = projectByKey(input.projectKey);
    const seq = nextTicketSeq(p.id);
    const now = iso(Date.now());
    const t: Db['tickets'][number] = {
      id: ++db.seq, key: `${p.key}-${seq}`, seq, projectKey: p.key, projectName: p.name, projectId: p.id,
      type: input.type, title: input.title ?? '', description: input.description ?? '', status: 'open',
      priority: input.priority ?? 'p2', reporter: me, assignee: input.assigneeId ? userOf(input.assigneeId) : null,
      labels: labelLookup(p.id, input.labels ?? []),
      reopenCount: 0, commentCount: 0, attachmentCount: 0, createdAt: now, updatedAt: now, lastEventAt: now,
      closedAt: null, watcherIds: [me.id], shareToken: `shr${Math.random().toString(36).slice(2, 10)}`,
    };
    db.tickets.push(t);
    pushEvent(t, { type: 'created', actor: me, createdAt: now });
    if (t.assignee) {
      pushEvent(t, { type: 'assigned', actor: me, toValue: String(t.assignee.id), meta: { assignee: t.assignee.nickname }, createdAt: now });
    }
    save();
    return detailOf(t);
  },

  async updateTicket(id, patch) {
    await wait();
    const me = currentUser();
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    const now = iso(Date.now());
    if (patch.title !== undefined && patch.title !== t.title) {
      pushEvent(t, { type: 'title_changed', actor: me, fromValue: t.title, toValue: patch.title, createdAt: now });
      t.title = patch.title;
    }
    if (patch.type && patch.type !== t.type) {
      pushEvent(t, { type: 'type_changed', actor: me, fromValue: t.type, toValue: patch.type, createdAt: now });
      t.type = patch.type;
    }
    if (patch.priority && patch.priority !== t.priority) {
      pushEvent(t, { type: 'priority_changed', actor: me, fromValue: t.priority, toValue: patch.priority, createdAt: now });
      t.priority = patch.priority;
    }
    if (patch.description !== undefined && patch.description !== t.description) {
      pushEvent(t, { type: 'description_changed', actor: me, createdAt: now });
      t.description = patch.description;
    }
    if (patch.labels) {
      t.labels = labelLookup(t.projectId, patch.labels);
      pushEvent(t, { type: 'labels_changed', actor: me, toValue: patch.labels.join(','), createdAt: now });
    }
    t.updatedAt = now;
    t.lastEventAt = now;
    save();
    return detailOf(t);
  },

  async transition(id, to, note) {
    await wait();
    const me = currentUser();
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    if (t.status === to) return detailOf(t);
    const now = iso(Date.now());
    const from = t.status;
    t.status = to;
    if (to === 'done') t.closedAt = now;
    if (to === 'open' && from === 'done') {
      t.closedAt = null;
      t.reopenCount += 1;
      pushEvent(t, { type: 'reopened', actor: me, fromValue: from, toValue: to, meta: note ? { note } : null, createdAt: now });
    } else {
      if (to !== 'done') t.closedAt = null;
      pushEvent(t, { type: 'status_changed', actor: me, fromValue: from, toValue: to, meta: note ? { note } : null, createdAt: now });
    }
    if (note) {
      const cm: Comment = { id: ++db.seq, ticketId: t.id, kind: 'comment', body: note, author: me, createdAt: now };
      db.comments.push(cm);
      t.commentCount += 1;
      pushEvent(t, { type: 'commented', actor: me, commentId: cm.id, createdAt: now });
    }
    t.updatedAt = now;
    t.lastEventAt = now;
    save();
    return detailOf(t);
  },

  async assign(id, userId) {
    await wait();
    const me = currentUser();
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    const now = iso(Date.now());
    if (userId === null) {
      pushEvent(t, { type: 'unassigned', actor: me, fromValue: String(t.assignee?.id ?? ''), createdAt: now });
      t.assignee = null;
    } else {
      const u = userOf(userId);
      pushEvent(t, { type: 'assigned', actor: me, toValue: String(userId), meta: { assignee: u.nickname }, createdAt: now });
      t.assignee = u;
    }
    t.updatedAt = now;
    t.lastEventAt = now;
    save();
    return detailOf(t);
  },

  async addComment(id, body, kind = 'comment', files = []) {
    await wait(files.length ? 500 : LATENCY);
    const me = currentUser();
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    const now = iso(Date.now());
    const cm: Comment = { id: ++db.seq, ticketId: t.id, kind, body, author: me, createdAt: now };
    db.comments.push(cm);
    t.commentCount += 1;
    pushEvent(t, { type: kind === 'supplement' ? 'supplemented' : 'commented', actor: me, commentId: cm.id, createdAt: now });

    // 同一条评论里的附件按选择顺序编号（附件 #n），并挂到 comment_id
    for (const f of files) {
      if (f.file.size > 20 * 1024 * 1024) throw new ApiError(413, `${f.file.name} 超过 20MB`);
      const url = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result));
        fr.onerror = () => reject(new ApiError(500, '读取文件失败'));
        fr.readAsDataURL(f.file);
      });
      const no = nextAttNo(t.id);
      db.attachments.push({
        id: ++db.seq, no, ticketId: t.id, commentId: cm.id,
        filename: f.file.name, mime: f.file.type || 'application/octet-stream',
        size: f.file.size, description: f.description || null, uploader: me, url, createdAt: now,
      });
      t.attachmentCount += 1;
      pushEvent(t, {
        type: 'attachment_added', actor: me, commentId: cm.id,
        meta: { filename: f.file.name, no }, createdAt: now,
      });
    }
    t.updatedAt = now;
    t.lastEventAt = now;
    save();
    return detailOf(t);
  },

  async addAttachment(id, file, description) {
    await wait(400);
    const me = currentUser();
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    if (file.size > 20 * 1024 * 1024) throw new ApiError(413, '单个附件不能超过 20MB');
    const url = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new ApiError(500, '读取文件失败'));
      fr.readAsDataURL(file);
    });
    const now = iso(Date.now());
    const att: Attachment = {
      id: ++db.seq, no: nextAttNo(t.id), ticketId: t.id, commentId: null,
      filename: file.name, mime: file.type || 'application/octet-stream',
      size: file.size, description: description ?? null, uploader: me, url, createdAt: now,
    };
    db.attachments.push(att);
    t.attachmentCount += 1;
    pushEvent(t, { type: 'attachment_added', actor: me, meta: { filename: file.name, no: att.no }, createdAt: now });
    t.updatedAt = now;
    t.lastEventAt = now;
    save();
    return detailOf(t);
  },

  async updateAttachment(id, description) {
    await wait();
    const att = db.attachments.find((a) => a.id === id);
    if (!att) throw new ApiError(404, '附件不存在');
    att.description = description.trim() || null;
    save();
    return detailOf(db.tickets.find((x) => x.id === att.ticketId)!);
  },

  async deleteTicket(id) {
    await wait();
    const me = currentUser();
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    if (t.status === 'deleted') return detailOf(t);
    pushEvent(t, { type: 'deleted', actor: me, fromValue: t.status, toValue: 'deleted', createdAt: iso(Date.now()) });
    t.status = 'deleted';
    save();
    return detailOf(t);
  },

  async restoreTicket(id) {
    await wait();
    const me = currentUser();
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    if (t.status !== 'deleted') return detailOf(t);
    pushEvent(t, { type: 'restored', actor: me, fromValue: 'deleted', toValue: 'open', createdAt: iso(Date.now()) });
    t.status = 'open';
    save();
    return detailOf(t);
  },

  async deleteAttachment(id) {
    await wait();
    const me = currentUser();
    const att = db.attachments.find((a) => a.id === id);
    if (!att) throw new ApiError(404, '附件不存在');
    db.attachments = db.attachments.filter((a) => a.id !== id);
    const t = db.tickets.find((x) => x.id === att.ticketId)!;
    t.attachmentCount = Math.max(0, t.attachmentCount - 1);
    pushEvent(t, { type: 'attachment_removed', actor: me, meta: { filename: att.filename }, createdAt: iso(Date.now()) });
    save();
    return detailOf(t);
  },

  async inbox() {
    await wait();
    const me = currentUser();
    const visible = db.tickets.filter((t) => {
      const p = db.projects.find((x) => x.id === t.projectId)!;
      return p.visibility === 'internal' || db.members.some((m) => m.projectId === p.id && m.userId === me.id);
    });
    const toTicket = (list: Db['tickets']) => list.map(stripTicket).sort((a, b) => b.lastEventAt.localeCompare(a.lastEventAt));
    const assigned = visible.filter((t) => t.assignee?.id === me.id && t.status !== 'done' && t.reporter.id !== me.id);
    const reported = visible.filter((t) => t.reporter.id === me.id);
    const working = visible.filter((t) => t.status !== 'done' && (t.assignee?.id === me.id || t.reporter.id === me.id));
    return { assigned: toTicket(assigned), reported: toTicket(reported), working: toTicket(working) };
  },

  async share(id) {
    await wait(80);
    const t = db.tickets.find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'Ticket 不存在');
    return { token: t.shareToken, previewUrl: `/share/${t.id}`, mdUrl: '', htmlUrl: '' };
  },

  async listUsers() {
    await wait(80);
    requireRead();
    const me = currentUserOrNull();
    const admin = me?.role === 'admin';
    return db.users.map((u) => {
      const out = userOf(u.id);
      return { ...out, email: admin || me?.id === u.id ? out.email : null };
    });
  },
};

export function resetMockData() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(TOKEN_KEY);
  db = load();
}

db = load();
