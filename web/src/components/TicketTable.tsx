import { useState } from 'react';
import { Button, Popconfirm, Table, Typography, Tooltip } from 'antd';
import { CommentOutlined, DeleteOutlined, PaperClipOutlined, UndoOutlined } from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import type { Ticket } from '../types';
import { fromNow, PriorityTag, StatusTag, TYPE_META, UserChip } from './common';
import type { ColumnsType } from 'antd/es/table';

interface Props {
  items: Ticket[];
  loading?: boolean;
  total?: number;
  page?: number;
  pageSize?: number;
  onPageChange?: (page: number, pageSize: number) => void;
  showProject?: boolean;
  onDelete?: (t: Ticket) => void;
  onRestore?: (t: Ticket) => void;
}

/** 展开时把 Markdown 标记去掉，保留换行（不引入大块渲染） */
const plainText = (s: string) => String(s ?? '')
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图] ')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[#>*_`~]+/g, '')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

/** 标题在上、描述小字在下；描述过长时「展开」按需取全文（不在列表里塞全文） */
function TitleCell({ ticket: r }: { ticket: Ticket }) {
  const [expanded, setExpanded] = useState(false);
  const [full, setFull] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const title = r.title?.trim() || '';
  const excerpt = r.excerpt?.trim() || '';
  const canExpand = excerpt.endsWith('...') || excerpt.length >= 60;

  const toggle = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (expanded) { setExpanded(false); return; }
    if (full === null) {
      setLoading(true);
      try {
        const doc = await api.getTicket(r.key);
        setFull(doc.description || '');
      } catch {
        setFull(excerpt);
      } finally {
        setLoading(false);
      }
    }
    setExpanded(true);
  };

  return (
    <div className="ticket-title-cell">
      <div className="ticket-title-top">
        <span className="ticket-type-icon" style={{ color: `var(--type-${r.type})` }}>{TYPE_META[r.type].icon}</span>
        <span className={`ticket-title-text${title ? '' : ' muted'}`} title={title || '无标题'}>{title || '无标题'}</span>
        {(canExpand || expanded) && (
          <Button type="link" size="small" className="ticket-desc-toggle" loading={loading} onClick={toggle}>
            {expanded ? '收起' : '展开详情'}
          </Button>
        )}
        {r.labels.map((l) => <span key={l.id} className="mini-label" data-color={l.color}>{l.name}</span>)}
        {r.commentCount > 0 && <span className="meta-icon"><CommentOutlined /> {r.commentCount}</span>}
        {r.attachmentCount > 0 && <span className="meta-icon"><PaperClipOutlined /> {r.attachmentCount}</span>}
      </div>
      {excerpt && (
        <div className={`ticket-desc${expanded ? ' expanded' : ''}`}>
          <span className="ticket-desc-text" title={expanded ? plainText(full || excerpt) : excerpt}>
            {expanded ? plainText(full || excerpt) : excerpt}
          </span>
        </div>
      )}
    </div>
  );
}

export default function TicketTable({ items, loading, total, page = 1, pageSize = 20, onPageChange, showProject = false, onDelete, onRestore }: Props) {
  const nav = useNavigate();

  const columns: ColumnsType<Ticket> = [
    {
      title: '编号', dataIndex: 'key', width: 112,
      render: (key: string, r) => (
        <Tooltip title={`${r.projectName} · ${key}`}>
          <Link className="mono ticket-key" to={`/t/${r.key}`} onClick={(e) => e.stopPropagation()}>{key}</Link>
        </Tooltip>
      ),
    },
    ...(showProject ? [{
      title: '项目', dataIndex: 'projectKey', width: 100,
      render: (k: string) => <span className="mono subtle">{k}</span>,
    }] : []),
    {
      title: '标题/描述', dataIndex: 'title',
      render: (_: string, r) => <TitleCell ticket={r} />,
    },
    { title: '状态', dataIndex: 'status', width: 92, render: (s) => <StatusTag status={s} /> },
    { title: '优先级', dataIndex: 'priority', width: 96, render: (p) => <PriorityTag p={p} /> },
    { title: '执行者', dataIndex: 'assignee', width: 132, render: (_, r) => <UserChip user={r.assignee} size={20} /> },
    {
      title: '更新', dataIndex: 'lastEventAt', width: 104,
      render: (t: string) => <Tooltip title={new Date(t).toLocaleString('zh-CN')}><Typography.Text type="secondary" style={{ fontSize: 13 }}>{fromNow(t)}</Typography.Text></Tooltip>,
    },
  ];

  if (onDelete || onRestore) {
    columns.push({
      title: '操作', width: 96, fixed: 'right',
      render: (_, r) => (
        r.status === 'deleted'
          ? <Button size="small" type="link" icon={<UndoOutlined />} onClick={(e) => { e.stopPropagation(); onRestore?.(r); }}>恢复</Button>
          : <Popconfirm
              title="删除这条 ticket？"
              description="软删除：数据保留，可在「已删除」里恢复"
              okText="删除" cancelText="取消" okButtonProps={{ danger: true }}
              onConfirm={() => onDelete?.(r)}
            >
              <Button size="small" type="link" danger icon={<DeleteOutlined />} onClick={(e) => e.stopPropagation()}>删除</Button>
            </Popconfirm>
      ),
    });
  }

  return (
    <Table<Ticket>
      rowKey="id"
      size="middle"
      className="ticket-table"
      tableLayout="fixed"
      scroll={{ x: 1120 }}
      columns={columns}
      dataSource={items}
      loading={loading}
      onRow={(r) => ({ onClick: () => nav(`/t/${r.key}`), style: { cursor: 'pointer' } })}
      pagination={onPageChange ? {
        current: page, pageSize, total, showSizeChanger: true,
        pageSizeOptions: [20, 50, 100],
        showTotal: (t) => `共 ${t} 条`,
        onChange: onPageChange,
      } : false}
    />
  );
}
