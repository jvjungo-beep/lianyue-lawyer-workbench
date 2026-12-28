-- 旧手续与普通文档共用 doc_ 编号。保留已核对的旧链接归属和版本，换主后不再到旧址找依据。
-- 仅本机索引，不修改历史生成批次、文档登记或旧 JSON。
CREATE TABLE IF NOT EXISTS retainer_download_evidence (
  case_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (document_id)
);
