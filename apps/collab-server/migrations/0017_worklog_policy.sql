-- 工作日志体系 M1/M2：逐版本策略、拒绝/特权、一次性确认、设备检查点与访问审计（不修改 0001–0015）
ALTER TABLE work_logs
  ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'team'
    CHECK (audience IN ('personal', 'team', 'channel'));

ALTER TABLE sync_snapshots
  ADD COLUMN IF NOT EXISTS device_id TEXT,
  ADD COLUMN IF NOT EXISTS server_instance_id TEXT,
  ADD COLUMN IF NOT EXISTS scope_digest CHAR(64),
  ADD COLUMN IF NOT EXISTS resume_cursor TEXT,
  ADD COLUMN IF NOT EXISTS protocol_version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE log_policy_versions (
  workspace_id TEXT NOT NULL,
  log_id TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK (revision >= 1),
  event_id UUID NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('personal', 'team', 'channel')),
  channel_id TEXT,
  client_visible BOOLEAN NOT NULL DEFAULT false,
  classification TEXT NOT NULL DEFAULT 'internal',
  policy_revision BIGINT NOT NULL DEFAULT 1 CHECK (policy_revision > 0),
  writer_member_uuid UUID NOT NULL,
  actor_member_uuid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, log_id, revision),
  UNIQUE (workspace_id, event_id),
  FOREIGN KEY (workspace_id, log_id, revision) REFERENCES work_log_versions(workspace_id, log_id, revision),
  FOREIGN KEY (workspace_id, event_id) REFERENCES collab_events(workspace_id, event_id),
  FOREIGN KEY (workspace_id, writer_member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, actor_member_uuid) REFERENCES members(workspace_id, member_uuid),
  CHECK ((audience = 'channel') = (channel_id IS NOT NULL))
);

CREATE INDEX log_policy_versions_log ON log_policy_versions(workspace_id, log_id, revision DESC);

CREATE TABLE case_policies (
  workspace_id TEXT NOT NULL,
  portable_case_id TEXT NOT NULL,
  owner_member_uuid UUID,
  mode TEXT NOT NULL DEFAULT 'personal' CHECK (mode IN ('personal', 'team', 'restricted')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'archived')),
  external_allowed BOOLEAN NOT NULL DEFAULT false,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, portable_case_id),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id),
  FOREIGN KEY (workspace_id, owner_member_uuid) REFERENCES members(workspace_id, member_uuid)
);

CREATE TABLE log_denies (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  deny_id UUID NOT NULL,
  subject_member_uuid UUID,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('workspace', 'case', 'log', 'channel')),
  scope_id TEXT NOT NULL,
  actions TEXT[] NOT NULL DEFAULT '{}',
  reason TEXT NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (workspace_id, deny_id),
  FOREIGN KEY (workspace_id, created_by) REFERENCES members(workspace_id, member_uuid)
);

CREATE INDEX log_denies_lookup ON log_denies(workspace_id, scope_type, scope_id, revoked_at);

CREATE TABLE log_privileges (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  privilege_id UUID NOT NULL,
  member_uuid UUID NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('workspace', 'case', 'log')),
  scope_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN (
    'read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted',
    'client_export', 'log_backup', 'mark_client', 'share_external', 'audit_read', 'ai_use'
  )),
  approval_ref TEXT,
  granted_by UUID,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_until TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, privilege_id),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, granted_by) REFERENCES members(workspace_id, member_uuid)
);

CREATE INDEX log_privileges_lookup
  ON log_privileges(workspace_id, member_uuid, scope_type, scope_id, action)
  INCLUDE (valid_from, valid_until, revoked_at);

CREATE TABLE log_change_confirmations (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  confirmation_id UUID NOT NULL,
  member_uuid UUID NOT NULL,
  device_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_operation_id TEXT NOT NULL,
  object_manifest JSONB NOT NULL,
  manifest_digest CHAR(64) NOT NULL,
  epoch BIGINT NOT NULL,
  authz_version BIGINT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  consuming_operation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, confirmation_id),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid)
);

CREATE INDEX log_change_confirmations_target
  ON log_change_confirmations(workspace_id, member_uuid, action, target_operation_id);

CREATE TABLE device_checkpoints (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  device_id TEXT NOT NULL,
  member_uuid UUID NOT NULL,
  epoch BIGINT NOT NULL,
  authz_version BIGINT NOT NULL,
  applied_cursor TEXT NOT NULL,
  watermark BIGINT NOT NULL CHECK (watermark >= 0),
  projection_digest CHAR(64) NOT NULL,
  acked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, device_id, member_uuid),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid)
);

CREATE TABLE access_audit (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  audit_event_id UUID NOT NULL,
  request_id TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_member_uuid UUID,
  device_id TEXT,
  channel TEXT NOT NULL,
  action TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('allow', 'deny')),
  reason_code TEXT NOT NULL,
  purpose TEXT,
  object_type TEXT,
  object_id TEXT,
  object_version BIGINT,
  visible_count INTEGER,
  grant_id UUID,
  policy_version_before BIGINT,
  policy_version_after BIGINT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (workspace_id, audit_event_id)
);

CREATE INDEX access_audit_query ON access_audit(workspace_id, occurred_at DESC, action);
CREATE INDEX access_audit_object ON access_audit(workspace_id, object_type, object_id, occurred_at DESC);

CREATE TABLE security_outbox (
  workspace_id TEXT NOT NULL,
  outbox_id UUID NOT NULL,
  audit_event_id UUID NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'delivered')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ,
  PRIMARY KEY (workspace_id, outbox_id),
  UNIQUE (workspace_id, audit_event_id),
  FOREIGN KEY (workspace_id, audit_event_id) REFERENCES access_audit(workspace_id, audit_event_id)
);

CREATE TRIGGER access_audit_immutable
BEFORE UPDATE OR DELETE ON access_audit
FOR EACH ROW EXECUTE FUNCTION reject_immutable_mutation();

CREATE TRIGGER log_policy_versions_immutable
BEFORE UPDATE OR DELETE ON log_policy_versions
FOR EACH ROW EXECUTE FUNCTION reject_immutable_mutation();

CREATE TRIGGER security_outbox_no_delete
BEFORE DELETE ON security_outbox
FOR EACH ROW EXECUTE FUNCTION reject_immutable_mutation();

CREATE OR REPLACE FUNCTION protect_consumed_log_confirmation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Consumed log confirmations are immutable';
  END IF;
  IF NEW.confirmation_id IS DISTINCT FROM OLD.confirmation_id
    OR NEW.member_uuid IS DISTINCT FROM OLD.member_uuid
    OR NEW.device_id IS DISTINCT FROM OLD.device_id
    OR NEW.action IS DISTINCT FROM OLD.action
    OR NEW.target_operation_id IS DISTINCT FROM OLD.target_operation_id
    OR NEW.object_manifest IS DISTINCT FROM OLD.object_manifest
    OR NEW.manifest_digest IS DISTINCT FROM OLD.manifest_digest
    OR NEW.epoch IS DISTINCT FROM OLD.epoch
    OR NEW.authz_version IS DISTINCT FROM OLD.authz_version THEN
    RAISE EXCEPTION 'Log confirmation identity is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER log_change_confirmations_guard
BEFORE UPDATE OR DELETE ON log_change_confirmations
FOR EACH ROW EXECUTE FUNCTION protect_consumed_log_confirmation();
