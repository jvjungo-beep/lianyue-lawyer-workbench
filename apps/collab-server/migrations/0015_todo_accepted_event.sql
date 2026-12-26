-- R09：当前受派人接手确认（只推进状态版本，不办结，不改变负责人）。
ALTER TABLE team_todo_events DROP CONSTRAINT IF EXISTS team_todo_events_event_type_check;
ALTER TABLE team_todo_events ADD CONSTRAINT team_todo_events_event_type_check CHECK (event_type IN (
  'created', 'accepted', 'completed', 'reopened', 'comment', 'cancelled', 'reassigned'
));
