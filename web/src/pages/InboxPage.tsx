import { useEffect, useState } from 'react';
import { App as AntApp, Badge, Card, Empty, Tabs, Typography } from 'antd';
import { api } from '../api';
import TicketTable from '../components/TicketTable';
import type { Inbox } from '../types';

export default function InboxPage() {
  const { message } = AntApp.useApp();
  const [data, setData] = useState<Inbox | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.inbox().then(setData).catch((e) => message.error(e.message)).finally(() => setLoading(false));
  }, []);

  const tab = (key: keyof Inbox, label: string, hint: string) => ({
    key,
    label: <span>{label} {data && data[key].length > 0 && <Badge count={data[key].length} size="small" />}</span>,
    children: (
      <Card className="table-card" size="small">
        <div className="tab-hint"><Typography.Text type="secondary">{hint}</Typography.Text></div>
        {data && data[key].length === 0
          ? <Empty description="这里现在是空的" style={{ padding: 32 }} />
          : <TicketTable items={data?.[key] ?? []} loading={loading} showProject />}
      </Card>
    ),
  });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>我的待办</Typography.Title>
          <Typography.Text type="secondary">跨项目汇总：分给我但没结束的、我提的、我参与的。</Typography.Text>
        </div>
      </div>
      <Tabs
        defaultActiveKey="assigned"
        items={[
          tab('assigned', '分配给我', '执行者是我、状态还没结束。AI 身份同样按这个口径查自己的活。'),
          tab('reported', '我创建的', '我提的 bug / 想法 / 任务，含已结束的。'),
          tab('working', '我参与的', '我提的或我在做的、还没结束的全部。'),
        ]}
      />
    </div>
  );
}
