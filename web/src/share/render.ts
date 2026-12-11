// 把一个 ticket 渲染成「文档」：Markdown 与独立 HTML。
// 这份逻辑将来原样搬到服务端（GET /s/:token.md / .html），所以这里不依赖 React、不读 DOM。
import { marked } from 'marked';
import type { Attachment, Priority, TicketDetail, TicketType, TicketStatus, User } from '../types';

export const TYPE_LABEL: Record<TicketType, string> = { bug: '缺陷', idea: '想法', task: '任务' };
export const STATUS_LABEL: Record<TicketStatus, string> = { open: '打开', in_progress: '处理中', done: '结束', deleted: '已删除' };
export const PRIORITY_LABEL: Record<Priority, string> = { p0: 'P0 紧急', p1: 'P1 高', p2: 'P2 中', p3: 'P3 低' };

export interface RenderOptions {
  /** 附件怎么取：真 API 用分享令牌的在线地址；原型里用内联 data URI */
  attachmentUrl: (a: Attachment) => string;
  /** 文档里的「原链接」 */
  pageUrl?: string;
  /** 导出署名 */
  origin?: string;
}

const fmt = (t?: string | null) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');
const who = (u?: User | null) => (u ? `${u.nickname}（@${u.username}${u.kind === 'agent' ? '，AI 身份' : ''}）` : '未分配');

function metaLines(t: TicketDetail, o: RenderOptions) {
  return [
    ['项目', `${t.projectKey} · ${t.projectName}`],
    ['类型', TYPE_LABEL[t.type]],
    ['状态', STATUS_LABEL[t.status]],
    ['优先级', PRIORITY_LABEL[t.priority]],
    ['创建者', who(t.reporter)],
    ['创建时间', fmt(t.createdAt)],
    ['执行者', who(t.assignee)],
    ['最后更新', fmt(t.lastEventAt)],
    ['结束时间', t.closedAt ? fmt(t.closedAt) : '—'],
    ['重开次数', String(t.reopenCount)],
    ['标签', t.labels.length ? t.labels.map((l) => l.name).join('、') : '—'],
    ['原链接', o.pageUrl ?? '—'],
  ] as const;
}

/** 附件清单：编号是唯一的锚，正文里说「附件 3」就对 no=3 */
export function attachmentTable(t: TicketDetail, o: RenderOptions) {
  return t.attachments
    .slice()
    .sort((a, b) => a.no - b.no)
    .map((a) => ({
      no: a.no,
      filename: a.filename,
      description: a.description?.trim() || '（无描述）',
      uploader: a.uploader.nickname,
      createdAt: a.createdAt,
      url: o.attachmentUrl(a),
      mime: a.mime,
    }));
}

export function ticketToMarkdown(t: TicketDetail, o: RenderOptions): string {
  const lines: string[] = [];
  lines.push(`# ${t.key} · ${headingOf(t)}`, '');
  for (const [k, v] of metaLines(t, o)) lines.push(`- **${k}**：${v}`);
  lines.push('');

  lines.push('## 描述', '', t.description?.trim() || '_（没有描述）_', '');

  const atts = attachmentTable(t, o);
  lines.push(`## 附件（${atts.length}）`, '');
  if (!atts.length) {
    lines.push('_（没有附件）_', '');
  } else {
    for (const a of atts) {
      lines.push(`### 附件 #${a.no} · ${a.filename}`, '');
      lines.push(`- 描述：${a.description}`);
      lines.push(`- 上传：${a.uploader} · ${fmt(a.createdAt)}`);
      lines.push(`- 链接：${a.url}`);
      if (a.mime.startsWith('image/')) lines.push(`- ![附件 #${a.no}](${a.url})`);
      lines.push('');
    }
  }

  lines.push('## 时间线', '');
  const items = [
    ...t.events
      .filter((e) => e.type !== 'commented' && e.type !== 'supplemented')
      .map((e) => ({ at: e.createdAt, order: e.id, text: eventLine(e.type, e.fromValue, e.toValue, e.meta, e.actor, e.createdAt) })),
    ...t.comments.map((c) => {
      const body = c.body.trim() || '_（空）_';
      const own = (c.attachments ?? []).slice().sort((a, b) => a.no - b.no);
      // 评论整体用引用块：正文里的列表、图片都留在这一条下面，不会被读成时间线的事件
      const lines = [
        `**${fmt(c.createdAt)} · ${who(c.author)}${c.kind === 'supplement' ? '（补充）' : ''}**`,
        '',
        ...body.split('\n'),
      ];
      for (const a of own) {
        lines.push('', `附件 #${a.no}：${a.description || a.filename}`);
        if (a.mime.startsWith('image/')) lines.push('', `![附件 #${a.no}](${o.attachmentUrl(a)})`);
      }
      return { at: c.createdAt, order: c.id, text: lines.map((l) => (l ? `> ${l}` : '>')).join('\n') };
    }),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order);

  for (const it of items) lines.push(it.text.startsWith('**') ? `- ${it.text}` : it.text, '');
  lines.push('---', `由 ${o.origin ?? 'Ticketerly'} 导出 · ${fmt(new Date().toISOString())}`, '');
  return lines.join('\n');
}

