import { useEffect, useState } from 'react';
import { App as AntApp, Button, Space, Spin, Typography } from 'antd';
import { CopyOutlined, DownloadOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { Markdown } from '../components/common';
import { apiBase, installSnippet } from '../share/identity';
import { copyText } from '../share/clipboard';

/** 公开的安装指引页：内容就是 /ai-setup.md（同一份，AI 与人看的一样） */
export default function AiSetupPage() {
  const { message } = AntApp.useApp();
  const [md, setMd] = useState('');

  useEffect(() => {
    fetch('/ai-setup.md').then((r) => r.text()).then(setMd).catch(() => setMd('读取指引失败，请直接访问 /ai-setup.md'));
  }, []);

  const copy = (text: string, what: string) => {
    copyText(text).then((ok) => ok ? message.success(`已复制${what}`) : message.error('复制失败，请手动选中复制'));
  };

  return (
    <div className="doc-shell">
      <div className="doc-toolbar">
        <Space>
          <Link to="/">回 Ticketerly</Link>
          <span className="muted small">API：{apiBase()}</span>
        </Space>
        <Space>
          <Button size="small" icon={<CopyOutlined />} onClick={() => copy(installSnippet(), '安装指令')}>复制安装指令</Button>
          <Button size="small" icon={<DownloadOutlined />} onClick={() => window.open('/ai-setup.md', '_blank')}>原始 Markdown</Button>
        </Space>
      </div>
      <article className="doc-body">
        {md ? <Markdown>{md}</Markdown> : <Spin />}
      </article>
    </div>
  );
}
