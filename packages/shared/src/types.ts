import type { LitigationTemplateKey } from './litigationSchema.js';

export type PartyPosition = 'plaintiff' | 'defendant' | 'third_party' | 'appellant' | 'appellee';

export type CaseBusinessCategory = 'civil' | 'criminal' | 'retainer' | 'non_litigation';

export const CASE_BUSINESS_CATEGORY_LABELS: Record<CaseBusinessCategory, string> = {
  civil: '民事案件',
  criminal: '刑事案件',
  retainer: '常年顾问案件',
  non_litigation: '专项非诉讼法律服务案件'
};

export interface PartyInfo {
  name: string;
  aliases: string[];
  roleLabel?: string;
}

export type CaseWorkStatus = 'preparing' | 'active' | 'pending_archive' | 'archived';

export interface CaseFileNode {
  name: string;
  relPath: string;
  kind: 'directory' | 'file';
  children?: CaseFileNode[];
  docId?: string;
  ext?: string;
  sizeBytes?: number;
}

export interface CaseProfile {
  caseId: string;
  caseName: string;
  caseNumber: string;
  court: string;
  causeOfAction: string;
  stage: string;
  ourPosition: PartyPosition;
  businessCategory?: CaseBusinessCategory;
  attorney?: string;
  excluded?: boolean;
  excludedAt?: string;
  workStatus?: CaseWorkStatus;
  workingRootPath?: string;
  ourParties: PartyInfo[];
  opponentParties: PartyInfo[];
  thirdParties: PartyInfo[];
  templateKey: LitigationTemplateKey;
  autoArchiveThreshold: number;
  notes?: string;
  updatedAt: string;
}

export interface CaseSummary {
  id: string;
  name: string;
  caseNumber: string;
  court: string;
  stage?: string;
  ourPosition: PartyPosition;
  businessCategory?: CaseBusinessCategory;
  attorney?: string;
  excluded?: boolean;
  excludedAt?: string;
  workStatus?: CaseWorkStatus;
  templateKey: LitigationTemplateKey;
  rootPath: string;
  fileCount: number;
  inboxCount: number;
  createdAt: string;
  updatedAt: string;
}

export type ParseStatus = 'pending' | 'parsing' | 'ready' | 'failed';
export type ParseMethod = 'native_docx' | 'native_pdf' | 'mineru_ocr' | 'deepseek_vision' | 'libreoffice_docx' | 'plain_text' | 'manual';
export type EvidenceLocatorType = 'physical_page' | 'document_structure' | 'line_range' | 'image';

export interface DocumentPage {
  pageNumber: number;
  text: string;
  ocrCorrected?: boolean;
  locatorType?: EvidenceLocatorType;
  startLine?: number;
  endLine?: number;
}

