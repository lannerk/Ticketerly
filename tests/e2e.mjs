// 端到端验证：读策略 / AI 读写边界 / 批量操作
const BASE = process.env.BASE ?? 'http://127.0.0.1:3100/api';
let pass = 0; const fails = [];
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fails.push(name); console.log(`FAIL ${name} ${detail}`); }
};
async function req(method, path, { token, body, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (raw) payload = raw;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(BASE + path, { method, headers, body: payload });
  const ct = r.headers.get('content-type') || '';
  const out = ct.includes('application/json') ? await r.json().catch(() => null) : await r.arrayBuffer();
  return { status: r.status, body: out, ct, headers: r.headers };
}
const mcp = async (token, name, args) => {
  const r = await req('POST', '/mcp', {
    token,
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  const text = r.body?.result?.content?.[0]?.text;
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: r.status, isError: !!r.body?.result?.isError, parsed, raw: r.body };
};

const uniq = Date.now().toString(36).slice(-5);
const aliceName = `alice_${uniq}`;
const bobName = `bob_${uniq}`;

// ---------- 1. 注册 / 首个管理员
const alice = await req('POST', '/auth/register', { body: { username: aliceName, nickname: 'Alice', password: 'pw123456' } });
ok('首个注册用户是 admin', alice.body?.user?.role === 'admin', JSON.stringify(alice.body));
const bob = await req('POST', '/auth/register', { body: { username: bobName, nickname: 'Bob', password: 'pw123456' } });
ok('第二个注册用户是 user', bob.body?.user?.role === 'user', JSON.stringify(bob.body));
const A = alice.body.token; const BOT = bob.body.token;

// ---------- 2. 项目
for (const [key, vis] of [['DEMO', 'internal'], ['OTHER', 'internal'], ['PRIV', 'private']]) {
  const r = await req('POST', '/projects', { token: A, body: { key, name: key + ' 项目', visibility: vis } });
  if (![200,201].includes(r.status)) console.log('project create', key, r.status, r.body);
}
// 私有项目里放一条 ticket（用于验证跨项目列表不漏）
const privT = await req('POST', '/tickets', { token: A, body: { projectKey: 'PRIV', type: 'bug', title: '私有项目 ticket' } });
ok('PRIV ticket 创建', [200,201].includes(privT.status), String(privT.status));

const agA = await req('POST', '/projects/DEMO/agents', { token: A, body: { seatKey: 'developer', displayName: 'DEMO 开发席' } });
const TA = agA.body?.token;
ok('DEMO AI 令牌', typeof TA === 'string' && TA.startsWith('tkp_'), JSON.stringify(agA.body));
const agB = await req('POST', '/projects/OTHER/agents', { token: A, body: { seatKey: 'developer', displayName: 'OTHER 开发席' } });
const TB = agB.body?.token;

// ---------- 3. 建 ticket：DEMO 55 条 + OTHER 2 条
for (let i = 1; i <= 55; i++) {
  await req('POST', '/tickets', { token: A, body: { projectKey: 'DEMO', type: 'bug', title: `批量测试 ${i}` } });
}
for (let i = 1; i <= 2; i++) {
  await req('POST', '/tickets', { token: A, body: { projectKey: 'OTHER', type: 'task', title: `别的项目 ${i}` } });
}

// ---------- 4. 附件（1x1 PNG）
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const fd = new FormData();
fd.append('file', new Blob([png], { type: 'image/png' }), 'dot.png');
fd.append('description', '附件 #1：一个像素');
const up = await fetch(BASE + '/tickets/DEMO-1/attachments', { method: 'POST', headers: { Authorization: `Bearer ${A}` }, body: fd });
const upBody = await up.json();
ok('附件上传', up.status === 200 && upBody.attachments?.length === 1, `${up.status} ${JSON.stringify(upBody).slice(0, 200)}`);
const attUrl = upBody.attachments?.[0]?.url || '';
ok('附件 URL 带签名', /exp=\d+&sig=/.test(attUrl), attUrl);

// ---------- 5. 读默认免登录
const anonProjects = await req('GET', '/projects');
const keys = (anonProjects.body?.items || []).map((p) => p.key);
ok('匿名读项目列表 200', anonProjects.status === 200, String(anonProjects.status));
ok('匿名看不到 private 项目', keys.includes('DEMO') && keys.includes('OTHER') && !keys.includes('PRIV'), keys.join(','));
const anonPriv = await req('GET', '/projects/PRIV');
ok('匿名读 private 项目 401', anonPriv.status === 401, String(anonPriv.status));
const anonList = await req('GET', '/tickets?project=DEMO&pageSize=100');
ok('匿名读 ticket 列表', anonList.status === 200 && anonList.body.total >= 55, `${anonList.status} total=${anonList.body?.total}`);
const anonAll = await req('GET', '/tickets?pageSize=100');
ok('跨项目列表不含 private ticket', anonAll.status === 200 && !(anonAll.body.items || []).some((t) => t.projectKey === 'PRIV'), JSON.stringify((anonAll.body.items || []).filter((t) => t.projectKey === 'PRIV').length));
const anonOne = await req('GET', '/tickets/DEMO-1');
ok('匿名读单条', anonOne.status === 200 && anonOne.body.key === 'DEMO-1', String(anonOne.status));
const attPath0 = attUrl.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, '');
const img = await req('GET', attPath0);
ok('匿名读图片 200 + image/png', img.status === 200 && img.ct.includes('image/png'), `${img.status} ${img.ct}`);
const anonWrite = await req('PATCH', '/tickets/DEMO-2', { body: { title: '匿名改' } });
ok('匿名写 401', anonWrite.status === 401, String(anonWrite.status));
const anonCreate = await req('POST', '/tickets', { body: { projectKey: 'DEMO', type: 'bug', title: '匿名建' } });
ok('匿名建 401', anonCreate.status === 401, String(anonCreate.status));
const anonUsers = await req('GET', '/users');
ok('匿名用户列表 email 为空', anonUsers.status === 200 && anonUsers.body.every((u) => u.email === null), JSON.stringify(anonUsers.body?.map((u) => u.email)));

// ---------- 6. AI 边界（锁关闭：可读别项目，不能写）
const aiOtherList = await req('GET', '/tickets?project=OTHER', { token: TA });
ok('AI 锁关可读别项目列表', aiOtherList.status === 200 && aiOtherList.body.total === 2, `${aiOtherList.status} total=${aiOtherList.body?.total}`);
const aiOtherOne = await req('GET', '/tickets/OTHER-1', { token: TA });
ok('AI 锁关可读别项目单条', aiOtherOne.status === 200 && aiOtherOne.body.key === 'OTHER-1', String(aiOtherOne.status));
const aiOtherWrite = await req('PATCH', '/tickets/OTHER-1', { token: TA, body: { title: 'AI 越权改' } });
ok('AI 写别项目 403 PROJECT_MISMATCH', aiOtherWrite.status === 403 && aiOtherWrite.body?.code === 'PROJECT_MISMATCH', JSON.stringify(aiOtherWrite.body));
const aiOtherCreate = await req('POST', '/tickets', { token: TA, body: { projectKey: 'OTHER', type: 'bug', title: 'AI 越权建' } });
ok('AI 在别项目建单 403', aiOtherCreate.status === 403, String(aiOtherCreate.status));
const aiPriv = await req('GET', '/tickets/PRIV-1', { token: TA });
ok('AI 读 private 项目 403', aiPriv.status === 403, String(aiPriv.status));

// ---------- 6.5 搜索（模糊 / 精确）
await req('POST', '/projects', { token: A, body: { key: 'SEARCH', name: '搜索测试', visibility: 'internal' } });
const s1 = await req('POST', '/tickets', { token: A, body: { projectKey: 'SEARCH', type: 'bug', title: '登录页 按钮 看不清' } });
const s2 = await req('POST', '/tickets', { token: A, body: { projectKey: 'SEARCH', type: 'bug', title: '登录页 按钮 看不清（复刻）' } });
await req('POST', '/tickets/SEARCH-2/comments', { token: A, body: { body: '香蕉苹果汁' } });
const Q = (o) => '/tickets?' + new URLSearchParams({ project: 'SEARCH', pageSize: '100', ...o }).toString();
const fzTitle = await req('GET', Q({ q: '按钮' }));
ok('模糊搜索标题（>=2）', fzTitle.status === 200 && fzTitle.body.total === 2, `total=${fzTitle.body?.total}`);
const exTitle = await req('GET', Q({ q: '登录页 按钮 看不清', match: 'exact' }));
ok('精确搜索标题只 1 条', exTitle.status === 200 && exTitle.body.total === 1 && exTitle.body.items[0].key === s1.body.key, `total=${exTitle.body?.total}`);
const fzKey = await req('GET', '/tickets?project=DEMO&pageSize=100&q=DEMO-1');
ok('模糊搜索编号（>=10）', fzKey.status === 200 && fzKey.body.total >= 10, `total=${fzKey.body?.total}`);
const exKey = await req('GET', '/tickets?project=DEMO&pageSize=100&q=DEMO-1&match=exact');
ok('精确搜索编号只 1 条', exKey.status === 200 && exKey.body.total === 1 && exKey.body.items[0].key === 'DEMO-1', `total=${exKey.body?.total}`);
const fzCmt = await req('GET', Q({ q: '香蕉' }));
ok('模糊搜索评论', fzCmt.status === 200 && fzCmt.body.total === 1, `total=${fzCmt.body?.total}`);
const exCmt = await req('GET', Q({ q: '香蕉苹果汁', match: 'exact' }));
ok('精确搜索评论全文', exCmt.status === 200 && exCmt.body.total === 1, `total=${exCmt.body?.total}`);
const exCmtShort = await req('GET', Q({ q: '香蕉', match: 'exact' }));
ok('精确搜索评论子串不命中', exCmtShort.status === 200 && exCmtShort.body.total === 0, `total=${exCmtShort.body?.total}`);
const mFz = await mcp(TA, 'ticket_search', { project: 'SEARCH', q: '按钮' });
ok('MCP 默认模糊', !mFz.isError && mFz.parsed.total === 2, JSON.stringify(mFz.parsed).slice(0, 200));
const mEx = await mcp(TA, 'ticket_search', { project: 'SEARCH', q: '登录页 按钮 看不清', match: 'exact' });
ok('MCP 可选精确', !mEx.isError && mEx.parsed.total === 1 && mEx.parsed.match === 'exact', JSON.stringify(mEx.parsed).slice(0, 200));

// ---------- 6.6 无标题
const longDesc = '**现象**\n\n登录页在暗色主题下按钮文字看不清，复刻步骤：打开页面 → 切换暗色 → 看主按钮文字。期望对比度 ≥ 4.5:1，实际几乎看不见，需要补 colorTextLightSolid。';
const noTitle = await req('POST', '/tickets', { token: A, body: { projectKey: 'SEARCH', type: 'idea', description: longDesc } });
ok('无标题可建单', noTitle.status === 200 && noTitle.body.title === '' && noTitle.body.excerpt.length > 0, `${noTitle.status} ${JSON.stringify(noTitle.body).slice(0, 150)}`);
ok('excerpt 去 markdown + 过长加 ...', !noTitle.body.excerpt.includes('**') && noTitle.body.excerpt.endsWith('...'), String(noTitle.body.excerpt));
const noTitleList = await req('GET', Q({ q: '暗色主题下按钮' }));
ok('列表带 excerpt 供无标题显示', noTitleList.status === 200 && noTitleList.body.items.some((t) => t.title === '' && t.excerpt), JSON.stringify(noTitleList.body.items?.map((t) => [t.title, t.excerpt])).slice(0, 200));
const expNoTitle = await mcp(TA, 'ticket_export', { keyOrId: noTitle.body.key, project: 'SEARCH' });
ok('导出无标题 ticket 用「无标题」', !expNoTitle.isError && expNoTitle.parsed.includes('无标题') && expNoTitle.parsed.includes('# SEARCH-'), String(expNoTitle.parsed).slice(0, 120));
const mcpNoTitle = await mcp(TA, 'ticket_create', { project: 'DEMO', type: 'task', description: 'MCP 建的无标题单' });
ok('MCP 可无标题建单', !mcpNoTitle.isError && mcpNoTitle.parsed.title === '', JSON.stringify(mcpNoTitle.parsed).slice(0, 150));
const mcpList2 = await mcp(TA, 'ticket_list', { project: 'DEMO', q: 'MCP 建的无标题单' });
ok('MCP 列表带 excerpt', !mcpList2.isError && mcpList2.parsed.items[0]?.excerpt === 'MCP 建的无标题单', JSON.stringify(mcpList2.parsed).slice(0, 200));

// ---------- 7. 读锁打开
const setOn = await req('PUT', '/settings', { token: A, body: { readRequiresAuth: true } });
ok('管理员开读锁', setOn.status === 200 && setOn.body.readRequiresAuth === true, JSON.stringify(setOn.body));
const bobSet = await req('PUT', '/settings', { token: BOT, body: { readRequiresAuth: false } });
ok('普通用户改设置 403', bobSet.status === 403, String(bobSet.status));
const anonAfterLock = await req('GET', '/tickets?project=DEMO');
ok('锁打开后匿名读 401', anonAfterLock.status === 401 && anonAfterLock.body?.code === 'READ_AUTH_REQUIRED', JSON.stringify(anonAfterLock.body));
const anonImgSig = await req('GET', attPath0);
ok('锁打开后签名图片仍 200', anonImgSig.status === 200, String(anonImgSig.status));
const humanAfterLock = await req('GET', '/tickets?project=DEMO', { token: BOT });
ok('锁打开后登录人类可读', humanAfterLock.status === 200, String(humanAfterLock.status));
const aiOtherLocked = await req('GET', '/tickets?project=OTHER', { token: TA });
ok('锁打开后 AI 读别项目 403 READ_SCOPE', aiOtherLocked.status === 403 && aiOtherLocked.body?.code === 'READ_SCOPE', JSON.stringify(aiOtherLocked.body));
const aiOtherOneLocked = await req('GET', '/tickets/OTHER-1', { token: TA });
ok('锁打开后 AI 读别项目单条 403', aiOtherOneLocked.status === 403, String(aiOtherOneLocked.status));
const aiOwnLocked = await req('GET', '/tickets?project=DEMO', { token: TA });
ok('锁打开后 AI 读本项目 200', aiOwnLocked.status === 200, String(aiOwnLocked.status));
const aiProjectsLocked = await req('GET', '/projects', { token: TA });
ok('锁打开后 AI 项目列表只有本项目', aiProjectsLocked.status === 200 && aiProjectsLocked.body.items.length === 1 && aiProjectsLocked.body.items[0].key === 'DEMO', JSON.stringify(aiProjectsLocked.body?.items?.map((p) => p.key)));
const share = await req('POST', '/tickets/DEMO-1/share', { token: A });
const mdPath = (share.body?.mdUrl || '').replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, '');
const anonShare = await req('GET', mdPath);
ok('锁打开后分享链接仍可读', anonShare.status === 200, `${anonShare.status} ${mdPath}`);

