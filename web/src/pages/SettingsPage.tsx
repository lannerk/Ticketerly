import { useEffect, useState } from 'react';
import {
  App as AntApp, Button, Card, Form, Input, Modal, Radio, Select, Space, Table, Tag, Typography, Alert,
} from 'antd';
import { DeleteOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { fromNow, UserChip } from '../components/common';
import type { Member, Project, User } from '../types';

export default function SettingsPage() {
  const { key } = useParams();
  const nav = useNavigate();
  const { message } = AntApp.useApp();
  const [project, setProject] = useState<(Project & { members: Member[] }) | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [saving, setSaving] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addUserId, setAddUserId] = useState<number>();
  const [form] = Form.useForm();

  const load = () => {
    if (!key) return;
    api.getProject(key).then((p) => {
      setProject(p);
      form.setFieldsValue({ name: p.name, description: p.description, visibility: p.visibility });
    }).catch(() => nav('/'));
  };
  useEffect(() => { load(); api.listUsers().then(setUsers).catch(() => undefined); }, [key]);

  if (!project) return null;

  const save = async (v: { name: string; description?: string; visibility: 'internal' | 'private' }) => {
    setSaving(true);
    try {
      await api.updateProject(project.key, v);
      message.success('已保存');
      load();
    } catch (e) { message.error((e as Error).message); } finally { setSaving(false); }
  };

  const candidates = users.filter((u) => !project.members.some((m) => m.user.id === u.id));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            <span className="mono project-key-inline">{project.key}</span> 项目设置
          </Typography.Title>
          <Typography.Text type="secondary">项目 key 创建后不建议修改（ticket 编号依赖它）。</Typography.Text>
        </div>
      </div>

      <div className="settings-grid">
        <Card title="基本信息" className="detail-card">
          <Form form={form} layout="vertical" onFinish={save} requiredMark={false}>
            <Form.Item name="name" label="项目名" rules={[{ required: true }]}>
              <Input />
            </Form.Item>
            <Form.Item name="description" label="描述">
              <Input.TextArea rows={3} />
            </Form.Item>
            <Form.Item name="visibility" label="可见性" extra="internal：所有登录用户可见可提；private：仅成员。">
              <Radio.Group>
                <Radio.Button value="internal">公开</Radio.Button>
                <Radio.Button value="private">仅成员</Radio.Button>
              </Radio.Group>
            </Form.Item>
            <Button type="primary" htmlType="submit" icon={<SaveOutlined />} loading={saving}>保存</Button>
          </Form>
        </Card>

        <Card
          title={`成员（${project.members.length}）`}
          className="detail-card"
          extra={<Button size="small" icon={<PlusOutlined />} onClick={() => setAddOpen(true)}>添加成员</Button>}
        >
          <Table<Member>
            rowKey={(m) => m.user.id}
            dataSource={project.members}
            pagination={false}
            size="small"
            columns={[
              { title: '成员', render: (_, m) => <UserChip user={m.user} size={24} /> },
              { title: '角色', dataIndex: 'role', width: 110, render: (r: Member['role']) => <Tag color={r === 'owner' ? 'gold' : r === 'maintainer' ? 'blue' : 'default'}>{r === 'owner' ? '负责人' : r === 'maintainer' ? '维护者' : '成员'}</Tag> },
              { title: '加入', dataIndex: 'createdAt', width: 120, render: (t) => <span className="muted small">{fromNow(t)}</span> },
              {
                title: '',
                width: 60,
                render: (_, m) => m.role !== 'owner' && (
                  <Button
                    size="small" type="text" danger icon={<DeleteOutlined />}
                    onClick={() => api.removeMember(project.key, m.user.id).then(load).then(() => message.success('已移出'))}
                  />
                ),
              },
            ]}
          />
        </Card>
      </div>

      <Alert
        className="mt16"
        type="warning"
        showIcon
        message="删除项目不可逆（二期功能）"
        description="一期不提供删除，只提供归档；归档后列表默认不显示，但历史数据保留。"
      />

      <Modal
        title="添加成员"
        open={addOpen}
        onCancel={() => setAddOpen(false)}
        onOk={async () => {
          if (!addUserId) return;
          await api.addMember(project.key, addUserId);
          setAddOpen(false);
          setAddUserId(undefined);
          load();
          message.success('已添加');
        }}
        okText="添加"
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <Typography.Text type="secondary" className="small">人 与 AI 身份都可以加进来（AI 身份一般用令牌，不用手动加）。</Typography.Text>
          <Select
            style={{ width: '100%' }} showSearch placeholder="选一个人"
            optionFilterProp="label" value={addUserId} onChange={setAddUserId}
            options={candidates.map((u) => ({ label: `${u.kind === 'agent' ? '[AI] ' : ''}${u.nickname} (@${u.username})`, value: u.id }))}
          />
        </Space>
      </Modal>
    </div>
  );
}
