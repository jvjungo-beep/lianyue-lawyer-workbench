-- 工作日志体系 M1：中央身份、设备会话、工作区策略与分阶段功能开关（不修改 0001–0015）
CREATE TABLE accounts (
  user_id UUID PRIMARY KEY,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject)
);

CREATE TABLE workspace_profiles (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(workspace_id),
  org_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('personal', 'team')),
  owner_user_id UUID REFERENCES accounts(user_id),
  policy_mode TEXT NOT NULL CHECK (policy_mode IN ('strict_v2', 'legacy')),
  min_protocol INTEGER NOT NULL DEFAULT 1 CHECK (min_protocol IN (1, 2)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((kind = 'personal') = (owner_user_id IS NOT NULL)),
  CHECK ((policy_mode = 'strict_v2') = (min_protocol = 2))
);

CREATE UNIQUE INDEX workspace_profiles_personal_owner
  ON workspace_profiles(owner_user_id) WHERE kind = 'personal';

-- 既有工作区明确标记为 legacy，继续使用旧协议；新严格空间只能由 V2 会话交换创建。
INSERT INTO workspace_profiles(workspace_id, org_id, kind, owner_user_id, policy_mode, min_protocol)
SELECT workspace_id, 'legacy', 'team', NULL, 'legacy', 1
FROM workspaces
ON CONFLICT (workspace_id) DO NOTHING;

CREATE TABLE member_bindings (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  member_uuid UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES accounts(user_id),
  kind TEXT NOT NULL CHECK (kind IN ('owner', 'staff', 'guest', 'operator')),
  binding_revision BIGINT NOT NULL DEFAULT 1 CHECK (binding_revision > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, member_uuid),
  UNIQUE (workspace_id, user_id),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid)
);

CREATE TABLE device_sessions (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  session_id UUID NOT NULL,
  member_uuid UUID NOT NULL,
  token_id UUID NOT NULL,
  device_id TEXT NOT NULL CHECK (char_length(device_id) BETWEEN 1 AND 160 AND device_id !~ '\s'),
  device_label TEXT,
  session_revision BIGINT NOT NULL DEFAULT 1 CHECK (session_revision > 0),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoke_reason TEXT,
  last_seen_at TIMESTAMPTZ,
  PRIMARY KEY (workspace_id, session_id),
  UNIQUE (workspace_id, member_uuid, device_id),
  FOREIGN KEY (workspace_id, member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, token_id) REFERENCES member_tokens(workspace_id, token_id)
);

CREATE INDEX device_sessions_member ON device_sessions(workspace_id, member_uuid, revoked_at);

CREATE TABLE workspace_feature_flags (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  flag TEXT NOT NULL CHECK (flag IN ('personalSync', 'teamLogs', 'caseChannels', 'importEnabled')),
  enabled BOOLEAN NOT NULL DEFAULT false,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, flag)
);

-- 登录断言一次性 nonce：同 issuer+nonce 只能消费一次，防重放。
CREATE TABLE identity_assertion_nonces (
  issuer TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, nonce)
);

CREATE INDEX identity_assertion_nonces_expiry ON identity_assertion_nonces(expires_at);
