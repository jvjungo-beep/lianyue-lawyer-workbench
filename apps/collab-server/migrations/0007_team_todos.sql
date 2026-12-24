CREATE TABLE team_todos (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  todo_id TEXT NOT NULL,
  portable_case_id TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  creator_member_uuid UUID NOT NULL,
  assignee_member_uuid UUID,
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'cancelled')),
  status_version BIGINT NOT NULL DEFAULT 0 CHECK (status_version >= 0),
  current_status_event_id UUID,
  last_event_id UUID NOT NULL,
  source_daily_item_id TEXT,
  last_seq BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, todo_id),
  FOREIGN KEY (workspace_id, portable_case_id) REFERENCES case_bindings(workspace_id, portable_case_id),
  FOREIGN KEY (workspace_id, creator_member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, assignee_member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, source_daily_item_id) REFERENCES daily_log_items(workspace_id, item_id),
  UNIQUE (workspace_id, source_daily_item_id)
);

CREATE TABLE team_todo_events (
  workspace_id TEXT NOT NULL,
  todo_id TEXT NOT NULL,
  event_id UUID NOT NULL,
  collab_event_id UUID NOT NULL UNIQUE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'created', 'completed', 'reopened', 'comment', 'cancelled', 'reassigned'
  )),
  parent_status_event_id UUID,
  status_version_before BIGINT,
  status_version_after BIGINT,
  comment TEXT,
  assignee_member_uuid UUID,
  actor_member_uuid UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, todo_id, event_id),
  UNIQUE (workspace_id, event_id),
  FOREIGN KEY (workspace_id, todo_id) REFERENCES team_todos(workspace_id, todo_id),
  FOREIGN KEY (workspace_id, collab_event_id) REFERENCES collab_events(workspace_id, event_id),
  FOREIGN KEY (workspace_id, actor_member_uuid) REFERENCES members(workspace_id, member_uuid),
  FOREIGN KEY (workspace_id, assignee_member_uuid) REFERENCES members(workspace_id, member_uuid)
);

ALTER TABLE daily_log_items
  ADD CONSTRAINT daily_items_result_todo_fk
  FOREIGN KEY (workspace_id, result_todo_id) REFERENCES team_todos(workspace_id, todo_id)
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE work_logs
  ADD CONSTRAINT work_logs_source_todo_fk
  FOREIGN KEY (workspace_id, source_todo_id) REFERENCES team_todos(workspace_id, todo_id)
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE team_todos
  ADD CONSTRAINT team_todos_status_event_fk
  FOREIGN KEY (workspace_id, todo_id, current_status_event_id)
  REFERENCES team_todo_events(workspace_id, todo_id, event_id)
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE team_todos
  ADD CONSTRAINT team_todos_last_event_fk
  FOREIGN KEY (workspace_id, todo_id, last_event_id)
  REFERENCES team_todo_events(workspace_id, todo_id, event_id)
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE team_todo_events
  ADD CONSTRAINT team_todo_parent_event_fk
  FOREIGN KEY (workspace_id, todo_id, parent_status_event_id)
  REFERENCES team_todo_events(workspace_id, todo_id, event_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE team_todo_aliases (
  workspace_id TEXT NOT NULL,
  alias TEXT NOT NULL,
  todo_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, alias),
  UNIQUE (workspace_id, todo_id, alias),
  FOREIGN KEY (workspace_id, todo_id) REFERENCES team_todos(workspace_id, todo_id)
);

CREATE INDEX team_todos_case ON team_todos(workspace_id, portable_case_id, status, todo_id);
CREATE INDEX team_todo_events_stream ON team_todo_events(workspace_id, todo_id, created_at, event_id);