export interface CaseDocument {
  id: string;
  caseId: string;
  folderPath: string;
  fileName: string;
  originalFileName: string;
  relPath: string;
  ext: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number;
  parseStatus: ParseStatus;
  parseMethod?: ParseMethod;
  parseError?: string;
  docType?: string;
  partyRole?: 'ours' | 'opponent' | 'court' | 'third_party' | 'unknown';
  docDate?: string;
  summary?: string;
  visualNotes?: string;
  confidence?: number;
  archiveReason?: string;
  isArchived: boolean;
  needsReview: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ArchiveProposalItem {
  docId: string;
  originalFileName: string;
  suggestedFileName: string;
  currentFolderPath: string;
  targetFolderPath: string;
  docType: string;
  partyRole: 'ours' | 'opponent' | 'court' | 'third_party' | 'unknown';
  docDate: string;
  summary: string;
  visualNotes?: string;
  confidence: number;
  reason: string;
  autoApplied: boolean;
  needsReview: boolean;
  status: 'pending' | 'confirmed' | 'reverted' | 'duplicate' | 'error';
  duplicateOfDocId?: string;
  errorMessage?: string;
}

export interface SkillInfo {
  id: string;
  name: string;
  displayName: string;
  description: string;
  source: 'builtin' | 'local';
  sourcePath: string;
  enabled: boolean;
  icon: string;
  placeholder?: string;
}

export interface ChatMessageRecord {
  id: string;
  caseId: string;
  role: 'user' | 'assistant' | 'system';
  skillId?: string;
  content: string;
  metadata?: {
    type?: 'archive_batch' | 'evidence_list' | 'normal';
    batchId?: string;
    proposals?: ArchiveProposalItem[];
    toolTrace?: Array<{ name: string; status: string; summary?: string }>;
    engineUsed?: 'dsh' | 'direct';
    modelLabel?: string;
  };
  createdAt: string;
}

export type ModelProviderKind = 'deepseek' | 'openai-compatible' | 'law-firm-intranet' | 'law-firm-extranet';

export interface RuntimeSettingsPublic {
  // Legacy DeepSeek fields retained for existing clients.
  deepseekModel: string;
  deepseekBaseUrl: string;
  hasDeepseekKey: boolean;
  chatProvider: ModelProviderKind;
  chatModel: string;
  chatBaseUrl: string;
  hasChatKey: boolean;
  visionProvider: ModelProviderKind;
  visionModel: string;
  visionBaseUrl: string;
  hasVisionKey: boolean;
  hasLawFirmKey: boolean;
  allowCloudModels: boolean;
  mineruBaseUrl: string;
  mineruMcpUrl: string;
  mineruTier: string;
  mineruOcrMode: string;
  hasMineruKey: boolean;
  hasSeparateMineruKey: boolean;
  caseStorageRoot: string;
  localSkillDirs: string[];
  agentEngine: 'dsh' | 'direct';
  hasLibreOffice: boolean;
  hasWpsOffice: boolean;
}

export interface SuggestedNewCaseInfo {
  caseName: string;
  caseNumber: string;
  court: string;
  causeOfAction: string;
  ourPosition: PartyPosition;
  ourParties: PartyInfo[];
  opponentParties: PartyInfo[];
}

export interface IntakeStagedItem {
  hearing?: NaturalDeadlineDraft & {sourcePage: number; sourceLabel?: string; quote: string};
  intakeId: string;
  originalFileName: string;
  ext: string;
  sizeBytes: number;
  pageCount: number;
  parseMethod?: ParseMethod;
  parseStatus?: ParseStatus;
  visualNotes?: string;
  extractedCaseNumber: string;
  extractedCourt: string;
  extractedParties: string[];
  extractedCauseOfAction: string;
  docType: string;
  docDate: string;
  summary: string;
  suggestedFileName: string;
  matchedCaseId: string | null;
  matchedCaseName: string | null;
  matchConfidence: number;
  matchReason: string;
  matchMethod: 'case_number' | 'parties' | 'manual' | 'llm' | 'none';
  targetFolderPath: string;
  suggestedNewCase?: SuggestedNewCaseInfo;
  status: 'staged' | 'committed' | 'error';
  committedCaseId?: string;
  committedDocId?: string;
  errorMessage?: string;
}


export type DeadlineStatus = 'pending' | 'done' | 'cancelled';

export interface DeadlineRecord {
  id: string;
  caseId: string;
  eventType: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  owner?: string;
  notes?: string;
  sourceDocId?: string;
  status: DeadlineStatus;
  result?: string;
  operationId?: string;
  remindBeforeDays?: number[];
  propertySummary?: string;
  preservationCourt?: string;
  relatedDeadlineId?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export type TaskRunStatus = 'queued' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'cancelled';

export interface TaskRunRecord {
  id: string;
  caseId: string;
  title: string;
  skillId?: string;
  status: TaskRunStatus;
  inputSummary?: string;
  outputSummary?: string;
  errorMessage?: string;
  modelLabel?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface DashboardData {
  sharedWarning?: string;
  hearingSchedule?: DeadlineRecord[];
  today: string;
  totalCases: number;
  pendingDocuments: number;
  overdueDeadlines: number;
  conflictDays: number;
  upcomingDeadlines: DeadlineRecord[];
  overdueItems: DeadlineRecord[];
  unscheduledItems: DeadlineRecord[];
  recentTasks: TaskRunRecord[];
}

export interface NaturalDeadlineDraft {
  eventType: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  owner?: string;
  notes?: string;
  remindBeforeDays?: number[];
  propertySummary?: string;
  preservationCourt?: string;
  relatedDeadlineId?: string;
}

export interface DeadlineParseResult {
  drafts: NaturalDeadlineDraft[];
  parser: 'rules' | 'model';
  modelLabel?: string;
}

export interface CaseCommandRoute {
  kind: 'deadline' | 'artifact' | 'assistant';
  skillId?: string;
  reason: string;
}

export interface ScannedCaseItem {
  id: string;
  absPath: string;
  relPath: string;
  caseName: string;
  category: CaseBusinessCategory;
  parentProject?: string;
  isIndependentSubproject: boolean;
  caseNumber?: string;
  court?: string;
  confidence: number;
  reason: string;
  fileCount: number;
  subdirCount: number;
  sampleFiles: string[];
  inspectedContent: boolean;
  needsReview: boolean;
  alreadyRegisteredCaseId?: string | null;
  /** 目录名含"结案"（未/待结案除外）时自动归类为已结案 */
  closed?: boolean;
}

export interface LocalScanCounts {
  total: number;
  civil: number;
  criminal: number;
  retainer: number;
  non_litigation: number;
}

export interface LocalScanSummary {
  rootPath: string;
  modelLabel: string;
  scannedAt: string;
  durationMs: number;
  inspectedDirCount: number;
  llmRoundCount: number;
  contentSampledCount: number;
  truncated: boolean;
  counts: LocalScanCounts;
  cases: ScannedCaseItem[];
}

export type LocalScanProgressEvent =
  | { type: 'status'; message: string; modelLabel?: string; depth?: number; inspectedDirs?: number }
  | { type: 'batch_result'; cases: ScannedCaseItem[]; counts: LocalScanCounts; inspectedDirs: number; llmRounds: number }
  | { type: 'done'; summary: LocalScanSummary }
  | { type: 'error'; message: string };

export type CaseOcrItemStatus =
  | 'done'
  | 'pending_new'
  | 'pending_updated'
  | 'pending_missing_output'
  | 'failed';

export type CaseOcrBatchKind = 'initial' | 'incremental' | 'updated';

export interface CaseOcrFileEntry {
  sourceRelPath: string;
  outputRelPath: string;
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
  firstSeenAt: string;
  lastOcrAt?: string;
  batchKind: CaseOcrBatchKind;
  pageCount?: number;
  status: CaseOcrItemStatus;
  error?: string;
  removedFromSource?: boolean;
}

export interface CaseOcrRunRecord {
  runId: string;
  startedAt: string;
  finishedAt: string;
  mode: 'initial' | 'incremental';
  detectedNewCount: number;
  convertedCount: number;
  skippedCount: number;
  failedCount: number;
  convertedFiles: string[];
  failedFiles: Array<{ sourceRelPath: string; error: string }>;
}

export interface CaseOcrStatusSummary {
  caseId: string;
  caseName: string;
  outputDirRelPath: string;
  logRelPath: string;
  running: boolean;
  totalPdfs: number;
  doneCount: number;
  pendingCount: number;
  failedCount: number;
  hasMineruKey: boolean;
  allowCloudModels: boolean;
  entries: CaseOcrFileEntry[];
  runs: CaseOcrRunRecord[];
}

export interface BusinessControlSourceInfo {
  path: string;
  name: string;
  kind: 'json' | 'xlsx' | 'csv';
  label: string;
  updatedAt: string;
  sizeBytes: number;
}

export interface BusinessControlImportItem {
  recordKey: string;
  recordId: number | string;
  caseName: string;
  caseno?: string;
  eventType: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  preservationCourt?: string;
  propertySummary?: string;
  action: 'created' | 'updated' | 'existing' | 'register-and-create' | 'skipped';
  needsCaseSelection?: boolean;
  candidateCaseIds?: string[];
  reason: string;
  targetCaseId?: string;
  targetCaseName?: string;
  skippedPast?: boolean;
}

export interface BusinessControlSyncResult {
  sourcePath: string;
  applied: boolean;
  backupPath?: string;
  total: number;
  createdCount: number;
  updatedCount: number;
  existingCount: number;
  skippedCount: number;
  needsSelectionCount: number;
  items: BusinessControlImportItem[];
}
