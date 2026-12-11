import { useEffect, useState } from 'react';
import {
  Alert, App as AntApp, Button, Card, Col, Form, Input, Modal, Row, Select, Space, Table, Tag, Typography,
} from 'antd';
import {
  CheckCircleOutlined, CopyOutlined, KeyOutlined, LinkOutlined, PlusOutlined, ReloadOutlined, RobotOutlined,
} from '@ant-design/icons';
import { api } from '../api';
import { copyText } from '../share/clipboard';
import { fromNow } from '../components/common';
import { apiBase, identitySnippet, installSnippet, setupUrl } from '../share/identity';
import type { AgentIdentity, Project } from '../types';

const SEATS = [
  { value: 'developer', label: '开发席（developer）', desc: '看：分给我的 bug/task；可改状态、补充、传附件' },
  { value: 'reviewer', label: '审查席（reviewer）', desc: '看：待复测 / 待审；可评论、流转' },
  { value: 'supervisor', label: '监督席（supervisor）', desc: '看：idea 与全项目概览；默认只评论不改状态' },
  { value: 'maintainer', label: '维护席（maintainer）', desc: '看：项目设置与规范类 ticket；只读为主' },
  { value: 'custom', label: '自定义席位', desc: '自己填一个 seat_key，权限按项目默认档' },
];

