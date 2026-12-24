CREATE TABLE collab_operations (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  operation_id TEXT NOT NULL,
  actor_member_uuid UUID NOT NULL,
  operation_type TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  original_epoch BIGINT NOT NULL,
  request_authz_version BIGINT NOT NULL,
  request_fingerprint CHAR(64) NOT NULL,
  execution_id UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'committed', 'rejected')),
  receipt JSONB,
  last_seq BIGINT,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  PRIMARY KEY (workspace_id, operation_id),
  FOREIGN KEY (workspace_id, actor_member_uuid) REFERENCES members(workspace_id, member_uuid),
  CHECK ((status = 'committed') = (receipt IS NOT NULL)),
  CHECK (last_seq IS NULL OR last_seq >= 0)
);

CREATE INDEX collab_operations_actor ON collab_operations(workspace_id, actor_member_uuid, created_at);

CREATE TABLE collab_events (
  workspace_id TEXT NOT NULL,
  seq BIGINT NOT NULL CHECK (seq > 0),
  event_id UUID NOT NULL,
  transaction_id UUID NOT NULL,
  transaction_index INTEGER NOT NULL CHECK (transaction_index > 0),
  transaction_count INTEGER NOT NULL CHECK (transaction_count > 0),
  operation_id TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  previous_revision BIGINT,
  new_revision BIGINT,
  action TEXT NOT NULL,
  actor_member_uuid UUID NOT NULL,
  payload JSONB NOT NULL,
  committed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, seq),
  UNIQUE (workspace_id, event_id),
  UNIQUE (workspace_id, transaction_id, transaction_index),
  FOREIGN KEY (workspace_id, operation_id) REFERENCES collab_operations(workspace_id, operation_id),
  FOREIGN KEY (workspace_id, actor_member_uuid) REFERENCES members(workspace_id, member_uuid)
);

CREATE INDEX collab_events_transaction ON collab_events(workspace_id, transaction_id, transaction_index);
CREATE INDEX collab_events_object ON collab_events(workspace_id, object_type, object_id, seq);
CREATE INDEX collab_events_operation ON collab_events(workspace_id, operation_id);
