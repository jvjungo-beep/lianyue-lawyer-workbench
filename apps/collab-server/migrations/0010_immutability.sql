CREATE OR REPLACE FUNCTION reject_immutable_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER collab_events_immutable
BEFORE UPDATE OR DELETE ON collab_events
FOR EACH ROW EXECUTE FUNCTION reject_immutable_mutation();
CREATE TRIGGER work_log_versions_immutable
BEFORE UPDATE OR DELETE ON work_log_versions
FOR EACH ROW EXECUTE FUNCTION reject_immutable_mutation();
CREATE TRIGGER team_todo_events_immutable
BEFORE UPDATE OR DELETE ON team_todo_events
FOR EACH ROW EXECUTE FUNCTION reject_immutable_mutation();
CREATE TRIGGER resource_grant_events_immutable
BEFORE UPDATE OR DELETE ON resource_grant_events
FOR EACH ROW EXECUTE FUNCTION reject_immutable_mutation();
CREATE TRIGGER migration_bindings_immutable
BEFORE UPDATE OR DELETE ON migration_bindings
FOR EACH ROW EXECUTE FUNCTION reject_immutable_mutation();

CREATE OR REPLACE FUNCTION protect_operation_receipt() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status IN ('committed', 'rejected') THEN
    RAISE EXCEPTION 'Completed operation receipts are immutable';
  END IF;
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.actor_member_uuid IS DISTINCT FROM OLD.actor_member_uuid
    OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
    OR NEW.execution_id IS DISTINCT FROM OLD.execution_id
    OR NEW.operation_type IS DISTINCT FROM OLD.operation_type
    OR NEW.target_type IS DISTINCT FROM OLD.target_type
    OR NEW.target_id IS DISTINCT FROM OLD.target_id THEN
    RAISE EXCEPTION 'Operation identity and fingerprint are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER collab_operations_receipt_guard
BEFORE UPDATE OR DELETE ON collab_operations
FOR EACH ROW EXECUTE FUNCTION protect_operation_receipt();

CREATE OR REPLACE FUNCTION protect_consumed_confirmation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Consumed confirmations cannot be changed or deleted';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER action_confirmations_guard
BEFORE UPDATE OR DELETE ON action_confirmations
FOR EACH ROW EXECUTE FUNCTION protect_consumed_confirmation();
