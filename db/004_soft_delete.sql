-- ============================================================================
-- 004 · 软删除 + 事件类型
-- 删除 = status='deleted'（数据保留，可恢复）；不物理删除
-- ============================================================================
SET NAMES utf8mb4;

ALTER TABLE ticket
  MODIFY COLUMN status ENUM('open','in_progress','done','deleted') NOT NULL DEFAULT 'open';

ALTER TABLE ticket
  ADD COLUMN deleted_at DATETIME NULL COMMENT '软删除时间；恢复时清空' AFTER closed_at;

ALTER TABLE ticket_event
  MODIFY COLUMN type ENUM(
    'created','status_changed','reopened','assigned','unassigned',
    'commented','supplemented','attachment_added','attachment_removed',
    'title_changed','description_changed','type_changed','priority_changed',
    'labels_changed','watcher_added','deleted','restored'
  ) NOT NULL;