// ---------- 8. 批量（AI 令牌，锁先关掉方便批量）
await req('PUT', '/settings', { token: A, body: { readRequiresAuth: false } });

const b50 = await mcp(TA, 'ticket_batch', { action: 'transition', to: 'in_progress', keys: Array.from({ length: 50 }, (_, i) => `DEMO-${i + 1}`) });
ok('批量 50 条 transition 全 ok', !b50.isError && b50.parsed.ok === 50 && b50.parsed.failed === 0, JSON.stringify(b50.parsed).slice(0, 300));
ok('批量返回 batchId', /^bat_/.test(b50.parsed?.batchId || ''), String(b50.parsed?.batchId));

const b51 = await mcp(TA, 'ticket_batch', { action: 'update', priority: 'p1', keys: Array.from({ length: 51 }, (_, i) => `DEMO-${i + 1}`) });
ok('批量 51 条 → TOO_MANY', b51.isError && /TOO_MANY/.test(b51.parsed), String(b51.parsed));

const upd50 = await mcp(TA, 'ticket_batch', { action: 'update', priority: 'p1', keys: Array.from({ length: 50 }, (_, i) => `DEMO-${i + 1}`) });
ok('批量 update 50 条 ok', !upd50.isError && upd50.parsed.ok === 50, JSON.stringify(upd50.parsed).slice(0, 300));

