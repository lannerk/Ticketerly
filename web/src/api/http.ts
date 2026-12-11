// 真 API 客户端：契约与 mock 完全一致，切过去不用改页面
import type {
  AgentIdentity, Api, Attachment, CreateTicketInput, Inbox, Member, Page, Project, RegisterInput,
  SystemSettings, Ticket, TicketDetail, TicketQuery, User,
} from '../types';

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '/api';
const TOKEN_KEY = 'tc_token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const res = await fetch(BASE + path, { ...init, headers });
  if (res.status === 401) setToken(null);
  if (!res.ok) {
    let msg = res.statusText;
    let code: string | undefined;
    try {
      const body = await res.json();
      msg = body.message ?? body.error ?? msg;
      code = body.code;
    } catch { /* 非 JSON 错误体 */ }
    throw new HttpError(res.status, msg, code);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const qs = (q: Record<string, unknown>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
};

export const httpApi: Api = {
  login: (username, password) =>
    request<{ user: User; token: string }>('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) })
      .then((r) => { setToken(r.token); return r; }),
  register: (input: RegisterInput) =>
    request<{ user: User; token: string }>('/auth/register', { method: 'POST', body: JSON.stringify(input) })
      .then((r) => { setToken(r.token); return r; }),
  me: () => request<User>('/me'),
  logout: async () => { setToken(null); },
  getSettings: () => request<SystemSettings>('/settings'),
  updateSettings: (patch) => request<SystemSettings>('/settings', { method: 'PUT', body: JSON.stringify(patch) }),

  // 真实 API 分页返回 { items, total }；页面按数组用，这里抹平
  listProjects: (q) => request<{ items: Project[] }>(`/projects${qs({ q })}`).then((r) => r.items),
  createProject: (input) => request('/projects', { method: 'POST', body: JSON.stringify(input) }),
  getProject: (key) => request(`/projects/${key}`),
  updateProject: (key, patch) => request(`/projects/${key}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  listMembers: (key) => request(`/projects/${key}/members`),
  addMember: (key, userId) => request(`/projects/${key}/members`, { method: 'POST', body: JSON.stringify({ userId }) }),
  removeMember: (key, userId) => request(`/projects/${key}/members/${userId}`, { method: 'DELETE' }),
  listAgents: (key) => request(`/projects/${key}/agents`),
  createAgent: (key, seatKey, displayName) =>
    request(`/projects/${key}/agents`, { method: 'POST', body: JSON.stringify({ seatKey, displayName }) }),
  revokeAgent: (key, id) => request(`/projects/${key}/agents/${id}`, { method: 'DELETE' }),
  share: (id) => request(`/tickets/${id}/share`, { method: 'POST' }),

  // 前端用 projectKey，服务端参数叫 project
  listTickets: (q: TicketQuery) => {
    const { projectKey, ...rest } = q;
    return request(`/tickets${qs({ ...rest, project: projectKey })}`);
  },
  getTicket: (keyOrId) => request(`/tickets/${keyOrId}`),
  createTicket: (input: CreateTicketInput) => request('/tickets', { method: 'POST', body: JSON.stringify(input) }),
  updateTicket: (id, patch) => request(`/tickets/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  transition: (id, to, note) => request(`/tickets/${id}/transition`, { method: 'POST', body: JSON.stringify({ to, note }) }),
  assign: (id, userId) => request(`/tickets/${id}/assign`, { method: 'POST', body: JSON.stringify({ assigneeId: userId }) }),
  deleteTicket: (id) => request(`/tickets/${id}`, { method: 'DELETE' }),
  restoreTicket: (id) => request(`/tickets/${id}/restore`, { method: 'POST' }),
  addComment: async (id, body, kind = 'comment', files = []) => {
    if (!files.length) {
      return request(`/tickets/${id}/comments`, { method: 'POST', body: JSON.stringify({ body, kind }) });
    }
    // 评论 + 附件一次提交：files 与 descriptions 按顺序一一对应
    const fd = new FormData();
    fd.append('body', body);
    fd.append('kind', kind);
    for (const f of files) {
      fd.append('files', f.file);
      fd.append('descriptions', f.description ?? '');
    }
    return request(`/tickets/${id}/comments`, { method: 'POST', body: fd });
  },
  addAttachment: async (id, file, description) => {
    const fd = new FormData();
    fd.append('file', file);
    if (description) fd.append('description', description);
    return request(`/tickets/${id}/attachments`, { method: 'POST', body: fd });
  },
  deleteAttachment: (id) => request(`/attachments/${id}`, { method: 'DELETE' }),
  updateAttachment: (id, description) => request(`/attachments/${id}`, { method: 'PATCH', body: JSON.stringify({ description }) }),
  inbox: () => request('/inbox'),
  listUsers: () => request('/users'),
};

export type { Api, Attachment, Inbox, Member, Page, Project, Ticket, TicketDetail, User, AgentIdentity };
