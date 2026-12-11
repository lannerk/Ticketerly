import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntApp, Alert, Avatar, Breadcrumb, Button, Card, Col, Divider, Dropdown, Empty, Form, Image, Input, List, Modal,
  Popconfirm, Row, Segmented, Select, Skeleton, Space, Tag, Timeline, Tooltip, Typography, Upload,
} from 'antd';
import {
  ArrowRightOutlined, CheckCircleOutlined, ClockCircleOutlined, CloseOutlined, CommentOutlined, CopyOutlined,
  DeleteOutlined, DownloadOutlined, EditOutlined, FileOutlined, FileImageOutlined, LinkOutlined, PaperClipOutlined,
  PlusOutlined, ReloadOutlined, RobotOutlined, ShareAltOutlined, UploadOutlined, UserOutlined,
} from '@ant-design/icons';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { copyText } from '../share/clipboard';
import { useAuth } from '../auth';
import {
  fileSize, fmt, fromNow, Markdown, PRIORITY_META, StatusTag, TYPE_META, UserChip,
} from '../components/common';
import type { Priority, TicketDetail, TicketEvent, TicketStatus, TicketType, User } from '../types';
import { buildHtml, buildMarkdown, download, htmlFilename, isMock, mdFilename } from '../share/export';

const EVENT_DOT: Record<string, React.ReactNode> = {
  created: <CheckCircleOutlined style={{ color: '#16a34a' }} />,
  status_changed: <ArrowRightOutlined style={{ color: '#f59e0b' }} />,
  reopened: <ReloadOutlined style={{ color: '#dc2626' }} />,
  assigned: <UserOutlined style={{ color: '#2f54eb' }} />,
  unassigned: <UserOutlined style={{ color: '#94a3b8' }} />,
  attachment_added: <PaperClipOutlined style={{ color: '#0ea5e9' }} />,
  attachment_removed: <DeleteOutlined style={{ color: '#94a3b8' }} />,
  commented: <CommentOutlined style={{ color: '#64748b' }} />,
  supplemented: <EditOutlined style={{ color: '#0ea5e9' }} />,
};

