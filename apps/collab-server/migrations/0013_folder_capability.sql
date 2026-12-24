-- 文件夹能力凭证授权模式（向后兼容既有 grant_list，不破坏 0001-0012）
ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS capability_edit_policy TEXT NOT NULL DEFAULT 'author_only'
    CHECK (capability_edit_policy IN ('author_only', 'all_case_holders')),
  ADD COLUMN IF NOT EXISTS unassigned_access_mode TEXT NOT NULL DEFAULT 'grant_list'
    CHECK (unassigned_access_mode IN ('active_workspace_members', 'grant_list'));

ALTER TABLE case_bindings
  ADD COLUMN IF NOT EXISTS access_mode TEXT NOT NULL DEFAULT 'grant_list'
    CHECK (access_mode IN ('grant_list', 'folder_capability')),
  ADD COLUMN IF NOT EXISTS share_key_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version > 0),
  ADD COLUMN IF NOT EXISTS business_category TEXT,
  ADD COLUMN IF NOT EXISTS key_rotated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS key_rotated_by UUID;

ALTER TABLE case_bindings
  ADD CONSTRAINT case_bindings_capability_key_chk
  CHECK (access_mode <> 'folder_capability' OR share_key_hash IS NOT NULL);

CREATE TABLE IF NOT EXISTS case_key_events (
  workspace_id TEXT NOT NULL,
  event_id UUID NOT NULL,
  portable_case_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('registered', 'rotated')),
  key_version INTEGER NOT NULL,
  actor_member_uuid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, event_id),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id),
  FOREIGN KEY (workspace_id, actor_member_uuid) REFERENCES members(workspace_id, member_uuid)
);
