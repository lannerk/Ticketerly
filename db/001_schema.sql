-- ============================================================================
-- Ticketerly · 初始表结构（MySQL 8.4 LTS）
-- 约定：库 = ticket，字符集 = utf8mb4 / utf8mb4_0900_ai_ci，时间统一存 UTC+8 的 DATETIME
-- 编号：项目 key（如 DEMO）+ ticket 项目内 seq（如 DEMO-12）
-- 所有「谁做的」都落到 app_user（人 kind=human / AI kind=agent），timeline 才统一
-- ============================================================================
SET NAMES utf8mb4;

-- ---------------------------------------------------------------------------
-- 用户：人类注册；AI 身份由项目令牌自动创建（kind=agent，没有密码）
-- ---------------------------------------------------------------------------
CREATE TABLE app_user (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  username       VARCHAR(32)     NOT NULL COMMENT '登录名，小写字母数字下划线',
  nickname       VARCHAR(32)     NOT NULL COMMENT '显示名',
  email          VARCHAR(128)    NULL     COMMENT '可选',
  password_hash  VARCHAR(255)    NULL     COMMENT 'argon2id；agent 为空',
  kind           ENUM('human','agent') NOT NULL DEFAULT 'human',
  role           ENUM('admin','user')  NOT NULL DEFAULT 'user',
  status         ENUM('active','disabled') NOT NULL DEFAULT 'active',
  last_login_at  DATETIME        NULL,
  created_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_user_username (username),
  UNIQUE KEY uk_user_email (email),
  KEY idx_user_kind (kind, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='人 + AI 身份（统一 actor）';

-- ---------------------------------------------------------------------------
-- 项目：key 是给人看的稳定短码；seq_counter 是 ticket 发号器（原子自增）
-- ---------------------------------------------------------------------------
CREATE TABLE project (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `key`        VARCHAR(8)      NOT NULL COMMENT '2-8 位大写字母/数字，如 DEMO',
  name         VARCHAR(64)     NOT NULL,
  description  TEXT            NULL,
  visibility   ENUM('internal','private') NOT NULL DEFAULT 'internal'
               COMMENT 'internal=登录即可见可提；private=仅成员',
  owner_id     BIGINT UNSIGNED NOT NULL,
  seq_counter  INT UNSIGNED    NOT NULL DEFAULT 0 COMMENT '已发出的 ticket 序号',
  settings     JSON            NULL COMMENT '席位关注规则、标签默认集等',
  archived_at  DATETIME        NULL,
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_project_key (`key`),
  KEY idx_project_owner (owner_id),
  CONSTRAINT fk_project_owner FOREIGN KEY (owner_id) REFERENCES app_user (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE project_member (
  project_id BIGINT UNSIGNED NOT NULL,
  user_id    BIGINT UNSIGNED NOT NULL,
  role       ENUM('owner','maintainer','member') NOT NULL DEFAULT 'member',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (project_id, user_id),
  KEY idx_member_user (user_id),
  CONSTRAINT fk_member_project FOREIGN KEY (project_id) REFERENCES project (id) ON DELETE CASCADE,
  CONSTRAINT fk_member_user    FOREIGN KEY (user_id)    REFERENCES app_user (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- AI 固定身份：一个项目一个席位一个身份（developer / reviewer / supervisor / maintainer）
-- 令牌只存 sha256，明文只在创建那一刻返回一次
-- ---------------------------------------------------------------------------
CREATE TABLE project_agent (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  project_id    BIGINT UNSIGNED NOT NULL,
  seat_key      VARCHAR(32)     NOT NULL COMMENT 'developer/reviewer/supervisor/maintainer/自定义',
  display_name  VARCHAR(64)     NOT NULL,
  actor_user_id BIGINT UNSIGNED NOT NULL COMMENT '对应 app_user(kind=agent)',
  token_hash    CHAR(64)        NOT NULL COMMENT 'sha256(token)',
  token_prefix  VARCHAR(16)     NOT NULL COMMENT 'tkp_<key>_<seat>_ 便于识别',
  scopes        JSON            NULL COMMENT '细粒度开关，默认按席位档',
  last_used_at  DATETIME        NULL,
  revoked_at    DATETIME        NULL,
  created_by    BIGINT UNSIGNED NULL,
  created_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_agent_seat (project_id, seat_key),
  UNIQUE KEY uk_agent_user (actor_user_id),
  KEY idx_agent_token (token_hash),
  CONSTRAINT fk_agent_project FOREIGN KEY (project_id)    REFERENCES project (id)  ON DELETE CASCADE,
  CONSTRAINT fk_agent_user    FOREIGN KEY (actor_user_id) REFERENCES app_user (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- 标签（按项目隔离）
-- ---------------------------------------------------------------------------
CREATE TABLE label (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  project_id BIGINT UNSIGNED NOT NULL,
  name       VARCHAR(32)     NOT NULL,
  color      VARCHAR(16)     NOT NULL DEFAULT 'default',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_label (project_id, name),
  CONSTRAINT fk_label_project FOREIGN KEY (project_id) REFERENCES project (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- Ticket 主体
-- 状态语义：open=打开 / in_progress=处理中 / done=结束
-- 「重开」不是状态，是 done -> open 的一次事件（reopen_count 计数，事件留在 timeline）
-- ---------------------------------------------------------------------------
CREATE TABLE ticket (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  project_id       BIGINT UNSIGNED NOT NULL,
  seq              INT UNSIGNED    NOT NULL COMMENT '项目内序号，对外显示 KEY-seq',
  type             ENUM('bug','idea','task') NOT NULL,
  title            VARCHAR(200)    NOT NULL,
  description      MEDIUMTEXT      NULL COMMENT 'markdown',
  status           ENUM('open','in_progress','done') NOT NULL DEFAULT 'open',
  priority         ENUM('p0','p1','p2','p3') NOT NULL DEFAULT 'p2',
  reporter_id      BIGINT UNSIGNED NOT NULL,
  assignee_id      BIGINT UNSIGNED NULL COMMENT '执行者，可以是 AI 身份',
  reopen_count     INT UNSIGNED    NOT NULL DEFAULT 0,
  comment_count    INT UNSIGNED    NOT NULL DEFAULT 0,
  attachment_count INT UNSIGNED    NOT NULL DEFAULT 0,
  last_event_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '列表按活跃度排序',
  closed_at        DATETIME        NULL,
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_ticket_seq (project_id, seq),
  KEY idx_ticket_list   (project_id, status, last_event_at),
  KEY idx_ticket_type   (project_id, type, status, last_event_at),
  KEY idx_ticket_assign (assignee_id, status, last_event_at),
  KEY idx_ticket_report (reporter_id, created_at),
  KEY idx_ticket_created (project_id, created_at),
  FULLTEXT KEY ft_ticket (title, description) WITH PARSER ngram,
  CONSTRAINT fk_ticket_project  FOREIGN KEY (project_id)  REFERENCES project (id)  ON DELETE CASCADE,
  CONSTRAINT fk_ticket_reporter FOREIGN KEY (reporter_id) REFERENCES app_user (id),
  CONSTRAINT fk_ticket_assignee FOREIGN KEY (assignee_id) REFERENCES app_user (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE ticket_label (
  ticket_id BIGINT UNSIGNED NOT NULL,
  label_id  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (ticket_id, label_id),
  KEY idx_tl_label (label_id),
  CONSTRAINT fk_tl_ticket FOREIGN KEY (ticket_id) REFERENCES ticket (id) ON DELETE CASCADE,
  CONSTRAINT fk_tl_label  FOREIGN KEY (label_id)  REFERENCES label (id)  ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE ticket_watcher (
  ticket_id BIGINT UNSIGNED NOT NULL,
  user_id   BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (ticket_id, user_id),
  KEY idx_tw_user (user_id),
  CONSTRAINT fk_tw_ticket FOREIGN KEY (ticket_id) REFERENCES ticket (id)  ON DELETE CASCADE,
  CONSTRAINT fk_tw_user   FOREIGN KEY (user_id)   REFERENCES app_user (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- 评论 / 补充：kind=supplement 表示「补充说明」（创建者与执行者都能发）
-- ---------------------------------------------------------------------------
CREATE TABLE comment (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_id  BIGINT UNSIGNED NOT NULL,
  author_id  BIGINT UNSIGNED NOT NULL,
  kind       ENUM('comment','supplement') NOT NULL DEFAULT 'comment',
  body       MEDIUMTEXT      NOT NULL COMMENT 'markdown',
  edited_at  DATETIME        NULL,
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_comment_ticket (ticket_id, id),
  FULLTEXT KEY ft_comment (body) WITH PARSER ngram,
  CONSTRAINT fk_comment_ticket FOREIGN KEY (ticket_id) REFERENCES ticket (id)  ON DELETE CASCADE,
  CONSTRAINT fk_comment_author FOREIGN KEY (author_id) REFERENCES app_user (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- 附件：文件落本地卷（默认 /data/uploads），库里只存相对 key
-- ---------------------------------------------------------------------------
CREATE TABLE attachment (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_id   BIGINT UNSIGNED NOT NULL,
  comment_id  BIGINT UNSIGNED NULL COMMENT '挂在某条评论上时填',
  uploader_id BIGINT UNSIGNED NOT NULL,
  filename    VARCHAR(255)    NOT NULL COMMENT '原始文件名',
  mime        VARCHAR(128)    NOT NULL,
  size        BIGINT UNSIGNED NOT NULL,
  sha256      CHAR(64)        NOT NULL,
  storage_key VARCHAR(255)    NOT NULL COMMENT 'projects/<KEY>/<yyyy>/<mm>/<sha>.<ext>',
  description VARCHAR(255)    NULL COMMENT '附件描述',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_att_ticket (ticket_id, id),
  CONSTRAINT fk_att_ticket FOREIGN KEY (ticket_id) REFERENCES ticket (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- Timeline：一条事件一行；评论本身也有一条 type=commented 的事件（带 comment_id）
-- 附件在 meta 里带 attachment_id，前端按时间合并渲染
-- ---------------------------------------------------------------------------
CREATE TABLE ticket_event (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_id  BIGINT UNSIGNED NOT NULL,
  actor_id   BIGINT UNSIGNED NOT NULL,
  type       ENUM('created','status_changed','reopened','assigned','unassigned',
                  'commented','supplemented','attachment_added','attachment_removed',
                  'title_changed','description_changed','type_changed','priority_changed',
                  'labels_changed','watcher_added') NOT NULL,
  from_value VARCHAR(64)     NULL,
  to_value   VARCHAR(64)     NULL,
  meta       JSON            NULL,
  comment_id BIGINT UNSIGNED NULL,
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_event_ticket (ticket_id, id),
  KEY idx_event_actor  (actor_id, created_at),
  CONSTRAINT fk_event_ticket FOREIGN KEY (ticket_id) REFERENCES ticket (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_actor  FOREIGN KEY (actor_id)  REFERENCES app_user (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- AI 重试同一请求只产生一条结果（MCP 客户端超时重发很常见）
-- ---------------------------------------------------------------------------
CREATE TABLE idempotency_key (
  `key`       VARCHAR(64)     NOT NULL COMMENT 'actor_id + client_request_id 的哈希',
  actor_id    BIGINT UNSIGNED NOT NULL,
  endpoint    VARCHAR(64)     NOT NULL,
  response    JSON            NOT NULL,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`key`),
  KEY idx_idem_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- 审计：登录、项目设置、令牌这些「不在 ticket 上」的动作
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_id   BIGINT UNSIGNED NULL,
  action     VARCHAR(64)     NOT NULL,
  target     VARCHAR(128)    NULL,
  ip         VARCHAR(45)     NULL,
  detail     JSON            NULL,
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_audit_actor (actor_id, created_at),
  KEY idx_audit_action (action, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
