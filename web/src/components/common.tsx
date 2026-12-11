import type { FC, ReactNode } from 'react';
import { Avatar, Badge, Tag, Tooltip, Typography } from 'antd';
import { BugOutlined, BulbOutlined, CheckSquareOutlined, RobotOutlined, UserOutlined } from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import 'dayjs/locale/zh-cn';
import type { Priority, TicketStatus, TicketType, User } from '../types';

dayjs.extend(relativeTime);
dayjs.locale('zh-cn');

export const fromNow = (t?: string | null) => (t ? dayjs(t).fromNow() : '—');
export const fmt = (t?: string | null, f = 'YYYY-MM-DD HH:mm') => (t ? dayjs(t).format(f) : '—');

export const TYPE_META: Record<TicketType, { label: string; color: string; icon: ReactNode }> = {
  bug: { label: '缺陷', color: 'red', icon: <BugOutlined /> },
  idea: { label: '想法', color: 'purple', icon: <BulbOutlined /> },
  task: { label: '任务', color: 'blue', icon: <CheckSquareOutlined /> },
};

export const STATUS_META: Record<TicketStatus, { label: string; color: string; badge: 'processing' | 'success' | 'default' | 'warning' }> = {
  open: { label: '打开', color: 'blue', badge: 'processing' },
  in_progress: { label: '处理中', color: 'gold', badge: 'warning' },
  done: { label: '结束', color: 'green', badge: 'success' },
  deleted: { label: '已删除', color: 'default', badge: 'default' },
};

export const PRIORITY_META: Record<Priority, { label: string; color: string }> = {
  p0: { label: 'P0 紧急', color: 'magenta' },
  p1: { label: 'P1 高', color: 'volcano' },
  p2: { label: 'P2 中', color: 'blue' },
  p3: { label: 'P3 低', color: 'default' },
};

export const TypeTag: FC<{ type: TicketType; showLabel?: boolean }> = ({ type, showLabel = true }) => {
  const m = TYPE_META[type];
  return <Tag color={m.color} icon={m.icon}>{showLabel ? m.label : null}</Tag>;
};

export const StatusTag: FC<{ status: TicketStatus }> = ({ status }) => {
  const m = STATUS_META[status];
  return <Tag color={m.color}>{m.label}</Tag>;
};

export const PriorityTag: FC<{ p: Priority }> = ({ p }) => (
  <Tag color={PRIORITY_META[p].color}>{PRIORITY_META[p].label}</Tag>
);

export const UserChip: FC<{ user?: User | null; size?: number; showName?: boolean }> = ({ user, size = 22, showName = true }) => {
  if (!user) return <span className="muted">未分配</span>;
  const avatar = (
    <Avatar
      size={size}
      style={{ background: user.kind === 'agent' ? '#7c3aed' : '#2f54eb', fontSize: size * 0.5 }}
      icon={user.kind === 'agent' ? <RobotOutlined /> : <UserOutlined />}
    >
      {user.kind === 'human' ? user.nickname.slice(0, 1) : undefined}
    </Avatar>
  );
  return (
    <span className="user-chip">
      <Tooltip title={user.kind === 'agent' ? `AI 身份 · ${user.username}` : `@${user.username}`}>{avatar}</Tooltip>
      {showName && <span style={{ fontSize: 13 }}>{user.nickname}</span>}
      {user.kind === 'agent' && <Badge status="processing" text="" style={{ marginLeft: -4 }} />}
    </span>
  );
};

export const Markdown: FC<{ children?: string | null }> = ({ children }) => (
  <div className="md">
    <ReactMarkdown remarkPlugins={[remarkGfm]}>{children || ''}</ReactMarkdown>
  </div>
);

export const EmptyHint: FC<{ text: string; extra?: ReactNode }> = ({ text, extra }) => (
  <div className="empty-hint">
    <Typography.Text type="secondary">{text}</Typography.Text>
    {extra}
  </div>
);

export const fileSize = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
