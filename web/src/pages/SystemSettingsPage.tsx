import { useEffect, useState } from 'react';
import { App as AntApp, Alert, Button, Card, Space, Switch, Tag, Typography } from 'antd';
import { SaveOutlined, SafetyOutlined } from '@ant-design/icons';
import { api } from '../api';
import { useAuth } from '../auth';

export default function SystemSettingsPage() {
  const { isAdmin, user, readRequiresAuth, setReadRequiresAuth } = useAuth();
  const { message } = AntApp.useApp();
  const [value, setValue] = useState(readRequiresAuth);
  const [saving, setSaving] = useState(false);

  useEffect(() => { setValue(readRequiresAuth); }, [readRequiresAuth]);

  if (!user || !isAdmin) {
    return (
      <div className="page">
        <Alert
          type="warning" showIcon message="只有管理员能改系统设置"
          description={`当前账号：${user?.nickname ?? '未登录'}（${user?.role ?? '匿名'}）。需要管理员账号操作。`}
        />
      </div>
    );
  }

  const save = async () => {
    setSaving(true);
    try {
      const r = await api.updateSettings({ readRequiresAuth: value });
      setReadRequiresAuth(r.readRequiresAuth);
      message.success(r.readRequiresAuth ? '已开启：读也需要登录' : '已关闭：读默认免登录');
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
          <Typography.Title level={3} style={{ margin: 0 }}>
            <SafetyOutlined /> 系统设置
          </Typography.Title>
          <Typography.Text type="secondary">全局开关，立即生效；每次修改都记审计。</Typography.Text>
        </div>
        <Tag color="gold">管理员</Tag>
      </div>

      <Card className="detail-card" title="读策略">
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
            <div>
              <Typography.Text strong>读也需要登录</Typography.Text>
              <div className="muted small">
                默认关闭：项目、ticket、评论、附件（含图片）都能匿名读，方便分享与 AI 直接取图。
                打开后：匿名读一律 401；已登录的人照旧；AI 身份只能读它自己所在的项目。
              </div>
            </div>
            <Switch checked={value} onChange={setValue} checkedChildren="需登录" unCheckedChildren="免登录" />
          </div>

          <Alert
            type="info" showIcon
            message="分享链接不受影响"
            description="已生成的 /s/<token> 分享链接（Markdown / HTML / 附件）是显式授权，读策略打开后仍可访问；撤销分享即可收回。"
          />

          <div>
            <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={save} disabled={value === readRequiresAuth}>
              保存
            </Button>
          </div>

          <Typography.Text type="secondary" className="small">
            当前：{readRequiresAuth ? '匿名不可读（需登录）' : '匿名可读（默认）'}。管理员来自首个注册用户；已有库由 db/005 补位。
          </Typography.Text>
        </Space>
      </Card>
    </div>
  );
}
