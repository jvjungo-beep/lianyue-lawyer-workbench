CREATE TABLE daily_log_batches (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  batch_id TEXT NOT NULL,
  batch_date DATE NOT NULL,
  portable_case_id TEXT,
  creator_member_uuid UUID NOT NULL,
  assignee_member_uuid UUID,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'assigned', 'completed')),
  revision BIGINT NOT NULL CHECK (revision >= 1),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_seq BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, batch_id),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id),
  FOREIGN KEY (workspace_id, creator_member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, assignee_member_uuid) REFERENCES members(workspace_id, member_uuid),
  UNIQUE (workspace_id, batch_id, revision)
);

CREATE TABLE daily_log_items (
  workspace_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  portable_case_id TEXT,
  content TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'completed', 'cancelled')),
  revision BIGINT NOT NULL CHECK (revision >= 1),
  assignee_member_uuid UUID,
  result_log_id TEXT,
  result_todo_id TEXT,
  cancellation_reason TEXT,
  last_seq BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, batch_id, item_id),
  UNIQUE (workspace_id, item_id),
  UNIQUE (workspace_id, source_key),
  UNIQUE (workspace_id, result_log_id),
  UNIQUE (workspace_id, result_todo_id),
  FOREIGN KEY (workspace_id, batch_id) REFERENCES daily_log_batches(workspace_id, batch_id),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id),
  FOREIGN KEY (workspace_id, assignee_member_uuid) REFERENCES members(workspace_id, member_uuid)
);

ALTER TABLE daily_log_items
  ADD CONSTRAINT daily_items_result_log_fk
  FOREIGN KEY (workspace_id, result_log_id) REFERENCES work_logs(workspace_id, log_id)
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE work_logs
  ADD CONSTRAINT work_logs_source_daily_item_fk
  FOREIGN KEY (workspace_id, source_daily_item_id) REFERENCES daily_log_items(workspace_id, item_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX daily_items_batch_status ON daily_log_items(workspace_id, batch_id, status, item_id);
