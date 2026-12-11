// 服务端导出渲染：与 web/src/share/render.ts 保持同一版式（改一处必须同步另一处）
// 纯函数，不读 DOM；附件 URL 由调用方给（分享令牌的免登录地址）
import { marked } from 'marked';

export interface DocUser { id: number; username: string; nickname: string; kind: 'human' | 'agent' }
export interface DocAttachment {
  id: number; no: number; filename: string; mime: string; size: number;
  description: string | null; commentId: number | null;
  uploader: DocUser; url: string; createdAt: string;
}
export interface DocComment {
  id: number; kind: 'comment' | 'supplement'; body: string; author: DocUser;
  createdAt: string; attachments: DocAttachment[];
}
export interface DocEvent {
  id: number; type: string; fromValue: string | null; toValue: string | null;
  meta: Record<string, unknown> | null; actor: DocUser; createdAt: string;
}
export interface TicketDoc {
  id: number; key: string; type: string; title: string; excerpt?: string; status: string; priority: string;
  description: string;
  reporter: DocUser; assignee: DocUser | null;
  labels: { id: number; name: string; color: string }[];
  reopenCount: number; createdAt: string; lastEventAt: string; closedAt: string | null;
  projectKey: string; projectName: string;
  attachments: DocAttachment[]; comments: DocComment[]; events: DocEvent[];
}

const TYPE: Record<string, string> = { bug: '缺陷', idea: '想法', task: '任务' };
const STATUS: Record<string, string> = { open: '打开', in_progress: '处理中', done: '结束' };
const PRIORITY: Record<string, string> = { p0: 'P0 紧急', p1: 'P1 高', p2: 'P2 中', p3: 'P3 低' };

const fmt = (t?: string | null) => (t ? t.replace('T', ' ').slice(0, 19) : '—');
const who = (u?: DocUser | null) => (u ? `${u.nickname}（@${u.username}${u.kind === 'agent' ? '，AI 身份' : ''}）` : '未分配');
const headingOf = (t: TicketDoc) => t.title?.trim() || '无标题';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function eventText(e: DocEvent): string {
  const m = (e.meta ?? {}) as { filename?: string; no?: number; assignee?: string };
  const head = `**${fmt(e.createdAt)} · ${who(e.actor)}**`;
  switch (e.type) {
    case 'created': return `${head} 创建了 ticket`;
    case 'status_changed': return `${head} 把状态从「${STATUS[e.fromValue ?? ''] ?? e.fromValue}」改为「${STATUS[e.toValue ?? ''] ?? e.toValue}」`;
    case 'reopened': return `${head} 重开了 ticket（结束 → 打开）`;
    case 'assigned': return `${head} 指派给 ${m.assignee ?? `#${e.toValue}`}`;
    case 'unassigned': return `${head} 取消了指派`;
    case 'attachment_added': return `${head} 上传了附件${m.no ? ` #${m.no}` : ''} ${m.filename ?? ''}`;
    case 'attachment_removed': return `${head} 删除了附件 ${m.filename ?? ''}`;
    case 'title_changed': return `${head} 修改了标题`;
    case 'description_changed': return `${head} 更新了描述`;
    case 'type_changed': return `${head} 把类型改为 ${TYPE[e.toValue ?? 'task'] ?? e.toValue}`;
    case 'priority_changed': return `${head} 把优先级改为 ${PRIORITY[e.toValue ?? 'p2'] ?? e.toValue}`;
    case 'labels_changed': return `${head} 更新了标签`;
    default: return `${head} ${e.type}`;
  }
}

