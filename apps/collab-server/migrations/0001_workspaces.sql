CREATE TABLE workspaces (
  workspace_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  epoch BIGINT NOT NULL DEFAULT 1 CHECK (epoch > 0),
  authz_version BIGINT NOT NULL DEFAULT 1 CHECK (authz_version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspace_heads (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(workspace_id),
  head_seq BIGINT NOT NULL DEFAULT 0 CHECK (head_seq >= 0),
  durable_seq BIGINT NOT NULL DEFAULT 0 CHECK (durable_seq >= 0 AND durable_seq <= head_seq),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
