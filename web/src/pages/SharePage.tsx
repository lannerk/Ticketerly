import { useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { ArrowLeftOutlined, CopyOutlined, DownloadOutlined, LinkOutlined, PrinterOutlined } from '@ant-design/icons';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { copyText } from '../share/clipboard';
import type { TicketDetail } from '../types';
import { buildHtml, buildMarkdown, download, htmlFilename, isMock, mdFilename, shareHtmlUrl, shareMdUrl } from '../share/export';

/** 公开预览页：渲染的正是导出的那份独立 HTML（所见即 AI 所得） */
export default function SharePage() {
  const { keyOrId } = useParams();
  const { message } = AntApp.useApp();
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!keyOrId) return;
    api.getTicket(keyOrId).then(setTicket).catch((e) => setError((e as Error).message));
  }, [keyOrId]);

  const html = useMemo(() => (ticket ? buildHtml(ticket) : ''), [ticket]);
  const md = useMemo(() => (ticket ? buildMarkdown(ticket) : ''), [ticket]);

  if (error) {
    return <div className="share-error"><Typography.Title level={3}>{error}</Typography.Title><Link to="/">回首页</Link></div>;
  }
  if (!ticket) return <div className="boot-loading"><Spin size="large" /></div>;

  const copy = (text: string, what: string) => {
    copyText(text).then((ok) => ok ? message.success(`已复制${what}`) : message.error('复制失败，请手动选中复制'));
  };

  return (
    <div className="share-shell">
      <div className="share-toolbar">
        <Space>
          <Link to={`/t/${ticket.key}`}><Button icon={<ArrowLeftOutlined />} size="small">回到 ticket</Button></Link>
          <span className="mono share-key">{ticket.key}</span>
          <Tag color={isMock ? 'orange' : 'green'}>{isMock ? '原型 · 内联图片' : '独立 HTML'}</Tag>
        </Space>
        <Space wrap>
          <Button size="small" icon={<PrinterOutlined />} onClick={() => window.print()}>打印 / 存 PDF</Button>
          <Button size="small" icon={<DownloadOutlined />} onClick={() => download(mdFilename(ticket), md, 'text/markdown')}>下载 .md</Button>
          <Button size="small" icon={<DownloadOutlined />} onClick={() => download(htmlFilename(ticket), html, 'text/html')}>下载 .html</Button>
          <Tooltip title="贴进任意 AI 对话框，它能读到完整内容">
            <Button size="small" icon={<CopyOutlined />} onClick={() => copy(md, ' Markdown 内容')}>复制全文</Button>
          </Tooltip>
          {!isMock && ticket.shareToken && (
            <>
              <Button size="small" icon={<LinkOutlined />} onClick={() => copy(shareMdUrl(ticket), '在线 Markdown 地址')}>复制 MD 地址</Button>
              <Button size="small" icon={<LinkOutlined />} onClick={() => copy(shareHtmlUrl(ticket), '在线 HTML 地址')}>复制 HTML 地址</Button>
            </>
          )}
        </Space>
      </div>
      <iframe className="share-frame" title={`${ticket.key} 导出预览`} srcDoc={html} />
    </div>
  );
}
