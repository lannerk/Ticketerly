// Seed a small demo dataset through the public API.
//
//   BASE=http://localhost:3100/api node tests/seed-demo.mjs
//
// Use it on a fresh database for screenshots or a quick evaluation.
const BASE = process.env.BASE ?? 'http://127.0.0.1:3100/api';

async function req(method, path, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(BASE + path, { method, headers, body: payload });
  const text = await r.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 200)}`);
  return json;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const users = {};
for (const [username, nickname] of [['lin', '林青'], ['chen', '陈默'], ['zhao', '赵一鸣'], ['demo', '演示用户']]) {
  const r = await req('POST', '/auth/register', { body: { username, nickname, password: 'demo1234' } }).catch(() => null);
  if (r) users[username] = r.user;
}
const login = async (username) => (await req('POST', '/auth/login', { body: { username, password: 'demo1234' } }));
const session = await login('lin');
const token = session.token;
for (const u of ['chen', 'zhao', 'demo']) if (!users[u]) users[u] = (await login(u)).user;

const projects = {};
for (const [key, name, description] of [
  ['DEMO', 'Demo 研发', '示例项目：需求、bug、任务都在这里跟踪。'],
  ['IDEA', '点子池', '还没排期的想法先扔这里，够格了再转任务。'],
  ['OPS', '运维与部署', '服务器、容器、CI 与线上故障。'],
]) {
  projects[key] = await req('POST', '/projects', { token, body: { key, name, description } }).catch(async () => {
    const list = await req('GET', '/projects', { token });
    return list.items.find((p) => p.key === key);
  });
}

async function ticket(input) {
  const t = await req('POST', '/tickets', { token, body: input });
  return t;
}

const demo1 = await ticket({
  projectKey: 'DEMO', type: 'bug', priority: 'p1',
  title: '登录页在暗色主题下按钮文字看不清',
  description: '**现象**\n\n暗色主题下主按钮文字是深灰，几乎看不见。\n\n**复现**\n1. 打开登录页\n2. 切到暗色\n3. 看「登录」按钮\n\n**期望**\n对比度 ≥ 4.5:1。',
  assigneeId: users.demo.id, labels: ['前端', '体验'],
});
await sleep(1100);
await req('POST', `/tickets/${demo1.key}/comments`, { token, body: { body: '这是 antd token 覆盖时只改了 colorPrimary，没改 colorTextLightSolid，我补一版。' } });

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320">
  <rect width="640" height="320" fill="#0f172a"/>
  <rect x="140" y="180" width="360" height="56" rx="10" fill="#2f54eb"/>
  <text x="320" y="216" text-anchor="middle" font-family="sans-serif" font-size="22" fill="#1e293b">登录</text>
  <text x="320" y="90" text-anchor="middle" font-family="sans-serif" font-size="26" fill="#e2e8f0">Dark theme · button contrast</text>
</svg>`;
const form = new FormData();
form.append('file', new Blob([svg], { type: 'image/svg+xml' }), 'dark-theme-button.svg');
form.append('description', '附件 #1：暗色主题下按钮文字对比度不足');
await req('POST', `/tickets/${demo1.key}/attachments`, { token, form });

const demo2 = await ticket({
  projectKey: 'DEMO', type: 'task', priority: 'p2',
  title: '接入 MySQL 8 全文检索（ngram）',
  description: 'ticket 的标题、描述、评论要支持中文模糊搜索。\n\n- 建 FULLTEXT 索引（WITH PARSER ngram）\n- 搜不到时回退 LIKE\n- 编号与标题/描述/评论统一口径',
  assigneeId: users.chen.id, labels: ['后端'],
});
const demo3 = await ticket({
  projectKey: 'DEMO', type: 'bug', priority: 'p2',
  title: '重开后的 ticket 在列表里仍显示「结束」时间',
  description: '状态改回「打开」后，属性栏的结束时间没清空。期望：重开时 closed_at = NULL，timeline 记一条 reopened。',
  assigneeId: users.demo.id, labels: ['前端'],
});
await ticket({
  projectKey: 'DEMO', type: 'task', priority: 'p3', title: 'ticket 列表加「分配给我」快速筛选',
  description: '列表页只有状态筛选，每次都要展开高级筛选选执行者。加一个 Segmented：全部 / 分配给我 / 我创建 / 未分配。',
  labels: ['前端', '体验'],
});
await ticket({
  projectKey: 'DEMO', type: 'idea', priority: 'p3', title: '支持 ticket 之间互相引用（#DEMO-12）',
  description: '描述和评论里写 #DEMO-12 能自动变成链接；详情右侧显示「被引用 / 引用了谁」。',
  labels: ['体验'],
});
await ticket({
  projectKey: 'IDEA', type: 'idea', priority: 'p3', title: '把「点子池」接到会话里：AI 主动把想法变成 ticket',
  description: '跟 AI 聊出来的点子，一句话就能落到 IDEA 项目，带上上下文摘录。',
});
const ops1 = await ticket({
  projectKey: 'OPS', type: 'task', priority: 'p1', title: '用 Docker Compose 部署测试环境',
  description: '目标：Docker + Compose，数据目录 ./data。镜像拉取慢时配置镜像加速。',
  assigneeId: users.zhao.id, labels: ['docker'],
});

// A little variety for the screenshots: one in progress, one done.
for (const [key, to, note] of [
  [demo1.key, 'in_progress', '开始处理：先复现暗色主题下的对比度。'],
  [demo2.key, 'done', '已加 FULLTEXT 索引，回退 LIKE 也验证过。'],
  [demo3.key, 'in_progress', '在查 closed_at 的清空逻辑。'],
  [ops1.key, 'done', 'compose 起好了，健康检查通过。'],
]) {
  await sleep(1100);
  await req('POST', `/tickets/${key}/transition`, { token, body: { to, note } });
}

console.log('seed done:', Object.keys(projects).join(', '));
