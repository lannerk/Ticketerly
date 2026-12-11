import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { Spin } from 'antd';
import AppLayout from './components/AppLayout';
import { useAuth } from './auth';
import LoginPage from './pages/LoginPage';
import ProjectsPage from './pages/ProjectsPage';
import TicketsPage from './pages/TicketsPage';
import TicketDetailPage from './pages/TicketDetailPage';
import InboxPage from './pages/InboxPage';
import AgentsPage from './pages/AgentsPage';
import SettingsPage from './pages/SettingsPage';
import SystemSettingsPage from './pages/SystemSettingsPage';
import SharePage from './pages/SharePage';
import AiSetupPage from './pages/AiSetupPage';

const boot = <div className="boot-loading"><Spin size="large" /></div>;

/** 读页面：默认允许匿名；开了「读需登录」才踢回登录页 */
function ReadGate() {
  const { user, loading, readRequiresAuth } = useAuth();
  const loc = useLocation();
  if (loading) return boot;
  if (!user && readRequiresAuth) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  return <Outlet />;
}

/** 写/个人页面：永远要登录 */
function RequireAuth() {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return boot;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  return <Outlet />;
}

function NotFound() {
  return (
    <div className="page">
      <div className="empty-hint" style={{ paddingTop: 80 }}>
        <h2>页面不存在</h2>
        <a href="/">回首页</a>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/share/:keyOrId" element={<SharePage />} />
      <Route path="/ai-setup" element={<AiSetupPage />} />
      <Route element={<ReadGate />}>
        <Route element={<AppLayout />}>
          <Route path="/" element={<ProjectsPage />} />
          <Route path="/tickets" element={<TicketsPage />} />
          <Route path="/p/:key" element={<TicketsPage />} />
          <Route path="/t/:id" element={<TicketDetailPage />} />
          <Route element={<RequireAuth />}>
            <Route path="/inbox" element={<InboxPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/p/:key/settings" element={<SettingsPage />} />
            <Route path="/settings" element={<SystemSettingsPage />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
  );
}
