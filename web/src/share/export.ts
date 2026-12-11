// 分享/导出：把 ticket 变成可给 AI 读、给人打印的文档
import type { Attachment, TicketDetail } from '../types';
import { ticketToHtml, ticketToMarkdown } from './render';

export const isMock = (import.meta.env.VITE_API_MODE as string | undefined) !== 'real';

/** 真 API：附件走分享令牌（免登录）；原型：附件本身就是 data URI */
export function attachmentUrlFor(t: TicketDetail): (a: Attachment) => string {
  if (isMock || !t.shareToken) return (a) => a.url;
  return (a) => `${location.origin}/api/s/${t.shareToken}/a/${a.no}`;
}

export function renderOptions(t: TicketDetail) {
  return {
    attachmentUrl: attachmentUrlFor(t),
    pageUrl: `${location.origin}/t/${t.key}`,
    origin: location.host,
  };
}

export const shareMdUrl = (t: TicketDetail) => (t.shareToken ? `${location.origin}/api/s/${t.shareToken}.md` : '');
export const shareHtmlUrl = (t: TicketDetail) => (t.shareToken ? `${location.origin}/api/s/${t.shareToken}.html` : '');
export const sharePreviewUrl = (t: TicketDetail) => `${location.origin}/share/${t.id}`;

export function buildMarkdown(t: TicketDetail) {
  return ticketToMarkdown(t, renderOptions(t));
}

export function buildHtml(t: TicketDetail) {
  return ticketToHtml(t, renderOptions(t));
}

export function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const mdFilename = (t: TicketDetail) => `${t.key}-${t.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)}.md`;
export const htmlFilename = (t: TicketDetail) => `${t.key}-${t.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)}.html`;
