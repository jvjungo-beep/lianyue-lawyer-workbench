CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  member_uuid UUID NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'lawyer', 'assistant', 'read_only')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'left')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, member_uuid)
);

CREATE TABLE member_tokens (
  workspace_id TEXT NOT NULL,
  token_id UUID NOT NULL,
  member_uuid UUID NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, token_id),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid)
);

CREATE INDEX member_tokens_lookup ON member_tokens(token_hash, workspace_id)
  WHERE revoked_at IS NULL;
