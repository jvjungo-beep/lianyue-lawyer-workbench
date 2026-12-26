-- 客户版对客可见性：内部日志默认留在中央但标记为不可对客，导出客户版时由双方共同过滤。
ALTER TABLE work_logs
  ADD COLUMN IF NOT EXISTS client_visible BOOLEAN NOT NULL DEFAULT true;
