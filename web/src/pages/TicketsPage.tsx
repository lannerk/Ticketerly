import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntApp, Button, Card, Drawer, Empty, Form, Input, Modal, Segmented, Select, Space, Spin, Switch, Tag, Typography, Upload,
} from 'antd';
import { CloseOutlined, FileImageOutlined, FileOutlined, FilterOutlined, PlusOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import TicketTable from '../components/TicketTable';
import { fileSize, PRIORITY_META, TYPE_META, UserChip } from '../components/common';
import type { Page, Priority, Project, Ticket, TicketQuery, TicketStatus, TicketType, User } from '../types';

const STATUS_OPTIONS: { label: string; value: TicketStatus | '' }[] = [
  { label: '全部', value: '' },
  { label: '打开', value: 'open' },
  { label: '处理中', value: 'in_progress' },
  { label: '结束', value: 'done' },
  { label: '已删除', value: 'deleted' },
];

export default function TicketsPage() {
  const { key } = useParams();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const { message } = AntApp.useApp();
  const { user } = useAuth();

  const [project, setProject] = useState<Project | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [labels, setLabels] = useState<string[]>([]);
  const [data, setData] = useState<Page<Ticket>>({ items: [], total: 0, page: 1, pageSize: 20 });
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState(sp.get('q') ?? '');
  const [status, setStatus] = useState<TicketStatus | ''>((sp.get('status') as TicketStatus) || '');
  const [type, setType] = useState<TicketType | ''>('');
  const [priority, setPriority] = useState<Priority | ''>('');
  const [assignee, setAssignee] = useState<TicketQuery['assignee']>('all');
  const [label, setLabel] = useState('');
  const [hasAttachment, setHasAttachment] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [advanced, setAdvanced] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  const [pickedProject, setPickedProject] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<{ id: string; file: File; description: string; url: string }[]>([]);
  const [form] = Form.useForm();

  useEffect(() => {
    if (key) api.getProject(key).then(setProject).catch(() => nav('/'));
    else setProject(null);
    api.listProjects().then(setProjects).catch(() => undefined);
    api.listUsers().then(setUsers).catch(() => undefined);
  }, [key]);

  const load = useCallback(() => {
    setLoading(true);
    const query: TicketQuery = {
      projectKey: key, q: q || undefined, status: status || undefined, type: type || undefined,
      priority: priority || undefined, assignee, label: label || undefined,
      hasAttachment: hasAttachment || undefined, page, pageSize,
    };
    api.listTickets(query)
      .then((r) => {
        setData(r);
        setLabels((prev) => Array.from(new Set([...prev, ...r.items.flatMap((t) => t.labels.map((l) => l.name))])));
      })
      .catch((e) => message.error(e.message))
      .finally(() => setLoading(false));
  }, [key, q, status, type, priority, assignee, label, hasAttachment, page, pageSize]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const next = new URLSearchParams(sp);
    if (q) next.set('q', q); else next.delete('q');
    if (status) next.set('status', status); else next.delete('status');
    setSp(next, { replace: true });
  }, [q, status]);

  const addPending = (files: File[]) => {
    const ok = files.filter((f) => {
      if (f.size > 20 * 1024 * 1024) { message.warning(`${f.name} 超过 20MB，已跳过`); return false; }
      return true;
    });
    if (!ok.length) return;
    setPending((list) => [...list, ...ok.map((f) => ({
      id: `${f.name}-${f.size}-${Math.random().toString(36).slice(2, 7)}`,
      file: f, description: '', url: URL.createObjectURL(f),
    }))]);
  };

  const removePending = (id: string) => setPending((list) => {
    const hit = list.find((x) => x.id === id);
    if (hit) URL.revokeObjectURL(hit.url);
    return list.filter((x) => x.id !== id);
  });

  const openCreate = () => {
    if (!user) { message.info('登录后才能新建 ticket'); return; }
    if (key) { setCreateOpen(true); return; }
    setPickedProject(undefined);
    setPickOpen(true);
  };

  const onCreate = async (v: {
    type: TicketType; title?: string; description?: string; priority: Priority; assigneeId?: number;
  }) => {
    const projectKey = key ?? pickedProject;
    if (!projectKey) { message.warning('先选一个项目'); return; }
    setCreating(true);
    try {
      const t = await api.createTicket({ projectKey, ...v });
      // 先建 ticket 再传附件（附件编号由服务端按顺序发）
      let latest = t;
      for (const x of pending) {
        latest = await api.addAttachment(t.id, x.file, x.description || undefined);
      }
      message.success(`已创建 ${t.key}${pending.length ? ` · ${pending.length} 个附件` : ''}`);
      pending.forEach((x) => URL.revokeObjectURL(x.url));
      setPending([]);
      setCreateOpen(false);
      form.resetFields();
      nav(`/t/${latest.key}`);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const countHint = useMemo(() => {
    if (!project) return null;
    return (
      <Space size={16} className="count-hint">
        <span><b>{project.counts.open}</b> 打开</span>
        <span><b>{project.counts.in_progress}</b> 处理中</span>
        <span><b>{project.counts.done}</b> 结束</span>
      </Space>
    );
  }, [project]);

  const assigneeOptions = [
    { label: '全部执行者', value: 'all' },
    { label: '分配给我', value: 'me' },
    { label: '未分配', value: 'unassigned' },
    ...users.map((u) => ({ label: `${u.kind === 'agent' ? '[AI] ' : ''}${u.nickname}`, value: u.id })),
  ];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {project ? (<><span className="mono project-key-inline">{project.key}</span> {project.name}</>) : '全部 Ticket'}
          </Typography.Title>
          <div className="page-head-sub">
            {project ? <Typography.Text type="secondary">{project.description}</Typography.Text> : <Typography.Text type="secondary">跨项目查看，可按项目编号搜索</Typography.Text>}
            {countHint}
          </div>
        </div>
        <div className="page-head-actions">
          {project && <Button icon={<FilterOutlined />} onClick={() => setAdvanced((v) => !v)}>{advanced ? '收起筛选' : '高级筛选'}</Button>}
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate} disabled={!user}>{user ? '新建 Ticket' : '登录后新建'}</Button>
        </div>
      </div>

      <Card className="filter-card" size="small">
        <div className="filter-row">
          <Segmented
            options={STATUS_OPTIONS.filter((o) => user || o.value !== 'deleted').map((o) => ({ label: o.label, value: o.value }))}
            value={status}
            onChange={(v) => { setStatus(v as TicketStatus | ''); setPage(1); }}
          />
          <Select
            allowClear placeholder="类型" style={{ width: 110 }} value={type || undefined}
            options={Object.entries(TYPE_META).map(([k, v]) => ({ label: v.label, value: k }))}
            onChange={(v) => { setType((v as TicketType) ?? ''); setPage(1); }}
          />
          <Select
            allowClear placeholder="优先级" style={{ width: 120 }} value={priority || undefined}
            options={Object.entries(PRIORITY_META).map(([k, v]) => ({ label: v.label, value: k }))}
            onChange={(v) => { setPriority((v as Priority) ?? ''); setPage(1); }}
          />
          <Select
            style={{ width: 160 }} value={assignee} options={assigneeOptions}
            onChange={(v) => { setAssignee(v as TicketQuery['assignee']); setPage(1); }}
          />
          <Input.Search
            allowClear placeholder="搜索编号 / 标题 / 描述 / 评论" style={{ width: 260 }}
            defaultValue={q} onSearch={(v) => { setQ(v.trim()); setPage(1); }}
          />
          <Button icon={<ReloadOutlined />} onClick={load} />
        </div>
        {advanced && (
          <div className="filter-row advanced">
            <Select
              allowClear placeholder="标签" style={{ width: 140 }} value={label || undefined}
              options={labels.map((l) => ({ label: l, value: l }))}
              onChange={(v) => { setLabel(v ?? ''); setPage(1); }}
            />
            <Space>
              <Switch size="small" checked={hasAttachment} onChange={(v) => { setHasAttachment(v); setPage(1); }} />
              <span className="muted">只看有附件</span>
            </Space>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              关键字会同时匹配评论内容；状态与类型可叠加。
            </Typography.Text>
          </div>
        )}
      </Card>

      <Card className="table-card" size="small">
        {loading && data.items.length === 0 ? (
          <div style={{ padding: 60, textAlign: 'center' }}><Spin /></div>
        ) : data.items.length === 0 ? (
          <Empty description="没有符合条件的 ticket" style={{ padding: 40 }}>
            {user && <Button type="primary" onClick={openCreate}>提一个</Button>}
          </Empty>
        ) : (
          <TicketTable
            items={data.items}
            loading={loading}
            total={data.total}
            page={page}
            pageSize={pageSize}
            showProject={!key}
            onDelete={user ? async (t) => { try { await api.deleteTicket(t.id); message.success(`已删除 ${t.key}`); load(); } catch (e) { message.error((e as Error).message); } } : undefined}
            onRestore={user ? async (t) => { try { await api.restoreTicket(t.id); message.success(`已恢复 ${t.key}`); load(); } catch (e) { message.error((e as Error).message); } } : undefined}
            onPageChange={(p, ps) => { setPage(p); setPageSize(ps); }}
          />
        )}
      </Card>

      <Modal
        title="新建 Ticket：先选项目"
        open={pickOpen}
        onCancel={() => setPickOpen(false)}
        okText="下一步"
        okButtonProps={{ disabled: !pickedProject }}
        onOk={() => { setPickOpen(false); setCreateOpen(true); }}
      >
        <Typography.Paragraph type="secondary" className="small">
          全部 Ticket 是跨项目视图；创建要落到某个项目里，编号也按项目分配。
        </Typography.Paragraph>
        <Select
          style={{ width: '100%' }} showSearch placeholder="选项目"
          value={pickedProject} onChange={setPickedProject}
          optionFilterProp="label"
          options={projects.map((p) => ({ label: `${p.key} · ${p.name}`, value: p.key }))}
        />
      </Modal>

      <Drawer
        title={project ? `新建 Ticket · ${project.key}` : `新建 Ticket · ${pickedProject ?? ''}`}
        open={createOpen}
        width={620}
        onClose={() => setCreateOpen(false)}
        extra={<Button type="primary" loading={creating} onClick={() => form.submit()}>创建</Button>}
      >
        <Form form={form} layout="vertical" onFinish={onCreate} initialValues={{ type: 'bug', priority: 'p2' }} requiredMark={false}>
          <Form.Item name="type" label="类型" rules={[{ required: true }]}>
            <Segmented
              options={Object.entries(TYPE_META).map(([k, v]) => ({ label: <span>{v.icon} {v.label}</span>, value: k }))}
            />
          </Form.Item>
          <Form.Item name="title" label="标题" extra="可以不填；不填时列表会显示描述开头。" rules={[{ max: 200 }]}>
            <Input placeholder="例如：登录页在暗色主题下按钮文字看不清" showCount maxLength={200} />
          </Form.Item>
          <Form.Item name="description" label="描述（支持 Markdown）" extra="写清复现步骤、期望结果、相关文件或链接，AI 才能直接接手。截图可直接 Ctrl+V 粘贴。">
            <Input.TextArea
              rows={8}
              placeholder={'**现象**\n\n**复现**\n1. …\n\n**期望**\n…'}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData?.files ?? []);
                if (files.length) { e.preventDefault(); addPending(files); }
              }}
            />
          </Form.Item>
          <Form.Item label={<span>附件 <Typography.Text type="secondary">（可选，可多张，每张可写描述）</Typography.Text></span>}>
            <div className="pending-list drawer">
              {pending.map((x) => (
                <div className="pending-item" key={x.id}>
                  {x.file.type.startsWith('image/')
                    ? <img className="pending-thumb" src={x.url} alt={x.file.name} />
                    : <span className="pending-file"><FileOutlined /></span>}
                  <div className="pending-meta">
                    <div className="pending-name">{x.file.name} <span className="muted small">{fileSize(x.file.size)}</span></div>
                    <Input
                      size="small"
                      value={x.description}
                      placeholder="这个附件是什么（例如：复现截图、控制台报错、对比图）"
                      onChange={(e) => setPending((list) => list.map((it) => (it.id === x.id ? { ...it, description: e.target.value } : it)))}
                    />
                  </div>
                  <Button type="text" size="small" icon={<CloseOutlined />} onClick={() => removePending(x.id)} />
                </div>
              ))}
              <Space>
                <Upload showUploadList={false} multiple beforeUpload={(f) => { addPending([f]); return false; }}>
                  <Button size="small" icon={<UploadOutlined />}>选择文件</Button>
                </Upload>
                <span className="muted small"><FileImageOutlined /> 直接 Ctrl+V 粘贴截图</span>
              </Space>
            </div>
          </Form.Item>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="priority" label="优先级" style={{ flex: 1 }}>
              <Select options={Object.entries(PRIORITY_META).map(([k, v]) => ({ label: v.label, value: k }))} />
            </Form.Item>
            <Form.Item name="assigneeId" label="执行者（可选）" style={{ flex: 1 }}>
              <Select
                allowClear placeholder="先不指派"
                options={users.map((u) => ({
                  label: <span><UserChip user={u} size={18} /></span>,
                  value: u.id,
                }))}
                showSearch optionFilterProp="label"
              />
            </Form.Item>
          </Space>
          <Typography.Paragraph type="secondary" style={{ fontSize: 13, marginTop: 8 }}>
            创建后可以在详情页补充描述、上传截图、指派执行者并流转状态；所有动作都会进 timeline。
          </Typography.Paragraph>
        </Form>
      </Drawer>

      <div className="page-foot-note">
        <Typography.Text type="secondary">
          编号由项目内序号自动生成（{project?.key ?? 'KEY'}-1、-2、-3…），创建者与执行者都能补充说明，所有动作进 timeline。
        </Typography.Text>
      </div>
    </div>
  );
}
