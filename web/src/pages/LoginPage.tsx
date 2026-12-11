import { useState } from 'react';
import { Button, Card, Form, Input, Tabs, Typography, App as AntApp, Tag, Divider } from 'antd';
import { LockOutlined, MailOutlined, SmileOutlined, UserOutlined } from '@ant-design/icons';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { API_MODE } from '../api';

export default function LoginPage() {
  const { user, login, register } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const { message } = AntApp.useApp();
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [loading, setLoading] = useState(false);
  // 注意：所有 hook 必须在这之前，不能放在下面的 if (user) return 之后
  const [loginForm] = Form.useForm();

  if (user) return <Navigate to="/" replace />;

  const from = (loc.state as { from?: string } | null)?.from ?? '/';

  const onLogin = async (v: { username: string; password: string }) => {
    setLoading(true);
    try {
      await login(v.username, v.password);
      nav(from, { replace: true });
    } catch (e) {
      message.error((e as Error).message || '登录失败');
    } finally {
      setLoading(false);
    }
  };

  const onRegister = async (v: { nickname: string; username: string; password: string; email?: string }) => {
    setLoading(true);
    try {
      await register(v);
      message.success('注册成功，欢迎');
      nav(from, { replace: true });
    } catch (e) {
      message.error((e as Error).message || '注册失败');
    } finally {
      setLoading(false);
    }
  };

  const fillDemo = (form: ReturnType<typeof Form.useForm>[0]) => {
    form.setFieldsValue({ username: 'demo', password: 'demo1234' });
  };

  return (
    <div className="login-wrap">
      <aside className="login-brand">
        <div className="login-brand-top">
          <img className="brand-logo lg" src="/icon-tile.svg" alt="Ticketerly" />
          <div>
            <div className="login-title">Ticketerly</div>
            <div className="login-sub">研发协作 · 缺陷 / 想法 / 任务</div>
          </div>
        </div>
        <ul className="login-points">
          <li><b>按项目归属</b>：一个项目一个编号前缀，`DEMO-12` 一眼能说清。</li>
          <li><b>完整时间线</b>：谁在什么时候改了什么，评论与附件都在同一条线上。</li>
          <li><b>AI 也能干活</b>：开发者 / 审查者 / 监督者各有固定身份，通过 MCP + Skill 直接读写。</li>
        </ul>
        <div className="login-foot">自托管部署 · 无需邮箱 · 昵称即可注册</div>
      </aside>

      <main className="login-panel">
        <Card className="login-card" variant="borderless">
          <Tabs
            activeKey={tab}
            onChange={(k) => setTab(k as 'login' | 'register')}
            items={[
              {
                key: 'login',
                label: '登录',
                children: (
                  <Form form={loginForm} layout="vertical" onFinish={onLogin} requiredMark={false} size="large">
                    <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
                      <Input prefix={<UserOutlined />} placeholder="username" autoComplete="username" />
                    </Form.Item>
                    <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
                      <Input.Password prefix={<LockOutlined />} placeholder="password" autoComplete="current-password" />
                    </Form.Item>
                    <Button type="primary" htmlType="submit" block loading={loading}>登录</Button>
                    {API_MODE === 'mock' && (
                      <>
                        <Divider plain className="login-divider">原型演示</Divider>
                        <div className="demo-row">
                          <Tag color="orange">假数据</Tag>
                          <Typography.Text type="secondary">演示账号 demo / demo1234</Typography.Text>
                          <Button size="small" type="link" onClick={() => fillDemo(loginForm)}>一键填入</Button>
                        </div>
                      </>
                    )}
                  </Form>
                ),
              },
              {
                key: 'register',
                label: '注册',
                children: (
                  <Form layout="vertical" onFinish={onRegister} requiredMark={false} size="large">
                    <Form.Item name="nickname" label="昵称" rules={[{ required: true, message: '请输入昵称' }]}>
                      <Input prefix={<SmileOutlined />} placeholder="别人看到的名字" />
                    </Form.Item>
                    <Form.Item
                      name="username" label="用户名"
                      rules={[{ required: true, message: '请输入用户名' }, { pattern: /^[a-z][a-z0-9_]{2,31}$/, message: '小写字母开头，3-32 位小写字母/数字/下划线' }]}
                    >
                      <Input prefix={<UserOutlined />} placeholder="login name" autoComplete="username" />
                    </Form.Item>
                    <Form.Item name="password" label="密码" rules={[{ required: true, min: 6, message: '至少 6 位' }]}>
                      <Input.Password prefix={<LockOutlined />} placeholder="至少 6 位" autoComplete="new-password" />
                    </Form.Item>
                    <Form.Item name="email" label={<span>邮箱 <Typography.Text type="secondary">（可选）</Typography.Text></span>}>
                      <Input prefix={<MailOutlined />} placeholder="用于找回，可留空" />
                    </Form.Item>
                    <Button type="primary" htmlType="submit" block loading={loading}>注册并登录</Button>
                  </Form>
                ),
              },
            ]}
          />
        </Card>
        <div className="login-note">自托管部署 · 有问题请提 Issue</div>
      </main>
    </div>
  );
}
