-- ============================================================================
-- 003 · 免登录只读分享令牌
-- 用途：把 ticket 变成「在线 Markdown / 在线 HTML」链接给 AI 或人读，不需要登录
-- 规则：令牌不可猜、可撤销（置 NULL 即失效）；只读，不泄漏 AI 令牌等私有字段
-- ============================================================================
SET NAMES utf8mb4;

ALTER TABLE ticket
  ADD COLUMN share_token CHAR(24) NULL
    COMMENT '免登录只读分享令牌；NULL = 未开启分享' AFTER seq;

ALTER TABLE ticket ADD UNIQUE KEY uk_ticket_share (share_token);