export default function AgentsPage() {
  const { message, modal } = AntApp.useApp();
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectKey, setProjectKey] = useState<string>();
  const [agents, setAgents] = useState<AgentIdentity[]>([]);
  const [freshTokens, setFreshTokens] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<{ seat: string; token: string; displayName: string } | null>(null);
  const [form] = Form.useForm();

  const project = projects.find((p) => p.key === projectKey);
  // 按「项目:席位」记明文，轮换后 id 可能变，席位不会变
  const tokenKey = (seatKey: string) => `${projectKey}:${seatKey}`;

  useEffect(() => {
    api.listProjects().then((ps) => {
      setProjects(ps);
      if (ps[0]) setProjectKey(ps[0].key);
    }).catch((e) => message.error(e.message));
  }, []);

  const load = (key?: string) => {
    if (!key) return;
    setLoading(true);
    api.listAgents(key).then(setAgents).catch((e) => message.error(e.message)).finally(() => setLoading(false));
  };
  useEffect(() => { load(projectKey); }, [projectKey]);

  const copy = (text: string, what: string) => {
    copyText(text).then((ok) => {
      if (ok) { message.success(`已复制${what}，粘贴给 AI 即可`); return; }
      // http 环境里浏览器可能禁掉剪贴板：给一个能手动 Ctrl+C 的框，别让人卡住
      modal.info({
        title: `自动复制被浏览器拦下了：请按 Ctrl+C`,
        width: 720,
        content: <Input.TextArea value={text} autoSize={{ minRows: 10, maxRows: 20 }} readOnly autoFocus onFocus={(e) => e.target.select()} />,
        okText: '知道了',
      });
    });
  };

  const snippetFor = (seatKey: string, displayName: string, token: string) => {
    if (!project) return '';
    return identitySnippet({ project, seatKey, displayName, token });
  };

  /** 有刚生成的明文就直接复制；否则要轮换（旧令牌立即失效） */
  const copyForAi = (a: AgentIdentity) => {
    const fresh = freshTokens[tokenKey(a.seatKey)];
    if (fresh) {
      copy(snippetFor(a.seatKey, a.displayName, fresh), '接入串');
      return;
    }
    modal.confirm({
      title: '需要新令牌才能复制',
      content: '令牌明文只在创建/轮换时出现一次。继续会轮换这个身份，旧令牌立即失效（正在跑的会话要重新配置）。',
      okText: '轮换并复制',
      cancelText: '取消',
      onOk: async () => {
        if (!projectKey) return;
        const r = await api.createAgent(projectKey, a.seatKey, a.displayName);
        setFreshTokens((m) => ({ ...m, [tokenKey(a.seatKey)]: r.token }));
        copy(snippetFor(a.seatKey, a.displayName, r.token), '接入串');
        load(projectKey);
      },
    });
  };

  const create = async (v: { seat: string; seatKey?: string; displayName: string }) => {
    if (!projectKey) return;
    const seatKey = v.seat === 'custom' ? (v.seatKey ?? '').trim() : v.seat;
    if (!seatKey) { message.warning('请填自定义席位 key'); return; }
    setCreating(true);
    try {
      const r = await api.createAgent(projectKey, seatKey, v.displayName);
      setCreateOpen(false);
      form.resetFields();
      setFreshTokens((m) => ({ ...m, [tokenKey(seatKey)]: r.token }));
      setResult({ seat: seatKey, token: r.token, displayName: v.displayName });
      load(projectKey);
    } catch (e) { message.error((e as Error).message); } finally { setCreating(false); }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>AI 接入</Typography.Title>
          <Typography.Text type="secondary">
            MCP 和 Skill 装一次、所有项目共用；身份按项目+席位单独发，复制一段话给 AI 就能接上。
          </Typography.Text>
        </div>
      </div>

      {/* ① 一次性安装 */}
      <Card className="detail-card setup-card" title={<span><LinkOutlined /> ① 一次性安装（所有项目共用）</span>}>
        <Row gutter={[20, 12]}>
          <Col xs={24} lg={13}>
            <Typography.Paragraph className="small" type="secondary" style={{ marginBottom: 8 }}>
              把下面这段粘给任意 AI，它读指引自己装好 MCP 与 Skill。装完不用再装第二次；换项目只需要加身份。
            </Typography.Paragraph>
            <div className="setup-url">
              <span className="mono setup-url-text">{setupUrl()}</span>
              <Button size="small" icon={<CopyOutlined />} onClick={() => copy(setupUrl(), '指引地址')}>复制地址</Button>
            </div>
            <Space wrap style={{ marginTop: 10 }}>
              <Button type="primary" icon={<CopyOutlined />} onClick={() => copy(installSnippet(), '安装指令')}>复制安装指令（贴给 AI）</Button>
              <Button icon={<LinkOutlined />} onClick={() => window.open(setupUrl(), '_blank')}>打开指引</Button>
            </Space>
            <pre className="code-block" style={{ marginTop: 12 }}>{`{
  "mcpServers": {
    "ticketerly": {
      "command": "npx",
      "args": ["-y", "ticketerly-mcp"],
      "env": { "TICKETERLY_API_URL": "${apiBase()}" }
    }
  }
}`}</pre>
            <Typography.Text type="secondary" className="small">
              配置里没有令牌 —— 令牌属于身份，见下面 ②。没身份时工具会明确报 <code>NO_IDENTITY</code>。
            </Typography.Text>
          </Col>
          <Col xs={24} lg={11}>
            <Alert
              type="info"
              showIcon
              message="为什么不分项目、不分身份"
              description={(
                <div className="small">
                  MCP 是「能力」，身份才是「谁的权限」。绑在一起会导致：
                  每加一个项目就要重装一次、配置里到处是令牌、换席位要改配置。
                  拆开之后，装一次，身份按需追加，令牌只存在本机 `~/.ticketerly/identities.json`。
                </div>
              )}
            />
            <div className="seat-list" style={{ marginTop: 14 }}>
              <div className="seat-item">
                <div className="seat-name">MCP / Skill：不分项目</div>
                <div className="seat-desc muted small">工具参数里带 <code>project</code>；只有一个身份时可省略。</div>
              </div>
              <div className="seat-item">
                <div className="seat-name">身份：项目 × 席位</div>
                <div className="seat-desc muted small">同一项目可有开发/审查两个身份；同一席位只允许一个令牌。</div>
              </div>
              <div className="seat-item">
                <div className="seat-name">令牌：只在本机</div>
                <div className="seat-desc muted small">页面只存 sha256；明文只在创建/轮换时出现，丢了就轮换。</div>
              </div>
            </div>
          </Col>
        </Row>
      </Card>

      {/* ② 项目身份 */}
      <Card
        className="table-card"
        title={<span><RobotOutlined /> ② 项目身份（复制给 AI 就能用）</span>}
        extra={(
          <Space>
            <Select
              style={{ width: 220 }} value={projectKey} placeholder="选择项目"
              options={projects.map((p) => ({ label: `${p.key} · ${p.name}`, value: p.key }))}
              onChange={setProjectKey}
            />
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>创建身份</Button>
          </Space>
        )}
      >
        <div className="tab-hint">
          <Typography.Text type="secondary" className="small">
            「复制给 AI」会给你一段话：安装地址 + 这段身份（项目、席位、令牌）+ 第一步该做什么。粘贴即可。
            令牌明文只在创建/轮换时出现一次，所以对已有身份点它会先问你要不要轮换。
          </Typography.Text>
        </div>
        <Table<AgentIdentity>
          rowKey="id"
          loading={loading}
          dataSource={agents}
          pagination={false}
          columns={[
            {
              title: '席位', dataIndex: 'seatKey', width: 170,
              render: (s: string) => <Tag color="purple" icon={<RobotOutlined />}>{SEATS.find((x) => x.value === s)?.label ?? s}</Tag>,
            },
            { title: '显示名', dataIndex: 'displayName', width: 160 },
            { title: '身份账号', dataIndex: 'actor', width: 170, render: (u) => <span className="mono subtle">@{u.username}</span> },
            {
              title: '最近使用', dataIndex: 'lastUsedAt', width: 130,
              render: (t) => t ? <span className="muted">{fromNow(t)}</span> : <span className="muted">从未使用</span>,
            },
            {
              title: '状态', dataIndex: 'revokedAt', width: 100,
              render: (r) => r ? <Tag>已吊销</Tag> : <Tag color="green">生效中</Tag>,
            },
            {
              title: '操作', width: 250,
              render: (_, a) => (
                <Space>
                  <Button size="small" type="primary" ghost icon={<CopyOutlined />} onClick={() => copyForAi(a)}>复制给 AI</Button>
                  <Button size="small" icon={<ReloadOutlined />} onClick={() => {
                    modal.confirm({
                      title: '轮换令牌？',
                      content: '旧令牌立即失效，正在使用它的会话要重新配置。',
                      okText: '轮换',
                      onOk: async () => {
                        if (!projectKey) return;
                        const r = await api.createAgent(projectKey, a.seatKey, a.displayName);
                        setFreshTokens((m) => ({ ...m, [tokenKey(a.seatKey)]: r.token }));
                        setResult({ seat: a.seatKey, token: r.token, displayName: a.displayName });
                        load(projectKey);
                        message.success('已轮换');
                      },
                    });
                  }}>轮换</Button>
                  <Button size="small" danger onClick={() => api.revokeAgent(projectKey!, a.id).then(() => { load(projectKey); message.success('已吊销'); })}>吊销</Button>
                </Space>
              ),
            },
          ]}
          locale={{ emptyText: '这个项目还没有 AI 身份，先建一个' }}
        />
      </Card>

      <Modal
        title="创建 AI 身份"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={creating}
        okText="创建并生成令牌"
      >
        <Form form={form} layout="vertical" onFinish={create} requiredMark={false} initialValues={{ seat: 'developer' }}>
          <Form.Item name="seat" label="席位" rules={[{ required: true }]}>
            <Select options={SEATS.map((s) => ({ label: s.label, value: s.value }))} />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(a, b) => a.seat !== b.seat}>
            {({ getFieldValue }) => getFieldValue('seat') === 'custom' ? (
              <Form.Item name="seatKey" label="席位 key" rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{1,31}$/ }]}>
                <Input placeholder="例如 auditor" />
              </Form.Item>
            ) : null}
          </Form.Item>
          <Form.Item name="displayName" label="显示名" rules={[{ required: true }]}>
            <Input placeholder="例如：开发席 · AI" />
          </Form.Item>
          <Typography.Paragraph type="secondary" className="small">
            同一席位已存在时会覆盖旧令牌（等同于轮换），旧令牌立即失效。
          </Typography.Paragraph>
        </Form>
      </Modal>

      <Modal
        title={<span><CheckCircleOutlined style={{ color: '#16a34a' }} /> 身份已就绪（令牌只显示这一次）</span>}
        open={!!result}
        onCancel={() => setResult(null)}
        width={720}
        footer={[
          <Button key="close" onClick={() => setResult(null)}>关闭</Button>,
          <Button
            key="copy" type="primary" icon={<CopyOutlined />}
            onClick={() => {
              if (!result) return;
              copy(snippetFor(result.seat, result.displayName, result.token), '接入串');
            }}
          >复制给 AI</Button>,
        ]}
      >
        <Alert type="warning" showIcon className="mb16" message="关掉窗口就看不到令牌了；丢了只能轮换。" />
        <Typography.Paragraph className="small" type="secondary">
          项目 <b>{projectKey}</b> · 席位 <b>{SEATS.find((s) => s.value === result?.seat)?.label ?? result?.seat}</b>。
          点「复制给 AI」得到的一段话里已经包含令牌与第一步该做什么。
        </Typography.Paragraph>
        <pre className="code-block identity-preview">{result ? snippetFor(result.seat, result.displayName, result.token) : ''}</pre>
        <Typography.Paragraph className="small" type="secondary" style={{ marginTop: 10 }}>
          <KeyOutlined /> 等价于手动写入 <code>~/.ticketerly/identities.json</code>：
          <code>{JSON.stringify({ project: projectKey, seat: result?.seat, label: result?.displayName, token: 'tkp_…' })}</code>
        </Typography.Paragraph>
      </Modal>
    </div>
  );
}
