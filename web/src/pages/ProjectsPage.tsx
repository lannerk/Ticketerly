import { useEffect, useState } from 'react';
import { App as AntApp, Button, Card, Col, Empty, Form, Input, Modal, Radio, Row, Skeleton, Tag, Typography } from 'antd';
import { AppstoreOutlined, PlusOutlined, TeamOutlined } from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import { api, API_MODE } from '../api';
import { useAuth } from '../auth';
import { fromNow, UserChip } from '../components/common';
import type { Project } from '../types';

export default function ProjectsPage() {
  const { user } = useAuth();
  const { message } = AntApp.useApp();
  const nav = useNavigate();
  const [items, setItems] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const load = () => {
    setLoading(true);
    api.listProjects(q).then(setItems).catch((e) => message.error(e.message)).finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, [q]);

  const onCreate = async (v: { key: string; name: string; description?: string; visibility: 'internal' | 'private' }) => {
    setSaving(true);
    try {
      const p = await api.createProject({ ...v, key: v.key.toUpperCase() });
      message.success(`项目 ${p.key} 已创建`);
      setOpen(false);
      form.resetFields();
      nav(`/p/${p.key}`);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>项目</Typography.Title>
          <Typography.Text type="secondary">读 ticket 不需要登录；提 ticket / 建项目需要登录。</Typography.Text>
        </div>
        <div className="page-head-actions">
          <Input.Search placeholder="搜项目名或 key" allowClear onSearch={setQ} style={{ width: 220 }} />
          {user && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>新建项目</Button>}
        </div>
      </div>

      {loading ? (
        <Row gutter={[16, 16]}>{[1, 2, 3].map((i) => <Col key={i} xs={24} md={12} xl={8}><Card><Skeleton active paragraph={{ rows: 3 }} /></Card></Col>)}</Row>
      ) : items.length === 0 ? (
        <Card><Empty description="还没有项目，建一个吧" /></Card>
      ) : (
        <Row gutter={[16, 16]}>
          {items.map((p) => (
            <Col key={p.key} xs={24} md={12} xl={8}>
              <Link to={`/p/${p.key}`} className="project-card-link">
                <Card className="project-card" hoverable>
                  <div className="project-card-head">
                    <span className="project-key-badge">{p.key}</span>
                    <div className="project-card-title">
                      <div className="project-name">{p.name}</div>
                      <div className="project-owner"><UserChip user={p.owner} size={18} /> · {fromNow(p.createdAt)}创建</div>
                    </div>
                    {p.visibility === 'private' && <Tag>私有</Tag>}
                  </div>
                  <div className="project-desc">{p.description || '（没有描述）'}</div>
                  <div className="project-stats">
                    <span className="stat open"><b>{p.counts.open}</b> 打开</span>
                    <span className="stat progress"><b>{p.counts.in_progress}</b> 处理中</span>
                    <span className="stat done"><b>{p.counts.done}</b> 结束</span>
                    <span className="stat muted"><TeamOutlined /> {p.memberCount}</span>
                  </div>
                </Card>
              </Link>
            </Col>
          ))}
        </Row>
      )}

      <Modal
        title={<span><AppstoreOutlined /> 新建项目</span>}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saving}
        okText="创建"
      >
        <Form form={form} layout="vertical" onFinish={onCreate} initialValues={{ visibility: 'internal' }} requiredMark={false}>
          <Form.Item
            name="key" label="项目 key"
            extra="2-8 位大写字母或数字，作为 ticket 前缀，例如 DEMO → DEMO-12。创建后不建议改。"
            rules={[
              { required: true, message: '请输入项目 key' },
              { pattern: /^[A-Za-z][A-Za-z0-9]{1,7}$/, message: '2-8 位，字母开头' },
            ]}
          >
            <Input placeholder="DEMO" style={{ textTransform: 'uppercase' }} maxLength={8} />
          </Form.Item>
          <Form.Item name="name" label="项目名" rules={[{ required: true, message: '请输入项目名' }]}>
            <Input placeholder="Demo 研发" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={3} placeholder="这个项目做什么、谁在看" />
          </Form.Item>
          <Form.Item name="visibility" label="可见性">
            <Radio.Group>
              <Radio.Button value="internal">所有登录用户可见可提</Radio.Button>
              <Radio.Button value="private">仅成员</Radio.Button>
            </Radio.Group>
          </Form.Item>
        </Form>
      </Modal>

      <div className="page-foot-note">
        <Typography.Text type="secondary">
          {user ? `当前登录：${user.nickname}` : '未登录（只读浏览）'}{API_MODE === 'mock' ? ' · 演示数据存在浏览器本地，随时可重置。' : ''}
        </Typography.Text>
      </div>
    </div>
  );
}
