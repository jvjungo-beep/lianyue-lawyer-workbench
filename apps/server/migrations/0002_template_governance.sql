-- 模块 5 迁移 0002：程序性材料模板生成留痕迁入本机 SQLite
-- 约定：仅新增表与索引、幂等；旧 JSON 留痕由 templateRegistry 在读取时无损回填；
-- 本表是单机私有数据，严禁放入坚果云同步目录。

CREATE TABLE IF NOT EXISTS template_generation_records (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL,
  registry_version TEXT NOT NULL DEFAULT '',
  template_snapshot_json TEXT NOT NULL DEFAULT '[]',
  inputs_snapshot_json TEXT NOT NULL DEFAULT '{}',
  output_files_json TEXT NOT NULL DEFAULT '[]',
  batch_dir_rel_path TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_template_generation_case_created
  ON template_generation_records(case_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_template_generation_created
  ON template_generation_records(created_at DESC);
