CREATE TABLE migration_bindings (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  source_system TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_key TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, source_system, source_type, source_key),
  UNIQUE (workspace_id, target_type, target_id)
);

CREATE TABLE action_confirmations (
  workspace_id TEXT NOT NULL,
  confirmation_id UUID NOT NULL,
  member_uuid UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('delete_log', 'restore_log', 'cancel_daily_item')),
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_operation_id TEXT NOT NULL,
  target_version_set JSONB NOT NULL,
  request_operation_id TEXT NOT NULL,
  approval JSONB NOT NULL,
  epoch BIGINT NOT NULL,
  authz_version BIGINT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  consuming_operation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, confirmation_id),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, request_operation_id) REFERENCES collab_operations(workspace_id, operation_id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (workspace_id, consuming_operation_id) REFERENCES collab_operations(workspace_id, operation_id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((consumed_at IS NULL) = (consuming_operation_id IS NULL))
);

CREATE INDEX action_confirmations_target ON action_confirmations(
  workspace_id, member_uuid, action, target_type, target_id, target_operation_id
);
