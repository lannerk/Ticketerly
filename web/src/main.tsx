import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App as AntApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import App from './App';
import { AuthProvider } from './auth';
import './styles.css';

const theme = {
  token: {
    colorPrimary: '#2f54eb',
    colorInfo: '#2f54eb',
    borderRadius: 8,
    colorBgLayout: '#f5f7fa',
    colorBorderSecondary: '#e9edf3',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    fontSize: 14,
  },
  components: {
    Layout: { headerBg: '#ffffff', siderBg: '#0e1526', bodyBg: '#f5f7fa' },
    Menu: { darkItemBg: '#0e1526', darkSubMenuItemBg: '#0e1526', darkItemSelectedBg: '#1d3fbf', darkItemHoverBg: 'rgba(255,255,255,0.06)' },
    Card: { paddingLG: 20 },
    Table: { headerBg: '#f8fafc', headerColor: '#475569' },
  },
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider locale={zhCN} theme={theme}>
      <AntApp>
        <BrowserRouter>
          <AuthProvider>
            <App />
          </AuthProvider>
        </BrowserRouter>
      </AntApp>
    </ConfigProvider>
  </StrictMode>,
);