export function toMarkdown(t: TicketDoc, opts: { pageUrl?: string; origin?: string } = {}): string {
  const L: string[] = [];
  L.push(`# ${t.key} · ${headingOf(t)}`, '');
  const meta: [string, string][] = [
    ['项目', `${t.projectKey} · ${t.projectName}`],
    ['类型', TYPE[t.type] ?? t.type], ['状态', STATUS[t.status] ?? t.status], ['优先级', PRIORITY[t.priority] ?? t.priority],
    ['创建者', who(t.reporter)], ['创建时间', fmt(t.createdAt)], ['执行者', who(t.assignee)],
    ['最后更新', fmt(t.lastEventAt)], ['结束时间', fmt(t.closedAt)], ['重开次数', String(t.reopenCount)],
    ['标签', t.labels.map((l) => l.name).join('、') || '—'], ['原链接', opts.pageUrl ?? '—'],
  ];
  for (const [k, v] of meta) L.push(`- **${k}**：${v}`);
  L.push('', '## 描述', '', t.description?.trim() || '_（没有描述）_', '');
  L.push(`## 附件（${t.attachments.length}）`, '');
  if (!t.attachments.length) L.push('_（没有附件）_', '');
  for (const a of [...t.attachments].sort((x, y) => x.no - y.no)) {
    L.push(`### 附件 #${a.no} · ${a.filename}`, '');
    L.push(`- 描述：${a.description?.trim() || '（无描述）'}`);
    L.push(`- 上传：${a.uploader.nickname} · ${fmt(a.createdAt)}`);
    L.push(`- 链接：${a.url}`);
    if (a.mime.startsWith('image/')) L.push(`- ![附件 #${a.no}](${a.url})`);
    L.push('');
  }
  L.push('## 时间线', '');
  const items = [
    ...t.events.filter((e) => e.type !== 'commented' && e.type !== 'supplemented')
      .map((e) => ({ at: e.createdAt, order: e.id, text: `- ${eventText(e)}` })),
    ...t.comments.map((c) => {
      const lines = [`**${fmt(c.createdAt)} · ${who(c.author)}${c.kind === 'supplement' ? '（补充）' : ''}**`, '', ...(c.body.trim() || '_（空）_').split('\n')];
      for (const a of [...c.attachments].sort((x, y) => x.no - y.no)) {
        lines.push('', `附件 #${a.no}：${a.description?.trim() || a.filename}`);
        if (a.mime.startsWith('image/')) lines.push('', `![附件 #${a.no}](${a.url})`);
      }
      return { at: c.createdAt, order: c.id, text: lines.map((l) => (l ? `> ${l}` : '>')).join('\n') };
    }),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order);
  for (const it of items) L.push(it.text, '');
  L.push('---', `由 ${opts.origin ?? 'Ticketerly'} 导出 · ${fmt(new Date().toISOString())}`, '');
  return L.join('\n');
}

export function toHtml(t: TicketDoc, opts: { pageUrl?: string; origin?: string } = {}): string {
  const desc = t.description?.trim() ? (marked.parse(t.description, { async: false }) as string) : '<p class="sub">（没有描述）</p>';
  const atts = [...t.attachments].sort((a, b) => a.no - b.no);
  const attRows = atts.map((a) => `
      <tr><td class="no">#${a.no}</td>
        <td><a href="${esc(a.url)}">${esc(a.filename)}</a><div class="sub">${esc(a.description?.trim() || '（无描述）')}</div>
        ${a.mime.startsWith('image/') ? `<img class="shot" src="${esc(a.url)}" alt="附件 #${a.no}">` : ''}</td>
        <td class="nowrap">${esc(a.uploader.nickname)}<div class="sub">${esc(fmt(a.createdAt))}</div></td></tr>`).join('');

  const timeline = [
    ...t.events.filter((e) => e.type !== 'commented' && e.type !== 'supplemented')
      .map((e) => ({ at: e.createdAt, order: e.id, html: `<div class="ev"><span class="t">${esc(fmt(e.createdAt))}</span> ${esc(eventText(e).replace(/\*\*/g, ''))}</div>` })),
    ...t.comments.map((c) => {
      const thumbs = [...c.attachments].sort((a, b) => a.no - b.no).map((a) => `<figure><img src="${esc(a.url)}" alt="附件 #${a.no}"><figcaption>附件 #${a.no} · ${esc(a.description || a.filename)}</figcaption></figure>`).join('');
      return {
        at: c.createdAt, order: c.id,
        html: `<div class="cm"><div class="cm-head"><b>${esc(c.author.nickname)}</b>${c.kind === 'supplement' ? '<span class="badge">补充</span>' : ''}<span class="t">${esc(fmt(c.createdAt))}</span></div>
          <div class="body md">${marked.parse(c.body || '', { async: false }) as string}</div>${thumbs ? `<div class="figs">${thumbs}</div>` : ''}</div>`,
      };
    }),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order).map((x) => x.html).join('\n');

  const metaRows = [
    ['项目', `${t.projectKey} · ${t.projectName}`], ['类型', TYPE[t.type] ?? t.type], ['状态', STATUS[t.status] ?? t.status],
    ['优先级', PRIORITY[t.priority] ?? t.priority], ['创建者', who(t.reporter)], ['创建时间', fmt(t.createdAt)],
    ['执行者', who(t.assignee)], ['最后更新', fmt(t.lastEventAt)], ['结束时间', fmt(t.closedAt)],
    ['重开次数', String(t.reopenCount)], ['标签', t.labels.map((l) => l.name).join('、') || '—'], ['原链接', opts.pageUrl ?? '—'],
  ].map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t.key)} · ${esc(headingOf(t))}</title>
