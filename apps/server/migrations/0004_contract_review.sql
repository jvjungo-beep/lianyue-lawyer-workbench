-- 模块 4 迁移 0004：合同审查记录与未委托客户的临时项目（D-D3 / D-D4）
-- 约定：仅新增表与索引、幂等；临时项目绝不自动写入 cases 表；
-- 只有律师显式确认转正后，才关联已有案件或新建/归入常年顾问容器。

CREATE TABLE IF NOT EXISTS temp_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  client_name TEXT NOT NULL DEFAULT '',
  original_file_name TEXT NOT NULL,
  original_sha256 TEXT NOT NULL,
  original_file_path TEXT NOT NULL,
  temp_root_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  converted_case_id TEXT,
  converted_case_name TEXT NOT NULL DEFAULT '',
  conversion_mode TEXT,
  converted_artifacts_json TEXT NOT NULL DEFAULT '[]',
  converted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_temp_projects_status_created
  ON temp_projects(status, created_at DESC);

CREATE TABLE IF NOT EXISTS contract_reviews (
  id TEXT PRIMARY KEY,
  temp_project_id TEXT NOT NULL REFERENCES temp_projects(id) ON DELETE RESTRICT,
  case_id TEXT REFERENCES cases(id) ON DELETE SET NULL,
  role TEXT NOT NULL,
  review_mode TEXT NOT NULL,
  contract_type TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  error TEXT,
  original_file_name TEXT NOT NULL,
  original_sha256 TEXT NOT NULL,
  report_path TEXT NOT NULL DEFAULT '',
  redline_path TEXT NOT NULL DEFAULT '',
  clean_path TEXT NOT NULL DEFAULT '',
  redline_sha256 TEXT NOT NULL DEFAULT '',
  clean_sha256 TEXT NOT NULL DEFAULT '',
  risks_json TEXT NOT NULL DEFAULT '[]',
  skipped_json TEXT NOT NULL DEFAULT '[]',
  report_json TEXT NOT NULL DEFAULT '{}',
  applied INTEGER NOT NULL DEFAULT 0,
  appended INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_contract_reviews_temp_created
  ON contract_reviews(temp_project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_contract_reviews_case_created
  ON contract_reviews(case_id, created_at DESC);
