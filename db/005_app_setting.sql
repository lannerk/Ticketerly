-- ============================================================================
-- 005 · 系统设置（读策略开关）+ 首个管理员
-- 读默认免登录；read_requires_auth=true 时所有 API 读要求登录（分享链接除外）。
-- 对已有库执行；新库按 001 → 005 顺序初始化，结果一致。
-- ============================================================================
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS app_setting (
  `key`        VARCHAR(64)     NOT NULL,
  value        JSON            NOT NULL,
  updated_by   BIGINT UNSIGNED NULL,
  updated_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`key`),
  CONSTRAINT fk_setting_user FOREIGN KEY (updated_by) REFERENCES app_user (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='系统级开关（目前只有读策略）；写操作记 audit_log';

INSERT INTO app_setting (`key`, value)
VALUES ('read_requires_auth', JSON_OBJECT('enabled', FALSE))
ON DUPLICATE KEY UPDATE `key` = `key`;

-- 没有任何 admin 时，把最早注册的人类提为管理员（已有库补位；新库首个注册由 API 处理）
UPDATE app_user
   SET role = 'admin'
 WHERE kind = 'human'
   AND status = 'active'
   AND id = (
     SELECT id FROM (
       SELECT id FROM app_user WHERE kind = 'human' AND status = 'active' ORDER BY id LIMIT 1
     ) first_human
   )
   AND NOT EXISTS (SELECT 1 FROM (SELECT id FROM app_user WHERE role = 'admin') any_admin);
