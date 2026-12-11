import { useEffect, useState } from 'react';
import { Layout, Menu, Input, Dropdown, Avatar, Badge, Button, Tooltip, Divider, Spin, Tag } from 'antd';
import {
  AppstoreOutlined, BellOutlined, HomeOutlined, LogoutOutlined, LoginOutlined, PlusOutlined, ReloadOutlined,
  RobotOutlined, SearchOutlined, SettingOutlined, UserOutlined,
} from '@ant-design/icons';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, API_MODE, resetMockData } from '../api';
import { useAuth } from '../auth';
import type { Project } from '../types';

const { Sider, Header, Content } = Layout;

export default function AppLayout() {
  const { user, logout, isAdmin } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [q, setQ] = useState('');
  const [inboxCount, setInboxCount] = useState(0);

  const load = () => {
    setLoading(true);
    // 匿名只拉项目列表；inbox 需要登录
    const jobs: Promise<unknown>[] = [api.listProjects()];
    if (user) jobs.push(api.inbox());
    Promise.all(jobs)
      .then(([ps, ib]) => {
        setProjects(ps as Project[]);
        setInboxCount(ib ? (ib as { assigned: unknown[] }).assigned.length : 0);
      })
      .catch(() => undefined)
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, [loc.pathname, user?.id]);

  const activeProject = loc.pathname.startsWith('/p/') ? loc.pathname.split('/')[2] : null;

  const menuItems = [
    ...(user ? [{ key: '/inbox', icon: <BellOutlined />, label: <Link to="/inbox">我的待办 {inboxCount > 0 && <Badge count={inboxCount} size="small" />}</Link> }] : []),
    { key: '/', icon: <HomeOutlined />, label: <Link to="/">全部项目</Link> },
    { key: '/tickets', icon: <AppstoreOutlined />, label: <Link to="/tickets">全部 Ticket</Link> },
    ...(user ? [{ key: '/agents', icon: <RobotOutlined />, label: <Link to="/agents">AI 接入</Link> }] : []),
    ...(isAdmin ? [{ key: '/settings', icon: <SettingOutlined />, label: <Link to="/settings">系统设置</Link> }] : []),
  ];

  return (
    <Layout className="app-shell">
      <Sider
        width={244}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        breakpoint="lg"
        className="app-sider"
        theme="dark"
      >
        <div className="brand" onClick={() => nav('/')}>
          <img className="brand-logo" src="/icon-tile.svg" alt="Ticketerly" />
          {!collapsed && (
            <div className="brand-text">
              <div className="brand-name">Ticketerly</div>
              <div className="brand-sub">研发协作</div>
            </div>
          )}
        </div>

        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[loc.pathname === '/' ? '/' : loc.pathname.startsWith('/p/') ? '/tickets' : loc.pathname]}
          items={menuItems}
        />

        <Divider className="sider-divider" plain>
          {!collapsed && <span className="sider-divider-text">项目</span>}
        </Divider>

        {loading ? (
          <div style={{ padding: 16, textAlign: 'center' }}><Spin size="small" /></div>
        ) : (
          <div className="project-nav">
            {projects.map((p) => (
              <Link
                key={p.key}
                to={`/p/${p.key}`}
                className={`project-nav-item ${activeProject === p.key ? 'active' : ''}`}
              >
                <span className="project-key">{p.key}</span>
                {!collapsed && <span className="project-name">{p.name}</span>}
                {!collapsed && p.counts.open + p.counts.in_progress > 0 && (
                  <Badge count={p.counts.open + p.counts.in_progress} size="small" color="#f59e0b" />
                )}
              </Link>
            ))}
            <Link to="/" className="project-nav-item subtle">
              <PlusOutlined />
              {!collapsed && <span>{user ? '新建项目' : '全部项目'}</span>}
            </Link>
          </div>
        )}

        <div className="sider-footer">
          {API_MODE === 'mock' && !collapsed && <Tag color="orange" className="mode-tag">原型模式 · 假数据</Tag>}
          {!collapsed && <div className="sider-version">v0.5 · 自托管</div>}
        </div>
      </Sider>

      <Layout>
        <Header className="app-header">
          <Input
            className="global-search"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索 ticket 编号、标题、描述或评论…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onPressEnter={() => q.trim() && nav(`/tickets?q=${encodeURIComponent(q.trim())}`)}
          />
          <div className="header-right">
            <Tooltip title="刷新">
              <Button type="text" icon={<ReloadOutlined />} onClick={load} />
            </Tooltip>
            {user ? (
              <Dropdown
                menu={{
                  items: [
                    { key: 'profile', icon: <UserOutlined />, label: `${user.nickname}（@${user.username}）${isAdmin ? ' · 管理员' : ''}`, disabled: true },
                    { type: 'divider' },
                    { key: 'agents', icon: <RobotOutlined />, label: 'AI 接入', onClick: () => nav('/agents') },
                    { key: 'settings', icon: <SettingOutlined />, label: '项目设置', onClick: () => activeProject && nav(`/p/${activeProject}/settings`) },
                    ...(isAdmin ? [{ key: 'system', icon: <SettingOutlined />, label: '系统设置', onClick: () => nav('/settings') }] : []),
                    ...(API_MODE === 'mock' ? [{ key: 'reset', icon: <ReloadOutlined />, label: '重置演示数据', onClick: () => { resetMockData(); location.reload(); } }] : []),
                    { type: 'divider' as const },
                    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', onClick: async () => { await logout(); nav('/login'); } },
                  ],
                }}
              >
                <span className="user-entry">
                  <Avatar size={30} style={{ background: '#2f54eb' }}>{user.nickname.slice(0, 1)}</Avatar>
                  <span className="user-entry-name">{user.nickname}</span>
                </span>
              </Dropdown>
            ) : (
              <Button type="primary" icon={<LoginOutlined />} onClick={() => nav('/login')}>登录</Button>
            )}
          </div>
        </Header>
        <Content className="app-content">
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