function EventText({ e }: { e: TicketEvent }) {
  const toId = e.toValue ? Number(e.toValue) : null;
  switch (e.type) {
    case 'created': return <>创建了 ticket</>;
    case 'status_changed':
      return <>把状态从 <b>{e.fromValue ? STATUS_LABEL[e.fromValue] : '—'}</b> 改为 <b>{STATUS_LABEL[e.toValue ?? ''] ?? e.toValue}</b></>;
    case 'reopened': return <>重开了 ticket（结束 → 打开）</>;
    case 'assigned': return <>指派给 <b>{(e.meta as { assignee?: string } | null)?.assignee ?? `#${toId}`}</b></>;
    case 'unassigned': return <>取消了指派</>;
    case 'attachment_added': {
      const m = e.meta as { filename?: string; no?: number } | null;
      return <>上传了附件 {m?.no ? <b>#{m.no}</b> : null} <b>{m?.filename}</b></>;
    }
    case 'attachment_removed': return <>删除了附件 <b>{(e.meta as { filename?: string } | null)?.filename}</b></>;
    case 'title_changed': return <>改了标题</>;
    case 'description_changed': return <>更新了描述</>;
    case 'type_changed': return <>把类型改为 <b>{TYPE_META[(e.toValue ?? 'task') as TicketType]?.label}</b></>;
    case 'priority_changed': return <>把优先级改为 <b>{PRIORITY_META[(e.toValue ?? 'p2') as Priority]?.label}</b></>;
    case 'labels_changed': return <>更新了标签</>;
    case 'deleted': return <>删除了 ticket（软删除，可恢复）</>;
    case 'restored': return <>恢复了 ticket</>;
    default: return <>{e.type}</>;
  }
}

const STATUS_LABEL: Record<string, string> = { open: '打开', in_progress: '处理中', done: '结束' };

export default function TicketDetailPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { user } = useAuth();
  const { message } = AntApp.useApp();

  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<'comment' | 'supplement'>('comment');
  const [posting, setPosting] = useState(false);

  const [pendingTo, setPendingTo] = useState<TicketStatus | null>(null);
  const [note, setNote] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editForm] = Form.useForm();
  const [pending, setPending] = useState<{ id: string; file: File; description: string; url: string }[]>([]);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [editAtt, setEditAtt] = useState<{ id: number; description: string } | null>(null);
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploading, setUploading] = useState(false);

  const load = useCallback(() => {
    if (!id) return;
    setLoading(true);
    api.getTicket(id)
      .then(setTicket)
      .catch(() => { message.error('Ticket 不存在或无权访问'); nav('/'); })
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.listUsers().then(setUsers).catch(() => undefined); }, []);

  const refresh = (t: TicketDetail) => { setTicket(t); };

  const addPending = useCallback((files: File[]) => {
    const ok = files.filter((f) => {
      if (f.size > 20 * 1024 * 1024) { message.warning(`${f.name} 超过 20MB，已跳过`); return false; }
      return true;
    });
    if (!ok.length) return;
    setPending((list) => [
      ...list,
      ...ok.map((f) => ({
        id: `${f.name}-${f.size}-${Math.random().toString(36).slice(2, 7)}`,
        file: f,
        description: '',
        url: URL.createObjectURL(f),
      })),
    ]);
  }, []);

  const removePending = (id: string) => {
    setPending((list) => {
      const hit = list.find((x) => x.id === id);
      if (hit) URL.revokeObjectURL(hit.url);
      return list.filter((x) => x.id !== id);
    });
  };

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length) {
      e.preventDefault(); // 别把图片塞成 base64 文本
      addPending(files);
    }
  };

  const post = async () => {
    if (!ticket || (!body.trim() && pending.length === 0)) return;
    setPosting(true);
    try {
      refresh(await api.addComment(ticket.id, body.trim(), kind, pending.map((x) => ({ file: x.file, description: x.description || undefined }))));
      pending.forEach((x) => URL.revokeObjectURL(x.url));
      setPending([]);
      setBody('');
      message.success(kind === 'supplement' ? '已补充' : '已评论');
    } catch (e) { message.error((e as Error).message); } finally { setPosting(false); }
  };

  const doTransition = async () => {
    if (!ticket || !pendingTo) return;
    try {
      refresh(await api.transition(ticket.id, pendingTo, note.trim() || undefined));
      message.success(`已改为「${STATUS_LABEL[pendingTo]}」`);
      setPendingTo(null);
      setNote('');
    } catch (e) { message.error((e as Error).message); }
  };

  const saveEdit = async (v: { title: string; description: string }) => {
    if (!ticket) return;
    try {
      refresh(await api.updateTicket(ticket.id, v));
      setEditOpen(false);
      message.success('已保存');
    } catch (e) { message.error((e as Error).message); }
  };

  const doUpload = async () => {
    if (!ticket || !uploadFile) return;
    setUploading(true);
    try {
      refresh(await api.addAttachment(ticket.id, uploadFile, uploadDesc || undefined));
      message.success('附件已上传');
      setUploadFile(null);
      setUploadDesc('');
    } catch (e) { message.error((e as Error).message); } finally { setUploading(false); }
  };

  const timeline = useMemo(() => {
    if (!ticket) return [];
    const items: { at: string; order: number; node: React.ReactNode; dot?: React.ReactNode }[] = [];

    for (const c of ticket.comments) {
      items.push({
        at: c.createdAt,
        order: c.id,
        dot: <CommentOutlined style={{ color: '#94a3b8' }} />,
        node: (
          <div className="tl-comment">
            <div className="tl-comment-head">
              <UserChip user={c.author} size={22} />
              {c.kind === 'supplement' && <Tag color="cyan">补充</Tag>}
              <Tooltip title={fmt(c.createdAt)}><span className="muted small">{fromNow(c.createdAt)}</span></Tooltip>
            </div>
            <div className="tl-comment-body">
              <Markdown>{c.body}</Markdown>
              {!!c.attachments?.length && (
                <div className="comment-atts">
                  {c.attachments.map((a) => (
                    <a key={a.id} className="comment-att" href={a.url} target="_blank" rel="noreferrer" title={a.description || a.filename}>
                      {a.mime.startsWith('image/')
                        ? <img src={a.url} alt={a.description || a.filename} />
                        : <FileOutlined />}
                      <span className="att-no">#{a.no}</span>
                      <span className="att-name">{a.description || a.filename}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        ),
      });
    }
    for (const e of ticket.events) {
      if (e.type === 'commented' || e.type === 'supplemented') continue;
      items.push({
        at: e.createdAt,
        order: e.id,
        dot: EVENT_DOT[e.type],
        node: (
          <div className="tl-event">
            <UserChip user={e.actor} size={18} showName />
            <span className="tl-event-text"><EventText e={e} /></span>
            <Tooltip title={fmt(e.createdAt)}><span className="muted small">{fromNow(e.createdAt)}</span></Tooltip>
            {!!(e.meta as { note?: string } | null)?.note && (
              <div className="tl-note">{(e.meta as { note?: string }).note}</div>
            )}
          </div>
        ),
      });
    }
    items.sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order);
    return items;
  }, [ticket]);

  if (loading || !ticket) {
    return <div className="page"><Card><Skeleton active paragraph={{ rows: 8 }} /></Card></div>;
  }

  const transitions: { to: TicketStatus; label: string; type?: 'primary' | 'default' | 'dashed'; danger?: boolean }[] =
    ticket.status === 'open'
      ? [{ to: 'in_progress', label: '开始处理', type: 'primary' }, { to: 'done', label: '直接结束' }]
      : ticket.status === 'in_progress'
        ? [{ to: 'done', label: '结束', type: 'primary' }, { to: 'open', label: '退回打开' }]
        : [{ to: 'open', label: '重开', danger: true }];

  const isMine = user?.id === ticket.assignee?.id || user?.id === ticket.reporter.id;

  return (
    <div className="page">
      <Breadcrumb
        className="page-crumb"
        items={[
          { title: <Link to="/">项目</Link> },
          { title: <Link to={`/p/${ticket.projectKey}`}>{ticket.project.name}</Link> },
          { title: <span className="mono">{ticket.key}</span> },
        ]}
      />

      <div className="ticket-head">
        <div className="ticket-head-main">
          <div className="ticket-head-tags">
            <span className="mono ticket-key-lg">{ticket.key}</span>
            <StatusTag status={ticket.status} />
            <Tag color={TYPE_META[ticket.type].color}>{TYPE_META[ticket.type].label}</Tag>
            <Tag color={PRIORITY_META[ticket.priority].color}>{PRIORITY_META[ticket.priority].label}</Tag>
            {ticket.reopenCount > 0 && <Tag color="red">重开 {ticket.reopenCount} 次</Tag>}
            {ticket.labels.map((l) => <Tag key={l.id} color={l.color}>{l.name}</Tag>)}
          </div>
          <Typography.Title level={3} className="ticket-title">{ticket.title?.trim() || '无标题'}</Typography.Title>
          <Space split={<Divider type="vertical" />} wrap size={4} className="ticket-meta">
            <span><UserChip user={ticket.reporter} size={18} /> 创建于 {fmt(ticket.createdAt)}</span>
            <span>更新 {fromNow(ticket.lastEventAt)}</span>
            {ticket.closedAt && <span>结束于 {fmt(ticket.closedAt)}</span>}
          </Space>
        </div>
        <Space>
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'page', icon: <LinkOutlined />, label: '复制页面链接' },
                { key: 'md', icon: <LinkOutlined />, label: isMock ? '在线 Markdown 地址（需真 API）' : '复制在线 Markdown 地址', disabled: isMock },
                { key: 'html', icon: <LinkOutlined />, label: isMock ? '在线 HTML 地址（需真 API）' : '复制在线 HTML 地址', disabled: isMock },
                { type: 'divider' },
                { key: 'preview', icon: <ShareAltOutlined />, label: '打开预览（可打印）' },
                { key: 'copy-md', icon: <CopyOutlined />, label: '复制 Markdown 全文（贴给 AI）' },
                { key: 'dl-md', icon: <DownloadOutlined />, label: '下载 .md' },
                { key: 'dl-html', icon: <DownloadOutlined />, label: '下载 .html' },
              ],
              onClick: ({ key: k }) => {
                if (!ticket) return;
                const md = buildMarkdown(ticket);
                if (k === 'page') { copyText(location.href); message.success('链接已复制'); }
                if (k === 'md' || k === 'html') {
                  if (!user) { message.info('登录后才能生成在线分享地址'); return; }
                  api.share(ticket.id).then((r) => copyText(k === 'md' ? r.mdUrl : r.htmlUrl)
                    .then((ok) => message[ok ? 'success' : 'error'](ok ? `在线 ${k === 'md' ? 'Markdown' : 'HTML'} 地址已复制` : '复制失败')))
                    .catch((e) => message.error((e as Error).message));
                }
                if (k === 'preview') window.open('/share/' + ticket.id, '_blank');
                if (k === 'copy-md') { copyText(md); message.success('Markdown 全文已复制'); }
                if (k === 'dl-md') download(mdFilename(ticket), md, 'text/markdown');
                if (k === 'dl-html') download(htmlFilename(ticket), buildHtml(ticket), 'text/html');
              },
            }}
          >
            <Button icon={<ShareAltOutlined />}>分享 / 导出</Button>
          </Dropdown>
          {user && <Button icon={<EditOutlined />} onClick={() => { editForm.setFieldsValue({ title: ticket.title, description: ticket.description }); setEditOpen(true); }}>编辑</Button>}
        </Space>
      </div>

      {!user && (
        <Alert
          style={{ marginBottom: 16 }} type="info" showIcon message="当前是只读浏览"
          description="读 ticket 不需要登录；要评论、流转、上传附件或改属性，先登录。"
          action={<Button size="small" type="primary" onClick={() => nav('/login')}>登录</Button>}
        />
      )}

      <Row gutter={[20, 20]}>
        <Col xs={24} lg={16}>
          <Card className="detail-card" title="描述" extra={<Typography.Text type="secondary" className="small">Markdown</Typography.Text>}>
            {ticket.description ? <Markdown>{ticket.description}</Markdown> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有描述" />}
          </Card>

          <Card className="detail-card" title={<span><ClockCircleOutlined /> 时间线</span>} extra={<Typography.Text type="secondary" className="small">{timeline.length} 条记录</Typography.Text>}>
            <Timeline
              className="ticket-timeline"
              items={timeline.map((it) => ({
                icon: it.dot,
                content: it.node,
              }))}
            />
            <Divider />
            {user ? (
            <div className="composer">
              <div className="composer-head">
                <Segmented
                  size="small"
                  value={kind}
                  onChange={(v) => setKind(v as 'comment' | 'supplement')}
                  options={[
                    { label: '评论', value: 'comment' },
                    { label: '补充说明', value: 'supplement' },
                  ]}
                />
                <Typography.Text type="secondary" className="small">
                  {kind === 'supplement' ? '补充会并入时间线，适合追加复现信息、结论、验收记录' : '评论所有人可见'}
                </Typography.Text>
              </div>
              <Input.TextArea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={4}
                placeholder="写点什么…（支持 Markdown，Ctrl+Enter 提交；截图可直接 Ctrl+V 粘贴成附件）"
                onPaste={onPaste}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) post(); }}
              />
              {pending.length > 0 && (
                <div className="pending-list">
                  {pending.map((x) => (
                    <div className="pending-item" key={x.id}>
                      {x.file.type.startsWith('image/')
                        ? <img className="pending-thumb" src={x.url} alt={x.file.name} />
                        : <span className="pending-file"><FileOutlined /></span>}
                      <div className="pending-meta">
                        <div className="pending-name">
                          {x.file.name} <span className="muted small">{fileSize(x.file.size)}</span>
                        </div>
                        <Input
                          size="small"
                          value={x.description}
                          placeholder="这个附件是什么（写清楚，AI 和同事都靠它理解）"
                          onChange={(e) => setPending((list) => list.map((it) => (it.id === x.id ? { ...it, description: e.target.value } : it)))}
                        />
                      </div>
                      <Button type="text" size="small" icon={<CloseOutlined />} onClick={() => removePending(x.id)} />
                    </div>
                  ))}
                  <div className="muted small pending-hint">
                    提交后按顺序编号，从 <b>附件 #{ticket.attachments.length + 1}</b> 开始；编号不会因为删除而重排。
                  </div>
                </div>
              )}
              <div className="composer-actions">
                <Space>
                  <Upload showUploadList={false} multiple beforeUpload={(f) => { addPending([f]); return false; }}>
                    <Button icon={<UploadOutlined />} size="small">带附件</Button>
                  </Upload>
                  <span className="muted small"><FileImageOutlined /> 或直接 Ctrl+V 粘贴截图</span>
                </Space>
                <Button type="primary" loading={posting} disabled={!body.trim() && pending.length === 0} onClick={post} icon={<CommentOutlined />}>
                  {kind === 'supplement' ? '发布补充' : '发布评论'}
                </Button>
              </div>
            </div>
            ) : (
              <div className="empty-hint" style={{ padding: '12px 0' }}>
                <Button type="link" onClick={() => nav('/login')}>登录后参与评论</Button>
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={8}>
          <Card className="detail-card status-card" title="状态">
            <div className="status-current">
              <StatusTag status={ticket.status} />
              <span className="muted small">
                {ticket.status === 'open' ? '还没人开始处理' : ticket.status === 'in_progress' ? `${ticket.assignee?.nickname ?? '有人'} 正在处理` : '已完成'}
              </span>
            </div>
            <Space direction="vertical" style={{ width: '100%' }} size={8}>
              {user && transitions.map((t) => (
                <Button key={t.to} block type={t.type ?? 'default'} danger={t.danger} onClick={() => setPendingTo(t.to)}>
                  {t.label}
                </Button>
              ))}
              {!user && <Typography.Text type="secondary" className="small">登录后可改变状态</Typography.Text>}
            </Space>
          </Card>

          <Card className="detail-card" title="属性">
            <div className="prop-list">
              <div className="prop">
                <span className="prop-label">类型</span>
                <span>
                  <Select
                    size="small" variant="borderless" value={ticket.type} style={{ width: 110 }} disabled={!user}
                    options={Object.entries(TYPE_META).map(([k, v]) => ({ label: v.label, value: k }))}
                    onChange={(v) => api.updateTicket(ticket.id, { type: v as TicketType }).then(refresh).catch((e) => message.error(e.message))}
                  />
                </span>
              </div>
              <div className="prop">
                <span className="prop-label">优先级</span>
                <span>
                  <Select
                    size="small" variant="borderless" value={ticket.priority} style={{ width: 110 }} disabled={!user}
                    options={Object.entries(PRIORITY_META).map(([k, v]) => ({ label: v.label, value: k }))}
                    onChange={(v) => api.updateTicket(ticket.id, { priority: v as Priority }).then(refresh).catch((e) => message.error(e.message))}
                  />
                </span>
              </div>
              <div className="prop">
                <span className="prop-label">执行者</span>
                <Select
                  size="small" variant="borderless" style={{ width: 170 }} allowClear disabled={!user}
                  value={ticket.assignee?.id ?? undefined} placeholder="未分配"
                  onChange={(v) => api.assign(ticket.id, (v as number) ?? null).then(refresh).catch((e) => message.error(e.message))}
                  options={users.map((u) => ({ label: `${u.kind === 'agent' ? '[AI] ' : ''}${u.nickname}`, value: u.id }))}
                  showSearch optionFilterProp="label"
                />
              </div>
              <div className="prop">
                <span className="prop-label">创建者</span>
                <span><UserChip user={ticket.reporter} size={20} /></span>
              </div>
              <div className="prop">
                <span className="prop-label">创建时间</span>
                <span className="prop-value">{fmt(ticket.createdAt)}</span>
              </div>
              <div className="prop">
                <span className="prop-label">最后更新</span>
                <span className="prop-value">{fmt(ticket.lastEventAt)}</span>
              </div>
              {ticket.closedAt && (
                <div className="prop"><span className="prop-label">结束时间</span><span className="prop-value">{fmt(ticket.closedAt)}</span></div>
              )}
              <div className="prop">
                <span className="prop-label">重开次数</span>
                <span className="prop-value">{ticket.reopenCount}</span>
              </div>
              <div className="prop">
                <span className="prop-label">关注者</span>
                <span><Avatar.Group size={22}>{ticket.watchers.map((w) => <Tooltip key={w.id} title={w.nickname}><Avatar style={{ background: w.kind === 'agent' ? '#7c3aed' : '#2f54eb' }}>{w.kind === 'agent' ? <RobotOutlined /> : w.nickname.slice(0, 1)}</Avatar></Tooltip>)}</Avatar.Group></span>
              </div>
            </div>
          </Card>

          <Card
            className="detail-card"
            title={<span><PaperClipOutlined /> 附件 {ticket.attachments.length > 0 && <Tag>{ticket.attachments.length}</Tag>}</span>}
            extra={user ? <Upload showUploadList={false} beforeUpload={(f) => { setUploadFile(f); return false; }}><Button size="small" type="link" icon={<PlusOutlined />}>添加</Button></Upload> : undefined}
          >
            {ticket.attachments.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有附件" />
            ) : (
              <List
                className="attachment-list"
                dataSource={ticket.attachments}
                renderItem={(a) => (
                  <List.Item
                    actions={user ? [
                      <Button key="edit" size="small" type="text" icon={<EditOutlined />} onClick={() => setEditAtt({ id: a.id, description: a.description ?? '' })} />,
                      <Popconfirm key="del" title="删除这个附件？" onConfirm={() => api.deleteAttachment(a.id).then(refresh).catch((e) => message.error(e.message))}>
                        <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                      </Popconfirm>,
                    ] : undefined}
                  >
                    <List.Item.Meta
                      avatar={a.mime.startsWith('image/')
                        ? <Image src={a.url} width={56} height={38} style={{ objectFit: 'cover', borderRadius: 6 }} />
                        : <Avatar shape="square" size={38} icon={<FileOutlined />} />}
                      title={<a href={a.url} target="_blank" rel="noreferrer"><span className="att-no">#{a.no}</span> {a.filename}</a>}
                      description={(
                        <div className="attachment-desc">
                          <span>{a.description || '（无描述，点铅笔补）'}</span>
                          <span className="muted small">{fileSize(a.size)} · {a.uploader.nickname} · {fromNow(a.createdAt)}</span>
                        </div>
                      )}
                    />
                  </List.Item>
                )}
              />
            )}
            {isMine && (
              <Typography.Text type="secondary" className="small">
                单个附件 ≤ 20MB，支持图片 / PDF / 文本 / 压缩包；截图直接在时间线里预览。
              </Typography.Text>
            )}
          </Card>
        </Col>
      </Row>

      <Modal
        title={pendingTo ? `改为「${STATUS_LABEL[pendingTo]}」` : ''}
        open={!!pendingTo}
        onCancel={() => { setPendingTo(null); setNote(''); }}
        onOk={doTransition}
        okText="确认"
      >
        <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
          状态变化会记进时间线。可以顺手写一句说明（会作为评论一起留下）。
        </Typography.Paragraph>
        <Input.TextArea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选：为什么改状态 / 验收结论" />
      </Modal>

      <Modal title="编辑 Ticket" open={editOpen} onCancel={() => setEditOpen(false)} onOk={() => editForm.submit()} okText="保存" width={720}>
        <Form form={editForm} layout="vertical" onFinish={saveEdit} requiredMark={false}>
          <Form.Item name="title" label="标题" extra="可留空；列表会显示描述开头。" rules={[{ max: 200 }]}>
            <Input maxLength={200} showCount />
          </Form.Item>
          <Form.Item name="description" label="描述（Markdown）">
            <Input.TextArea rows={12} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="附件描述"
        open={!!editAtt}
        onCancel={() => setEditAtt(null)}
        onOk={async () => {
          if (!ticket || !editAtt) return;
          try {
            refresh(await api.updateAttachment(editAtt.id, editAtt.description));
            setEditAtt(null);
            message.success('描述已更新');
          } catch (e) { message.error((e as Error).message); }
        }}
        okText="保存"
      >
        <Typography.Paragraph type="secondary" className="small">
          写清楚这张图/这个文件是什么。AI 引用时会用「附件 #n + 描述」，没有描述它就只能说不清楚。
        </Typography.Paragraph>
        <Input
          value={editAtt?.description ?? ''}
          onChange={(e) => setEditAtt((v) => (v ? { ...v, description: e.target.value } : v))}
          placeholder="例如：附件 2：暗色主题下按钮对比图"
        />
      </Modal>

      <Modal
        title="上传附件"
        open={!!uploadFile}
        onCancel={() => { setUploadFile(null); setUploadDesc(''); }}
        onOk={doUpload}
        confirmLoading={uploading}
        okText="上传"
      >
        <Typography.Paragraph className="small">
          文件：<b>{uploadFile?.name}</b>（{uploadFile ? fileSize(uploadFile.size) : ''}）
        </Typography.Paragraph>
        <Input placeholder="给附件写个描述（可选，便于别人和 AI 理解）" value={uploadDesc} onChange={(e) => setUploadDesc(e.target.value)} />
      </Modal>
    </div>
  );
}
