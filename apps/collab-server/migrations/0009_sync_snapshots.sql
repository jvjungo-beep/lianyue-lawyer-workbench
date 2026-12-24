CREATE TABLE sync_snapshots (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  snapshot_id UUID NOT NULL,
  member_uuid UUID NOT NULL,
  epoch BIGINT NOT NULL,
  authz_version BIGINT NOT NULL,
  watermark BIGINT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('sync', 'client_report', 'log_backup')),
  scope JSONB NOT NULL,
  manifest JSONB NOT NULL,
  manifest_digest CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, snapshot_id),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid)
);

CREATE INDEX sync_snapshots_member ON sync_snapshots(workspace_id, member_uuid, created_at);