<style>
 body{margin:0;background:#f5f7fa;color:#0f172a;font:15px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
 .doc{max-width:900px;margin:24px auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:40px 44px 32px}
 h1{font-size:26px;margin:0 0 6px;line-height:1.35}.key{font-family:ui-monospace,monospace;color:#2f54eb;font-size:13px}
 .badges{margin:10px 0 18px}.badge{display:inline-block;font-size:12px;padding:1px 8px;border-radius:999px;background:#eef2ff;color:#1d4ed8;margin-left:6px}
 table.meta{width:100%;border-collapse:collapse;margin:0 0 26px;font-size:13.5px}
 table.meta th{width:96px;text-align:left;color:#6b7280;font-weight:400;padding:4px 0}table.meta td{padding:4px 0}
 h2{font-size:16px;margin:30px 0 12px;padding-bottom:6px;border-bottom:1px solid #eef2f7}
 .md p{margin:0 0 10px}.md ul,.md ol{margin:0 0 10px;padding-left:22px}.md code{background:#f1f5f9;border-radius:4px;padding:1px 5px;font-size:12.5px}
 .md pre{background:#0f172a;color:#e2e8f0;padding:12px 14px;border-radius:8px;overflow:auto}.md pre code{background:transparent;padding:0}
 .md blockquote{margin:0 0 10px;padding:6px 12px;border-left:3px solid #cbd5e1;color:#475569;background:#f8fafc}.md img{max-width:100%;border-radius:8px}
 table.atts{width:100%;border-collapse:collapse;font-size:13.5px}table.atts th{text-align:left;color:#6b7280;font-weight:500;border-bottom:1px solid #eef2f7;padding:6px 8px}
 table.atts td{border-bottom:1px solid #f1f5f9;padding:10px 8px;vertical-align:top}table.atts td.no{width:52px;font-family:ui-monospace,monospace;color:#2f54eb}
 .sub{color:#6b7280;font-size:12.5px;margin-top:2px}.shot{display:block;max-width:420px;width:100%;margin-top:8px;border:1px solid #eef2f7;border-radius:8px}
 .nowrap{white-space:nowrap}.ev{font-size:13px;color:#475569;padding:6px 0;border-bottom:1px dashed #f1f5f9}.ev .t,.cm-head .t{color:#94a3b8;font-size:12px;margin-right:8px}
 .cm{border:1px solid #eef2f7;border-radius:10px;padding:12px 14px;margin:12px 0}.cm-head{font-size:13px;margin-bottom:6px}.cm .body .md p:last-child{margin-bottom:0}
 .figs{display:flex;flex-wrap:wrap;gap:12px;margin-top:10px}.figs figure{margin:0;max-width:320px}.figs img{width:100%;border:1px solid #eef2f7;border-radius:8px}
 .figs figcaption{color:#6b7280;font-size:12px;margin-top:4px}.foot{color:#94a3b8;font-size:12px;margin-top:28px;border-top:1px solid #f1f5f9;padding-top:12px}
 @media print{body{background:#fff}.doc{border:0;border-radius:0;margin:0;max-width:none;padding:0}.shot,.figs img{break-inside:avoid}}
</style></head><body><article class="doc">
<div class="key">${esc(t.key)}</div><h1>${esc(headingOf(t))}</h1>
<div class="badges"><span class="badge">${esc(TYPE[t.type] ?? t.type)}</span><span class="badge">${esc(STATUS[t.status] ?? t.status)}</span><span class="badge">${esc(PRIORITY[t.priority] ?? t.priority)}</span>${t.labels.map((l) => `<span class="badge">${esc(l.name)}</span>`).join('')}</div>
<table class="meta">${metaRows}</table>
<h2>描述</h2><div class="md">${desc}</div>
<h2>附件（${atts.length}）</h2>
${atts.length ? `<table class="atts"><thead><tr><th>编号</th><th>文件 / 描述</th><th>上传</th></tr></thead><tbody>${attRows}</tbody></table>` : '<p class="sub">（没有附件）</p>'}
<h2>时间线</h2>${timeline || '<p class="sub">（没有记录）</p>'}
<div class="foot">由 ${esc(opts.origin ?? 'Ticketerly')} 导出 · ${esc(fmt(new Date().toISOString()))}${opts.pageUrl ? ` · ${esc(opts.pageUrl)}` : ''}</div>
</article></body></html>`;
}
