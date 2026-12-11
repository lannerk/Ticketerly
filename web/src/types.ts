// 领域类型 —— 与后端 API 契约一一对应（见 docs/api.md）
export type TicketType = 'bug' | 'idea' | 'task';
export type TicketStatus = 'open' | 'in_progress' | 'done' | 'deleted';
export type Priority = 'p0' | 'p1' | 'p2' | 'p3';
export type UserKind = 'human' | 'agent';

export interface User {
  id: number;
  username: string;
  nickname: string;
  email?: string | null;
  kind: UserKind;
  role: 'admin' | 'user';
}

export interface Label {
  id: number;
  name: string;
  color: string;
}

export interface Project {
  id: number;
  key: string;
  name: string;
  description?: string | null;
  visibility: 'internal' | 'private';
  owner: User;
  memberCount: number;
  counts: { open: number; in_progress: number; done: number; total: number };
  createdAt: string;
}

export interface Member {
  user: User;
  role: 'owner' | 'maintainer' | 'member';
  createdAt: string;
}

export interface AgentIdentity {
  id: number;
  seatKey: string;
  displayName: string;
  actor: User;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
}

export interface Ticket {
  id: number;
  key: string; // DEMO-12
  seq: number;
  projectKey: string;
  projectName: string;
  type: TicketType;
  title: string;
  /** 无标题时用描述开头（服务端算好；列表显示它） */
  excerpt?: string;
  status: TicketStatus;
  priority: Priority;
  reporter: User;
  assignee?: User | null;
  labels: Label[];
  reopenCount: number;
  commentCount: number;
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
  lastEventAt: string;
  closedAt?: string | null;
}

export interface Comment {
  id: number;
  ticketId: number;
  kind: 'comment' | 'supplement';
  body: string;
  author: User;
  attachments?: Attachment[];
  createdAt: string;
  editedAt?: string | null;
}

export type EventType =
  | 'created'
  | 'status_changed'
  | 'reopened'
  | 'assigned'
  | 'unassigned'
  | 'commented'
  | 'supplemented'
  | 'attachment_added'
  | 'attachment_removed'
  | 'title_changed'
  | 'description_changed'
  | 'type_changed'
  | 'priority_changed'
  | 'labels_changed'
  | 'deleted'
  | 'restored';

export interface TicketEvent {
  id: number;
  ticketId: number;
  type: EventType;
  actor: User;
  fromValue?: string | null;
  toValue?: string | null;
  meta?: Record<string, unknown> | null;
  commentId?: number | null;
  createdAt: string;
}

export interface Attachment {
  id: number;
  no: number; // ticket 内序号：对外显示「附件 #3」，删除不重排
  ticketId: number;
  commentId?: number | null;
  filename: string;
  mime: string;
  size: number;
  description?: string | null;
  uploader: User;
  url: string;
  createdAt: string;
}

/** 待上传的附件（粘贴板图片、拖拽文件都走这个形状） */
export interface NewAttachment {
  file: File;
  description?: string;
}

export interface TicketDetail extends Ticket {
  description: string;
  /** 分享令牌（免登录只读链接），成员可见 */
  shareToken?: string | null;
  comments: Comment[];
  events: TicketEvent[];
  attachments: Attachment[];
  watchers: User[];
  project: Project;
}

export interface TicketQuery {
  projectKey?: string;
  q?: string;
  /** fuzzy（默认，子串匹配编号/标题/描述/评论）| exact（完全相等） */
  match?: 'fuzzy' | 'exact';
  type?: TicketType | '';
  status?: TicketStatus | '';
  priority?: Priority | '';
  assignee?: 'me' | 'unassigned' | 'all' | number;
  reporter?: 'me' | number;
  label?: string;
  hasAttachment?: boolean;
  sort?: 'updated' | 'created' | 'priority';
  page?: number;
  pageSize?: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Inbox {
  assigned: Ticket[];
  reported: Ticket[];
  working: Ticket[];
}

export interface RegisterInput {
  username: string;
  nickname: string;
  password: string;
  email?: string;
}

export interface CreateTicketInput {
  projectKey: string;
  type: TicketType;
  title?: string;
  description?: string;
  priority?: Priority;
  assigneeId?: number | null;
  labels?: string[];
}

export interface SystemSettings {
  readRequiresAuth: boolean;
}

export interface Api {
  login(username: string, password: string): Promise<{ user: User; token: string }>;
  register(input: RegisterInput): Promise<{ user: User; token: string }>;
  me(): Promise<User>;
  logout(): Promise<void>;
  getSettings(): Promise<SystemSettings>;
  updateSettings(patch: SystemSettings): Promise<SystemSettings>;
  listProjects(q?: string): Promise<Project[]>;
  createProject(input: { key: string; name: string; description?: string; visibility?: 'internal' | 'private' }): Promise<Project>;
  getProject(key: string): Promise<Project & { members: Member[] }>;
  updateProject(key: string, patch: { name?: string; description?: string; visibility?: 'internal' | 'private' }): Promise<Project>;
  listMembers(key: string): Promise<Member[]>;
  addMember(key: string, userId: number): Promise<Member[]>;
  removeMember(key: string, userId: number): Promise<Member[]>;
  listAgents(key: string): Promise<AgentIdentity[]>;
  createAgent(key: string, seatKey: string, displayName: string): Promise<{ agent: AgentIdentity; token: string }>;
  revokeAgent(key: string, id: number): Promise<void>;
  /** 生成/复用免登录分享链接（真实 API 才有；mock 用本地 token 拼） */
  share(id: number): Promise<{ token: string; previewUrl: string; mdUrl: string; htmlUrl: string }>;
  listTickets(q: TicketQuery): Promise<Page<Ticket>>;
  getTicket(keyOrId: string | number): Promise<TicketDetail>;
  createTicket(input: CreateTicketInput): Promise<TicketDetail>;
  updateTicket(id: number, patch: Partial<Pick<Ticket, 'title' | 'type' | 'priority'>> & { description?: string; labels?: string[] }): Promise<TicketDetail>;
  transition(id: number, to: TicketStatus, note?: string): Promise<TicketDetail>;
  assign(id: number, userId: number | null): Promise<TicketDetail>;
  addComment(id: number, body: string, kind?: 'comment' | 'supplement', files?: NewAttachment[]): Promise<TicketDetail>;
  addAttachment(id: number, file: File, description?: string): Promise<TicketDetail>;
  deleteTicket(id: number): Promise<TicketDetail>;
  restoreTicket(id: number): Promise<TicketDetail>;
  deleteAttachment(id: number): Promise<TicketDetail>;
  /** 改附件描述（上传者或项目成员） */
  updateAttachment(id: number, description: string): Promise<TicketDetail>;
  inbox(): Promise<Inbox>;
  listUsers(): Promise<User[]>;
}