const sel = await mcp(TA, 'ticket_batch', { action: 'transition', to: 'done', select: { status: 'open', type: 'bug' }, dryRun: true });
ok('select dryRun 返回 matched 不写', !sel.isError && sel.parsed.dryRun === true && sel.parsed.matched.length === 5, JSON.stringify(sel.parsed).slice(0, 300));
const selNoConfirm = await mcp(TA, 'ticket_batch', { action: 'transition', to: 'done', select: { status: 'open', type: 'bug' } });
ok('select 写不带 confirm → CONFIRM_REQUIRED', selNoConfirm.isError && /CONFIRM_REQUIRED/.test(selNoConfirm.parsed), String(selNoConfirm.parsed));
const selDone = await mcp(TA, 'ticket_batch', { action: 'transition', to: 'done', select: { status: 'open', type: 'bug' }, confirm: true });
ok('select + confirm 关掉 5 条', !selDone.isError && selDone.parsed.ok === 5, JSON.stringify(selDone.parsed).slice(0, 300));

const del20No = await mcp(TA, 'ticket_batch', { action: 'delete', keys: Array.from({ length: 20 }, (_, i) => `DEMO-${i + 1}`) });
ok('批量 delete 20 条不带 confirm → CONFIRM_REQUIRED', del20No.isError && /CONFIRM_REQUIRED/.test(del20No.parsed), String(del20No.parsed));
const del20 = await mcp(TA, 'ticket_batch', { action: 'delete', keys: Array.from({ length: 20 }, (_, i) => `DEMO-${i + 1}`), confirm: true });
ok('批量 delete 20 条 + confirm → ok 20', !del20.isError && del20.parsed.ok === 20, JSON.stringify(del20.parsed).slice(0, 200));
const res20 = await mcp(TA, 'ticket_batch', { action: 'restore', keys: Array.from({ length: 20 }, (_, i) => `DEMO-${i + 1}`), confirm: true });
ok('批量 restore 20 条 → ok 20', !res20.isError && res20.parsed.ok === 20, JSON.stringify(res20.parsed).slice(0, 200));

const mixed = await mcp(TA, 'ticket_batch', { action: 'update', priority: 'p2', keys: ['DEMO-54', 'OTHER-1'] });
ok('批量混入外项目 key：逐条失败不中断', !mixed.isError && mixed.parsed.ok === 1 && mixed.parsed.failed === 1, JSON.stringify(mixed.parsed).slice(0, 300));

// 审计
const audit = await req('GET', '/projects/DEMO/agents', { token: A });
ok('批量后审计（间接：接口仍 200）', audit.status === 200, String(audit.status));

// ---------- 9. 收尾
const setOff = await req('PUT', '/settings', { token: A, body: { readRequiresAuth: false } });
ok('管理员关读锁', setOff.status === 200 && setOff.body.readRequiresAuth === false, JSON.stringify(setOff.body));

console.log(`\nRESULT pass=${pass} fail=${fails.length}`);
if (fails.length) { console.log('FAILED:', fails.join(' | ')); process.exit(1); }
