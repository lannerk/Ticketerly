-- ============================================================================
-- 002 · 附件编号（「附件 #3」）
-- 为什么：附件描述、评论、AI 的引用都要有一个稳定编号；
--         删掉的附件不重排（否则历史描述里的「附件 3」会指到别的东西）。
-- 对已有库执行；新库按 001 → 002 顺序初始化，结果一致。
-- ============================================================================
SET NAMES utf8mb4;

ALTER TABLE attachment
  ADD COLUMN seq INT UNSIGNED NOT NULL DEFAULT 0
    COMMENT 'ticket 内序号，对外显示「附件 #n」；删除不重排' AFTER ticket_id;

UPDATE attachment a
  JOIN (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY ticket_id ORDER BY id) AS rn
    FROM attachment
  ) t ON a.id = t.id
SET a.seq = t.rn;

ALTER TABLE attachment ADD UNIQUE KEY uk_att_seq (ticket_id, seq);
