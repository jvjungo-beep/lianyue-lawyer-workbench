CREATE TABLE case_bindings (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  portable_case_id TEXT NOT NULL,
  case_name TEXT NOT NULL,
  case_number TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, portable_case_id)
);

CREATE TABLE resource_grants (
  workspace_id TEXT NOT NULL,
  grant_id UUID NOT NULL,
  member_uuid UUID NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('workspace', 'case', 'log', 'todo', 'unassigned')),
  scope_id TEXT NOT NULL,
  portable_case_id TEXT,
  action TEXT NOT NULL CHECK (action IN (
    'read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
    'client_export', 'log_backup', 'assign', 'manage'
  )),
  valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_until TIMESTAMPTZ,
  granted_by UUID,
  revoked_at TIMESTAMPTZ,
  revoke_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, grant_id),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, granted_by) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id)
);

CREATE UNIQUE INDEX resource_grants_unique_active
  ON resource_grants(workspace_id, member_uuid, scope_type, scope_id, action)
  WHERE revoked_at IS NULL;
CREATE INDEX resource_grants_lookup
  ON resource_grants(workspace_id, member_uuid, scope_type, scope_id, action)
  INCLUDE (valid_from, valid_until, revoked_at);

CREATE TABLE resource_grant_events (
  workspace_id TEXT NOT NULL,
  event_id UUID NOT NULL,
  grant_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('granted', 'revoked')),
  actor_member_uuid UUID NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, event_id),
  FOREIGN KEY (workspace_id, grant_id) REFERENCES resource_grants(workspace_id, grant_id),
  FOREIGN KEY (workspace_id, actor_member_uuid) REFERENCES members(workspace_id, member_uuid)
);