const indent = (s: string) => s;

function eventLine(
  type: string,
  from: string | null | undefined,
  to: string | null | undefined,
  meta: Record<string, unknown> | null | undefined,
  actor: User,
  at: string,
): string {
  const m = (meta ?? {}) as { filename?: string; no?: number; assignee?: string; note?: string };
  const head = `**${fmt(at)} · ${who(actor)}**`;
  switch (type) {
    case 'created': return `${head} 创建了 ticket`;
    case 'status_changed': return `${head} 把状态从「${statusText(from)}」改为「${statusText(to)}」`;
    case 'reopened': return `${head} 重开了 ticket（结束 → 打开）`;
    case 'assigned': return `${head} 指派给 ${m.assignee ?? `#${to}`}`;
    case 'unassigned': return `${head} 取消了指派`;
    case 'attachment_added': return `${head} 上传了附件${m.no ? ` #${m.no}` : ''} ${m.filename ?? ''}`;
    case 'attachment_removed': return `${head} 删除了附件 ${m.filename ?? ''}`;
    case 'title_changed': return `${head} 修改了标题`;
    case 'description_changed': return `${head} 更新了描述`;
    case 'type_changed': return `${head} 把类型改为 ${TYPE_LABEL[(to ?? 'task') as TicketType] ?? to}`;
    case 'priority_changed': return `${head} 把优先级改为 ${PRIORITY_LABEL[(to ?? 'p2') as Priority] ?? to}`;
    case 'labels_changed': return `${head} 更新了标签`;
    default: return `${head} ${type}`;
  }
}

const statusText = (s?: string | null) => (s ? STATUS_LABEL[s as TicketStatus] ?? s : '—');

