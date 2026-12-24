export const MIGRATION_FIXTURE_MARKER = '.synthetic-collab-fixture.json';

export type MigrationCategory = 'allowed_shared' | 'retained_private' | 'quarantined' | 'duplicate' | 'conflict';

export type MigrationEntityType =
  | 'case_log'
  | 'daily_batch'
  | 'daily_item'
  | 'team_log_outbox'
  | 'team_log_cache'
  | 'team_log_markdown'
  | 'team_log_event'
  | 'team_todo_item'
  | 'team_todo_event'
  | 'team_todo_cache'
  | 'member_identity'
  | 'member_alias'
  | 'case_identity'
  | 'case_alias'
  | 'case_metadata'
  | 'sync_artifact';

/**
 * Every path is resolved beneath fixtureRoot. There are deliberately no defaults for
 * user storage, Nutstore roots, the main database, or a central service.
 */
export interface MigrationFixtureInput {
  fixtureRoot: string;
  sourceId: string;
  sqlitePath: string;
  teamLogRoots?: readonly string[];
  teamTodoRoots?: readonly string[];
  caseMetadataRoots?: readonly string[];
  todoCachePaths?: readonly string[];
  /** Explicit sharing decisions only; names, case names and content never imply sharing. */
  sharedCaseLogIds?: readonly string[];
  sharedDailyItemIds?: readonly string[];
  maxFileBytes?: number;
}

export interface MigrationCategoryCount {
  total: number;
  allowedShared: number;
  retainedPrivate: number;
  quarantined: number;
  duplicate: number;
  conflict: number;
  sha256: string;
}

export interface MigrationManifestEntry {
  recordId: string;
  entityType: MigrationEntityType;
  category: MigrationCategory;
  /** SHA-256 of source bytes (files) or canonical row JSON (SQLite). Null means not read. */
  sha256: string | null;
  /** SHA-256 of parsed semantic content, used only for duplicate/conflict comparison. */
  semanticSha256: string | null;
  sizeBytes: number;
  reasons: string[];
  operationHash?: string;
  parentOperationHash?: string;
  changeKind?: 'create' | 'update' | 'withdraw';
  outboxState?: 'pending' | 'published' | 'cancelled' | 'unknown';
}

/** Stable, pseudonymous mapping. It contains no source paths, names, case titles or content. */
export interface ReplayMapping {
  recordId: string;
  sourceEntityHash: string;
  targetEntityId: string;
  targetOperationId: string;
  parentTargetOperationId?: string;
  sourceSha256: string;
  action: 'import' | 'import_withdrawal';
}

export interface MigrationDiagnostic {
  code: string;
  recordId?: string;
  entityType?: MigrationEntityType;
  message: string;
}

export interface MigrationSourcePresence {
  source: 'sqlite' | 'team_log' | 'team_todo' | 'case_metadata' | 'todo_cache';
  present: boolean;
  /** Missing input is disclosed, never converted into a deletion. */
  missingIsNotDeletion: true;
}

export interface MigrationDryRunReport {
  schemaVersion: 1;
  dryRun: true;
  centralWrites: 0;
  sourceId: string;
  fixtureSha256: string;
  manifestSha256: string;
  deletionCandidates: [];
  missingPolicy: 'absence_is_not_deletion';
  identityPolicy: 'no_name_or_case_name_auto_merge';
  sources: MigrationSourcePresence[];
  summary: Array<MigrationCategoryCount & { sourceId: string; entityType: MigrationEntityType }>;
  manifest: MigrationManifestEntry[];
  replayMappings: ReplayMapping[];
  diagnostics: MigrationDiagnostic[];
}
