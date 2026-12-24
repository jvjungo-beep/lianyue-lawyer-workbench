ALTER TABLE team_todos ADD COLUMN due_at TIMESTAMPTZ;
ALTER TABLE team_todos ADD COLUMN source TEXT NOT NULL DEFAULT 'workbench' CHECK (source IN ('workbench','wechat'));
ALTER TABLE team_todos ADD COLUMN case_name_snapshot TEXT;