const headingOf = (t: TicketDetail) => t.title?.trim() || '无标题';

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 独立 HTML：无 JS、内联样式、图片用传入的 URL（真机是分享链接，原型是 data URI） */
export function ticketToHtml(t: TicketDetail, o: RenderOptions): string {
  const md = t.description?.trim();
  const desc = md ? (marked.parse(md, { async: false }) as string) : '<p class="muted">（没有描述）</p>';
  const atts = attachmentTable(t, o);

  const attRows = atts.map((a) => `
      <tr>
        <td class="no">#${a.no}</td>
        <td><a href="${esc(a.url)}">${esc(a.filename)}</a><div class="sub">${esc(a.description)}</div>
        ${a.mime.startsWith('image/') ? `<img class="shot" src="${esc(a.url)}" alt="附件 #${a.no}">` : ''}</td>
        <td class="nowrap">${esc(a.uploader)}<div class="sub">${esc(fmt(a.createdAt))}</div></td>
      </tr>`).join('');

  const timeline = [
    ...t.events
      .filter((e) => e.type !== 'commented' && e.type !== 'supplemented')
      .map((e) => ({
        at: e.createdAt, order: e.id,
        html: `<div class="ev"><span class="t">${esc(fmt(e.createdAt))}</span> ${esc(eventLine(e.type, e.fromValue, e.toValue, e.meta, e.actor, e.createdAt))}</div>`,
      })),
    ...t.comments.map((c) => {
      const own = (c.attachments ?? []).slice().sort((a, b) => a.no - b.no);
      const thumbs = own.map((a) => `<figure><img src="${esc(o.attachmentUrl(a))}" alt="附件 #${a.no}"><figcaption>附件 #${a.no} · ${esc(a.description || a.filename)}</figcaption></figure>`).join('');
      return {
        at: c.createdAt, order: c.id,
        html: `<div class="cm">
          <div class="cm-head"><b>${esc(c.author.nickname)}</b>${c.kind === 'supplement' ? '<span class="badge">补充</span>' : ''}
          <span class="t">${esc(fmt(c.createdAt))}</span></div>
          <div class="body">${marked.parse(c.body || '', { async: false }) as string}</div>
          ${thumbs ? `<div class="figs">${thumbs}</div>` : ''}
        </div>`,
      };
    }),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order).map((x) => x.html).join('\n');

  const meta = metaLines(t, o).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(String(v))}</td></tr>`).join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t.key)} · ${esc(headingOf(t))}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; background: #f5f7fa; color: #0f172a;
    font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  .doc { max-width: 900px; margin: 24px auto; background: #fff; border: 1px solid #e5e7eb;
    border-radius: 12px; padding: 40px 44px 32px; }
  h1 { font-size: 26px; margin: 0 0 6px; line-height: 1.35; }
  .key { font-family: ui-monospace, monospace; color: #2f54eb; font-size: 13px; }
  .badges { margin: 10px 0 18px; }
  .badge { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 999px;
    background: #eef2ff; color: #1d4ed8; margin-left: 6px; }
  .badge.gray { background: #f1f5f9; color: #475569; }
  table.meta { width: 100%; border-collapse: collapse; margin: 0 0 26px; font-size: 13.5px; }
  table.meta th { width: 96px; text-align: left; color: #6b7280; font-weight: 400; padding: 4px 0; }
  table.meta td { padding: 4px 0; }
  h2 { font-size: 16px; margin: 30px 0 12px; padding-bottom: 6px; border-bottom: 1px solid #eef2f7; }
  .md p { margin: 0 0 10px; } .md ul, .md ol { margin: 0 0 10px; padding-left: 22px; }
  .md code { background: #f1f5f9; border-radius: 4px; padding: 1px 5px; font-size: 12.5px; }
  .md pre { background: #0f172a; color: #e2e8f0; padding: 12px 14px; border-radius: 8px; overflow: auto; }
  .md pre code { background: transparent; padding: 0; }
  .md blockquote { margin: 0 0 10px; padding: 6px 12px; border-left: 3px solid #cbd5e1; color: #475569; background: #f8fafc; }
  .md img { max-width: 100%; border-radius: 8px; }
  table.atts { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  table.atts th { text-align: left; color: #6b7280; font-weight: 500; border-bottom: 1px solid #eef2f7; padding: 6px 8px; }
  table.atts td { border-bottom: 1px solid #f1f5f9; padding: 10px 8px; vertical-align: top; }
  table.atts td.no { width: 52px; font-family: ui-monospace, monospace; color: #2f54eb; }
  .sub { color: #6b7280; font-size: 12.5px; margin-top: 2px; }
  .shot { display: block; max-width: 420px; width: 100%; margin-top: 8px; border: 1px solid #eef2f7; border-radius: 8px; }
  .nowrap { white-space: nowrap; }
  .ev { font-size: 13px; color: #475569; padding: 6px 0; border-bottom: 1px dashed #f1f5f9; }
  .ev .t, .cm-head .t { color: #94a3b8; font-size: 12px; margin-right: 8px; }
  .cm { border: 1px solid #eef2f7; border-radius: 10px; padding: 12px 14px; margin: 12px 0; }
  .cm-head { font-size: 13px; margin-bottom: 6px; }
  .cm .body .md p:last-child { margin-bottom: 0; }
  .figs { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 10px; }
  .figs figure { margin: 0; max-width: 320px; }
  .figs img { width: 100%; border: 1px solid #eef2f7; border-radius: 8px; }
  .figs figcaption { color: #6b7280; font-size: 12px; margin-top: 4px; }
  .foot { color: #94a3b8; font-size: 12px; margin-top: 28px; border-top: 1px solid #f1f5f9; padding-top: 12px; }
  @media print {
    body { background: #fff; }
    .doc { border: 0; border-radius: 0; margin: 0; max-width: none; padding: 0; }
    .shot, .figs img { break-inside: avoid; }
  }
</style>
</head>
<body>
<article class="doc">
  <div class="key">${esc(t.key)}</div>
  <h1>${esc(headingOf(t))}</h1>
  <div class="badges">
    <span class="badge">${esc(TYPE_LABEL[t.type])}</span>
    <span class="badge">${esc(STATUS_LABEL[t.status])}</span>
    <span class="badge">${esc(PRIORITY_LABEL[t.priority])}</span>
    ${t.labels.map((l) => `<span class="badge gray">${esc(l.name)}</span>`).join('')}
  </div>

  <table class="meta">${meta}</table>

  <h2>描述</h2>
  <div class="md">${desc}</div>

  <h2>附件（${atts.length}）</h2>
  ${atts.length ? `<table class="atts"><thead><tr><th>编号</th><th>文件 / 描述</th><th>上传</th></tr></thead><tbody>${attRows}</tbody></table>`
    : '<p class="sub">（没有附件）</p>'}

  <h2>时间线</h2>
  ${timeline || '<p class="sub">（没有记录）</p>'}

  <div class="foot">由 ${esc(o.origin ?? 'Ticketerly')} 导出 · ${esc(fmt(new Date().toISOString()))}${o.pageUrl ? ` · ${esc(o.pageUrl)}` : ''}</div>
</article>
</body>
</html>`;
}

/** 按编号找附件（正文里写「附件 3」时用） */
export function findAttachment(t: TicketDetail, no: number): Attachment | undefined {
  return t.attachments.find((a) => a.no === no);
}
