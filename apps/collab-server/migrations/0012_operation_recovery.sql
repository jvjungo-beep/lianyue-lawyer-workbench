ALTER TABLE collab_operations
  ADD COLUMN lease_expires_at TIMESTAMPTZ,
  ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  ADD COLUMN last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN reconciliation_reason TEXT;

ALTER TABLE collab_operations DROP CONSTRAINT collab_operations_status_check;
ALTER TABLE collab_operations
  ADD CONSTRAINT collab_operations_status_check
  CHECK (status IN ('processing', 'committed', 'rejected', 'unknown'));

CREATE INDEX collab_operations_recovery
  ON collab_operations(workspace_id, status, lease_expires_at)
  WHERE status = 'processing';

CREATE OR REPLACE FUNCTION protect_operation_receipt() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status IN ('committed', 'rejected', 'unknown') THEN
    RAISE EXCEPTION 'Completed or uncertain operation receipts are immutable';
  END IF;
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.actor_member_uuid IS DISTINCT FROM OLD.actor_member_uuid
    OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
    OR NEW.operation_type IS DISTINCT FROM OLD.operation_type
    OR NEW.target_type IS DISTINCT FROM OLD.target_type
    OR NEW.target_id IS DISTINCT FROM OLD.target_id THEN
    RAISE EXCEPTION 'Operation identity and fingerprint are immutable';
  END IF;
  IF NEW.execution_id IS DISTINCT FROM OLD.execution_id
    AND (OLD.status <> 'processing' OR NEW.status <> 'processing') THEN
    RAISE EXCEPTION 'Only a processing lease attempt can change execution identity';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
