CREATE TABLE work_logs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  log_id TEXT NOT NULL,
  portable_case_id TEXT,
  case_name TEXT,
  case_number TEXT,
  log_date DATE NOT NULL,
  content TEXT,
  author_member_uuid UUID NOT NULL,
  current_revision BIGINT NOT NULL CHECK (current_revision >= 1),
  deleted BOOLEAN NOT NULL DEFAULT false,
  source_todo_id TEXT,
  source_reference TEXT,
  source_daily_item_id TEXT,
  last_seq BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (workspace_id, log_id),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id),
  FOREIGN KEY (workspace_id, author_member_uuid) REFERENCES members(workspace_id, member_uuid)
);

CREATE TABLE work_log_versions (
  workspace_id TEXT NOT NULL,
  log_id TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK (revision >= 1),
  event_id UUID NOT NULL,
  portable_case_id TEXT,
  case_name TEXT,
  case_number TEXT,
  log_date DATE NOT NULL,
  content TEXT,
  author_member_uuid UUID NOT NULL,
  operator_member_uuid UUID NOT NULL,
  deleted BOOLEAN NOT NULL,
  source_revision BIGINT,
  source_digest CHAR(64),
  reason TEXT,
  source_todo_id TEXT,
  source_reference TEXT,
  source_daily_item_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, log_id, revision),
  UNIQUE (workspace_id, event_id),
  FOREIGN KEY (workspace_id, log_id) REFERENCES work_logs(workspace_id, log_id),
  FOREIGN KEY (workspace_id, event_id) REFERENCES collab_events(workspace_id, event_id),
  FOREIGN KEY (workspace_id, author_member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, operator_member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id),
  CHECK ((deleted AND content IS NULL) OR (NOT deleted AND content IS NOT NULL))
);

ALTER TABLE work_logs
  ADD CONSTRAINT work_logs_current_version_fk
  FOREIGN KEY (workspace_id, log_id, current_revision)
  REFERENCES work_log_versions(workspace_id, log_id, revision)
  DEFERRABLE INITIALLY DEFERRED;

CREATE UNIQUE INDEX work_logs_source_todo_unique
  ON work_logs(workspace_id, source_todo_id) WHERE source_todo_id IS NOT NULL;
CREATE UNIQUE INDEX work_logs_source_reference_unique
  ON work_logs(workspace_id, source_reference) WHERE source_reference IS NOT NULL;
CREATE UNIQUE INDEX work_logs_source_daily_item_unique
  ON work_logs(workspace_id, source_daily_item_id) WHERE source_daily_item_id IS NOT NULL;
CREATE INDEX work_logs_case ON work_logs(workspace_id, portable_case_id, log_date, log_id);
CREATE INDEX work_logs_deleted ON work_logs(workspace_id, deleted, log_id) WHERE deleted;
CREATE INDEX work_log_versions_log ON work_log_versions(workspace_id, log_id, revision DESC);
