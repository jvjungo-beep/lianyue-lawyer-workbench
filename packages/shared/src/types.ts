import type { LitigationTemplateKey } from './litigationSchema.js';

export type PartyPosition = 'plaintiff' | 'defendant' | 'third_party' | 'appellant' | 'appellee';

export type CaseBusinessCategory = 'civil' | 'criminal' | 'retainer' | 'non_litigation' | 'bankruptcy';

export const CASE_BUSINESS_CATEGORY_LABELS: Record<CaseBusinessCategory, string> = {
  civil: '民事案件',
  criminal: '刑事案件',
  retainer: '常年顾问案件',
  non_litigation: '专项非诉讼法律服务案件',
  bankruptcy: '破产案件'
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
  /** 律师明确修改过工作状态后，目录命名只作为默认规则，不再覆盖人工选择。 */
  workStatusManuallySet?: boolean;
  closedDate?: string;
  workingRootPath?: string;
  /** 正式归档编号与时间；旧按钮遗留的无编号 archived 不会被当作正式归档。 */
  archiveNo?: string;
  archivedAt?: string;
  ourParties: PartyInfo[];
  opponentParties: PartyInfo[];
  thirdParties: PartyInfo[];
  templateKey: LitigationTemplateKey;
  autoArchiveThreshold: number;
  notes?: string;
  updatedAt: string;
}

export interface CaseArchiveChecklist {
  caseId: string;
  caseName: string;
  caseNumber: string;
  workStatus: CaseWorkStatus;
  closedDate?: string;
  responsibleAttorney?: string;
  archiveLocation: string;
  generatedAt: string;
  checklistDigest: string;
  ready: boolean;
  blockers: Array<{ code: string; message: string }>;
  warnings: Array<{ code: string; message: string }>;
  deliverables: Array<{ documentId: string; fileName: string; relPath: string; sha256: string; sizeBytes: number }>;
  snapshot: {
    rootPath: string;
    profileUpdatedAt: string;
    files: Array<{ documentId: string; relPath: string; sha256: string; sizeBytes: number; exists: boolean; digestMatches: boolean }>;
  };
}

export interface CaseArchivePreview {
  previewId: string;
  caseId: string;
  checklistDigest: string;
  expiresAt: string;
  checklist: CaseArchiveChecklist;
}

export interface CaseArchiveRecord {
  archiveNo: string;
  caseId: string;
  checklistDigest: string;
  location: string;
  snapshot: CaseArchiveChecklist['snapshot'];
  createdAt: string;
  status: 'archived' | 'reopened';
  reopenedAt?: string;
  reopenReason?: string;
}

export interface CaseArchiveConfirmResult {
  caseId: string;
  archiveNo: string;
  archivedAt: string;
  checklistDigest: string;
  record: CaseArchiveRecord;
  profile: CaseProfile;
  replayed?: boolean;
}

export interface CaseMetadataIssue {
  caseId?: string;
  rootPath?: string;
  message: string;
}

export interface PortableMetadataExportResult {
  ok: true;
  dryRun: boolean;
  checked: number;
  written: number;
  skippedNewer: number;
  skippedMissing: number;
  missing: CaseMetadataIssue[];
  conflicts: CaseMetadataIssue[];
  errors: CaseMetadataIssue[];
  samples: string[];
}

export interface PortableMetadataRebuildResult {
  ok: true;
  dryRun: boolean;
  casesChecked: number;
  metadataFiles: number;
  bound: number;
  created: number;
  pathUpdated: number;
  skipped: number;
  conflicts: CaseMetadataIssue[];
  errors: CaseMetadataIssue[];
  samples: string[];
  roots: string[];
}

export interface ContractReviewCandidate {
  caseId: string;
  caseName: string;
  rootPath: string;
  businessCategory?: CaseBusinessCategory;
  workStatus?: CaseWorkStatus;
  /** 清理前冻结的影响清单摘要，确认时必须原样提交。 */
  impactDigest?: string;
  willRename?: boolean;
  newFolderName?: string;
}

export interface ContractReviewCleanupResult {
  ok: true;
  dryRun: boolean;
  total: number;
  candidates: ContractReviewCandidate[];
  dismissed: Array<{
    caseId: string;
    caseName: string;
    /** 移出并完成类型标记处理后磁盘上的最终目录。 */
    rootPath: string;
    originalRootPath?: string;
    folderRename?: FolderRenameResult;
  }>;
  failed: Array<{ caseId: string; caseName: string; error: string }>;
}

export interface NutstoreSyncRoot {
  path: string;
  name: string;
  kind: 'nutstore' | 'storage';
  available: boolean;
}

export interface NutstoreRootDiscovery {
  ok: true;
  source: 'nutstore-db' | 'fallback';
  dbPath?: string;
  roots: NutstoreSyncRoot[];
  warnings: string[];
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
  status: 'pending' | 'confirmed' | 'reverted' | 'duplicate' | 'error' | 'removed';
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

export type ChatMessageChannel = 'assistant' | 'todos_logs';

export interface ChatPendingApprovalSummary {
  approvalId: string;
  tool: string;
  summary: string;
  items: Array<{ kind: 'deadline' | 'log'; id: string; title: string; date?: string }>;
}

export interface ChatThreadRecord {
  id: string;
  caseId: string;
  channel: ChatMessageChannel;
  title: string;
  messageCount: number;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageRecord {
  id: string;
  caseId: string;
  channel?: ChatMessageChannel;
  threadId?: string;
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
    pendingApprovals?: ChatPendingApprovalSummary[];
    /** 请求与结果关联的草稿、引用与操作号，供迟到结果只标记捕获版本。 */
    clientContext?: {
      draftId?: string;
      draftRevision?: number;
      operationId?: string;
      referencedDocIds?: string[];
      threadId?: string;
    };
  };
  createdAt: string;
}

export type ModelProviderKind = 'deepseek' | 'openai-compatible' | 'law-firm-intranet' | 'law-firm-extranet';
/** 律所 Qwen4 思考档位：off 在请求层映射为 none，另支持 low/high/xhigh；不支持 medium。 */
export type QwenReasoningEffort = 'off' | 'low' | 'high' | 'xhigh';
/** DeepSeek 官方模型思考档位：off 关闭思考，low/high/max 为思考强度。 */
export type DeepSeekReasoningEffort = 'off' | 'low' | 'high' | 'max';

export interface RuntimeSettingsPublic {
  // Legacy DeepSeek fields retained for existing clients.
  deepseekModel: string;
  deepseekBaseUrl: string;
  hasDeepseekKey: boolean;
  chatProvider: ModelProviderKind;
  chatModel: string;
  chatBaseUrl: string;
  /** 对话模型上下文窗口（tokens），dsh 内核据此计算自动压缩阈值。 */
  chatContextWindow: number;
  /** 律所 Qwen 直连与 dsh 共用的思考档位。 */
  qwenReasoningEffort: QwenReasoningEffort;
  /** DeepSeek 官方模型的思考档位（off/low/high/max），默认 off。 */
  deepseekReasoningEffort: DeepSeekReasoningEffort;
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
  /** 仅启动环境 KINGLEX_ENABLED=1 时为 true；前端缺省也必须视为关闭。 */
  kinglexEnabled: boolean;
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

/** Explicit preservation expiry printed on a court notice (never computed). */
export interface PreservationExpiryDraft {
  eventDate: string;
  quote: string;
  sourcePage: number;
  sourceLabel?: string;
  propertySummary?: string;
  preservationCourt?: string;
  /** 首次核对时持久化的稳定候选 ID（同案 + 材料指纹 + 类型 + 候选 ID 共同定位）。 */
  candidateId?: string;
}

export interface IntakeStagedItem {
  hearing?: NaturalDeadlineDraft & {sourcePage: number; sourceLabel?: string; quote: string; candidateId?: string};
  /** All explicit 查封/冻结到期日 found on the document, for optional reminders. */
  preservationExpiries?: PreservationExpiryDraft[];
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
  /** 上诉相关自动候选（含需人工核实送达日标记），供确认前逐项展示。 */
  appeal?: {
    eventDate: string;
    baseDate: string;
    days: number;
    receiptDateConfirmed?: boolean;
    title: string;
    notes?: string;
    remindBeforeDays?: number[];
    candidateId?: string;
  };
  status: 'pending_analysis' | 'staged' | 'committed' | 'error';
  committedCaseId?: string;
  committedDocId?: string;
  errorMessage?: string;
  /** 以下为暂存元数据：重开收件箱显示原始名称、时间、来源与分析状态。 */
  createdAt?: string;
  source?: 'paste' | 'upload' | 'sms' | 'wechat';
  sourceName?: string;
  operationId?: string;
  contentDigest?: string;
  /** 原文已按原字节留存本机，分析使用规范化副本，不覆盖原字节。 */
  rawTextPreserved?: boolean;
}

export type IntakeCommitStepKind = 'file' | 'hearing' | 'preservation' | 'appeal';
export type IntakeCommitStepState =
  | 'committed'
  | 'reused'
  | 'already_exists'
  | 'not_selected'
  | 'not_applicable'
  | 'needs_review'
  | 'not_applied'
  | 'unknown';

export interface IntakeCommitStep {
  stepId: string;
  kind: IntakeCommitStepKind;
  state: IntakeCommitStepState;
  title?: string;
  date?: string;
  dateStatus?: 'confirmed' | 'needs_review';
  /** 文件步骤为 docId；提醒步骤为待办 ID。 */
  refId?: string;
  candidateId?: string;
  message?: string;
  actions?: string[];
}

export interface IntakeStageResult {
  intakeId: string;
  operationId: string;
  contentDigest: string;
  state: 'pending_analysis';
  originalFileName: string;
  createdAt: string;
}

/** 收件暂存清理治理：服务端为每份可见暂存材料生成的稳定版本与关联影响。 */
export interface IntakeStagedGovernance {
  intakeId: string;
  version: string;
  originalFileName: string;
  sizeBytes: number;
  status: IntakeStagedItem['status'];
  linkedPendingTodoCount: number;
  linkedPendingTodoTitles: string[];
  pendingCommitOperationCount: number;
  blocked: boolean;
  blockReason?: string;
}

export interface IntakeStagingSnapshot {
  token: string;
  items: IntakeStagedGovernance[];
}

export interface IntakeClearPreservedItem {
  intakeId: string;
  originalFileName: string;
  code: string;
  reason: string;
  linkedPendingTodoCount: number;
  pendingCommitOperationCount: number;
}

export interface IntakeClearFailedItem {
  intakeId: string;
  originalFileName: string;
  error: string;
}

export interface IntakeClearResult {
  ok: true;
  cleared: number;
  clearedIds: string[];
  preserved: IntakeClearPreservedItem[];
  failed: IntakeClearFailedItem[];
  snapshot: IntakeStagingSnapshot;
}

export interface IntakeDiscardResult {
  ok: true;
  intakeId: string;
  snapshot: IntakeStagingSnapshot;
}


export interface IntakeChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Structured suggestion adjustments returned by the inbox guidance model. */
export interface IntakeGuidanceUpdate {
  intakeId: string;
  /** Existing caseId, or null to detach the material from any existing case. */
  matchedCaseId?: string | null;
  targetFolderPath?: string;
  suggestedBaseName?: string;
  matchReason?: string;
  suggestedNewCase?: SuggestedNewCaseInfo;
}

export type IntakeGuidanceField =
  | 'suggestedBaseName'
  | 'matchedCaseId'
  | 'targetFolderPath'
  | 'matchReason'
  | 'suggestedNewCase';

/** R11：逐件允许字段、锁定字段与编辑版；服务端只过滤并返回范围内变更。 */
export interface IntakeGuidanceItemScope {
  intakeId: string;
  allowedFields?: IntakeGuidanceField[];
  lockedFields?: IntakeGuidanceField[];
  editVersion?: string;
}

export interface IntakeGuidanceRequest {
  message: string;
  history: IntakeChatMessage[];
  intakeIds: string[];
  allowedFields?: IntakeGuidanceField[];
  lockedFields?: IntakeGuidanceField[];
  items?: IntakeGuidanceItemScope[];
}

export interface IntakeGuidanceResponse {
  reply: string;
  /** Latest staged items for the requested intakeIds (unchanged ones included). */
  items: IntakeStagedItem[];
  applied: Array<{ intakeId: string; summary: string }>;
  /** 仅范围内的实际变更字段，供前端逐字段应用，避免整行覆盖人工值。 */
  appliedChanges?: Array<{ intakeId: string; fields: Partial<IntakeGuidanceUpdate> }>;
  /** 每份材料的当前编辑版，前端下次请求带回应拒绝迟到/过期响应。 */
  versions?: Record<string, string>;
  /** Model proposals that failed validation (unknown ids, illegal folders...). */
  rejected: Array<{ intakeId: string; reason: string }>;
}


export interface SmsIntakeResponse {
  /** Items still requiring the lawyer's confirmation (no exact case-number hit). */
  items: IntakeStagedItem[];
  /** Auto-committed materials: unique exact case-number match only. */
  autoResults: Array<{
    intakeId: string;
    ok: boolean;
    caseId?: string;
    caseName?: string;
    docId?: string;
    fileName?: string;
    folderPath?: string;
    duplicate?: boolean;
    error?: string;
    hearingError?: string;
    preservationError?: string;
  }>;
  /** Per-material questions and download notices surfaced in the inbox chat. */
  notices: string[];
  downloaded: number;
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
  legacyScheduleOverride?: { eventDate?: string; eventTime?: string };
  locallyEdited?: boolean;
  sourceKind?: 'local' | 'imported' | 'shared';
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface DeadlineEditInput {
  expectedUpdatedAt: string;
  title?: string;
  eventType?: string;
  eventDate?: string;
  eventTime?: string | null;
  place?: string | null;
  owner?: string | null;
  notes?: string | null;
  remindBeforeDays?: number[];
  propertySummary?: string | null;
  preservationCourt?: string | null;
}

export interface DeadlineDeleteResult {
  id: string;
  caseId: string;
  deleted: true;
  deletedIds?: string[];
}

export interface CaseLogEntry {
  teamReadOnly?: boolean;
  id: string;
  /** 未委托事项不归入任何案件，此时为 null，caseName 固定为「未委托事项」。 */
  caseId: string | null;
  caseName: string;
  date: string;
  content: string;
  source: 'manual' | 'daily';
  /** 由哪条待办节点转化生成（如有）。 */
  sourceDeadlineId?: string | null;
  /** 登记时的律师名册 ID；历史数据允许未署名。 */
  authorId: string | null;
  /** 登记时的姓名快照，不随后续名册改名或删除而变化。 */
  authorName: string | null;
  createdAt: string;
  /** 中央团队日志的可移植案件身份；本机私有日志通常省略。 */
  portableCaseId?: string;
  caseRemoved?: boolean;
  historyRetained?: boolean;
  /** 私有或中央正式版本；旧数据在首次修改时建立当前行基线。 */
  revision?: number;
  deleted?: boolean;
  lastSeq?: number;
  /** 是否可进入客户版工作日志；缺省按可对客处理，显式为 false 视为内部记录。 */
  clientVisible?: boolean;
}

export interface DailyCaseLogItem {
  id: string;
  content: string;
  status: 'logged' | 'pending';
  candidates: Array<{ caseId: string; caseName: string; caseNumber: string }>;
  log?: CaseLogEntry;
}

/** 未委托事项日志的固定展示名；此类日志 caseId 为 null，并同步计入团队待办。 */
export const UNENGAGED_CASE_NAME = '未委托事项';

export interface DailyCaseLogBatch {
  id: string;
  date: string;
  text: string;
  mode: 'model' | 'manual';
  authorId: string | null;
  authorName: string | null;
  items: DailyCaseLogItem[];
  createdAt: string;
}

export interface CaseWorkLogExportResult {
  wordDocument: CaseDocument;
  timelineDocument: CaseDocument | null;
  entryCount: number;
  warning: string | null;
  planId?: string;
  operationId?: string;
  state?: 'committed' | 'partial';
  /** 预览、Word、JPG、登记分列回执。 */
  steps?: {
    preview?: { state: string; planId?: string };
    word?: { state: string; docId?: string };
    jpg?: { state: string; docId?: string; message?: string };
    registration?: { state: string; docIds?: string[] };
  };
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
  /** 关联会话与操作号：任务中心回到原会话、重试先找原任务，不重复执行。 */
  threadId?: string;
  operationId?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  /** R20 任务中心投影：按原线程/审批/成果回查，不跳相邻会话。 */
  taskId?: string;
  approvalId?: string;
  artifactIds?: string[];
  progressUpdatedAt?: string;
  eventSeq?: number;
  allowedActions?: Array<'cancel' | 'approve' | 'reject' | 'retry' | 'view_origin' | 'view_only'>;
  locationState?: 'exact' | 'legacy_readonly';
  channel?: ChatMessageChannel;
  originTab?: string;
  userMessageId?: string;
  assistantMessageId?: string;
  approvalIds?: string[];
  revision?: number;
  phase?: string;
}

export interface TaskApprovalSummary {
  approvalId: string;
  tool: string;
  risk: string;
  summary: string;
  createdAt: string;
  taskId?: string;
}

export interface TaskOverview {
  asOf: string;
  counts: { active: number | null; pendingApprovals: number | null; unseenDone: number | null; failed: number | null };
  items: TaskRunRecord[];
  approvals?: TaskApprovalSummary[];
  nextCursor?: string;
  missingSources?: string[];
}

export interface PrivateDraftSummary {
  draftId: string;
  kind: string;
  subjectKey: string;
  version: number;
  updatedAt: string;
  state: 'editing' | 'pending_verification' | 'submitted' | 'discarded';
  editorId: string;
}

export interface PrivateDraftRecord<T = Record<string, unknown>> {
  draftId: string;
  kind: string;
  subjectKey: string;
  editorId: string;
  version: number;
  baseVersion?: string;
  payload: T;
  state: 'editing' | 'pending_verification' | 'submitted' | 'discarded';
  operationId?: string;
  updatedAt: string;
}

export type StandaloneTodoStatus = 'pending' | 'done' | 'cancelled';

/** 未内部立项的独立待办：不挂案件，用于法院短信先下载、后续再走委托手续。 */
export interface StandaloneTodoRecord {
  id: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  notes?: string;
  status: StandaloneTodoStatus;
  source: 'manual' | 'intake';
  sourceIntakeId?: string;
  operationId?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface StandaloneTodoInput {
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  notes?: string;
  source?: 'manual' | 'intake';
  sourceIntakeId?: string;
  operationId?: string;
}

export interface StandaloneTodoDocument {
  kind: 'intake' | 'wechat';
  fileName: string;
  previewable: boolean;
  caseNumber?: string;
  docType?: string;
  summary?: string;
  matchedCaseId?: string;
  archive?: { caseId: string; folderPath: string; reason: string };
}

export type DashboardSourceStatus = { state: 'ready' | 'not_configured' | 'error' | 'forbidden'; asOf?: string; code?: string };

export interface DashboardData {
  sourceStatus?: { local: DashboardSourceStatus; shared: DashboardSourceStatus; standalone: DashboardSourceStatus };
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
  standaloneTodos: StandaloneTodoRecord[];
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
  intent?: 'create' | 'reschedule' | 'cancel' | 'list' | 'clarify';
  change?: { eventType?: string; originalDate?: string; eventDate: string; eventTime?: string };
  message?: string;
}

export interface CaseCommandRoute {
  kind: 'deadline' | 'artifact' | 'assistant' | 'criminal-review';
  skillId?: string;
  reason: string;
  action?: 'evidence-list' | 'work-log-export' | 'review-preflight' | 'review-controls';
  deadline?: DeadlineParseResult;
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

export interface IncrementalScanConfig {
  enabled: boolean;
  roots: string[];
  intervalMinutes: number;
  maxDepth: number;
  maxDirsPerRun: number;
}

export interface IncrementalScanCandidate extends ScannedCaseItem {
  sourceRootPath: string;
  discoveredAt: string;
  updatedAt: string;
}

export interface IncrementalScanStatus {
  config: IncrementalScanConfig;
  running: boolean;
  pendingCount: number;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  nextCheckAt: string | null;
  lastError: string | null;
}

/** 自动案卷梳理：已登记案件目录被改名/移动后自动重定位，并按文件夹标识同步分类与阶段。 */
export interface AutoReconcileChange {
  caseId: string;
  caseName: string;
  at: string;
  oldPath?: string;
  newPath?: string;
  oldCategory?: CaseBusinessCategory;
  newCategory?: CaseBusinessCategory;
  oldStage?: string;
  newStage?: string;
  oldWorkStatus?: CaseWorkStatus;
  newWorkStatus?: CaseWorkStatus;
}

export interface AutoReconcilePendingItem {
  caseId: string;
  caseName: string;
  rootPath: string;
  reason: string;
  candidates?: string[];
}

export interface AutoReconcileStatus {
  enabled: boolean;
  running: boolean;
  intervalMs: number;
  lastRunAt: string | null;
  lastChangedAt: string | null;
  lastRunChangeCount: number;
  lastError: string | null;
  recentChanges: AutoReconcileChange[];
  pendingReview: AutoReconcilePendingItem[];
}

export interface ApplyNutstoreRootsResult extends IncrementalScanStatus {
  added: number;
  discovery: NutstoreRootDiscovery;
}

export interface ExcludedSyncRootInfo {
  path: string;
  excludedAt: string;
  source: 'local' | 'nutstore';
  caseCount: number;
  available: boolean;
}

export interface SyncRootExclusionResult extends IncrementalScanStatus {
  ok: true;
  excluded: boolean;
  rootPath: string;
  affectedCases: number;
  excludedRoots: ExcludedSyncRootInfo[];
}

export interface FolderPickerEntry {
  name: string;
  path: string;
  addedAt: string | null;
  timeSource: 'date_added' | 'birthtime' | 'unknown';
}

export interface LocalScanCounts {
  total: number;
  civil: number;
  criminal: number;
  retainer: number;
  non_litigation: number;
  bankruptcy: number;
}

export interface LocalScanSummary {
  rootPath: string;
  modelLabel: string;
  scannedAt: string;
  durationMs: number;
  inspectedDirCount: number;
  llmRoundCount: number;
  contentSampledCount: number;
  skippedContractReviewCount: number;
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
  folderRelPath?: string;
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
  folderRelPath: string;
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

export interface BusinessControlImportValues {
  eventType: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  notes?: string;
  preservationCourt?: string;
  propertySummary?: string;
  remindBeforeDays?: number[];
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
  /** 预演逐行展示所需：源记录定位、原值/新值，不改变业务语义。 */
  sourceCasePath?: string;
  sourceLabel?: string;
  previousValues?: BusinessControlImportValues;
  nextValues?: BusinessControlImportValues;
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

// ─── 律师名册与委托手续生成 ───────────────────────────────

export type LawyerTitle = '律师' | '实习律师';

export interface LawyerProfile {
  id: string;
  name: string;
  phone: string;
  title: LawyerTitle;
  isDefault: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export type RetainerCaseType = 'civil' | 'criminal' | 'legal_counsel';

export const RETAINER_DOCUMENT_KINDS = [
  'civil_contract', 'civil_authorization', 'client_checklist', 'law_firm_letter',
  'civil_contract_org', 'civil_authorization_org', 'legal_rep_certificate', 'client_checklist_org',
  'criminal_contract', 'criminal_authorization', 'client_checklist_criminal', 'meeting_letter',
  'legal_counsel_contract', 'litigation_risk_notice'
] as const;

export type RetainerDocumentKind = typeof RETAINER_DOCUMENT_KINDS[number];

/**
 * 委托文书中的单个当事人事实（逐人结构化，R-10）。
 * 缺失的证件/身份字段在文书中留空占位，禁止用默认值补齐或编造。
 */
export interface RetainerPartyFact {
  /** 个人姓名或组织全称；逐人一条，不得用分隔符把多人并成一条 */
  name: string;
  /** 主体类型；组织按法定代表人/统一社会信用代码渲染，个人按身份证号渲染 */
  partyType: 'individual' | 'organization';
  /** 自然人证件号码（身份证等） */
  idNo?: string;
  /** 组织统一社会信用代码 */
  creditCode?: string;
  /** 法定代表人姓名（组织） */
  legalRep?: string;
  /** 法定代表人职务（组织） */
  legalRepPosition?: string;
  /** 与委托人关系，如 本人 / 父子 / 同一事故受害人 */
  relationship?: string;
}

export interface RetainerGenerateRequest {
  caseId: string;
  /** 勾选律师（顺序即律师1、律师2，最多两名） */
  lawyerIds: string[];
  /**
   * 生成件的保存文件夹（绝对路径）：
   * 缺省平铺写入本案 01_基础信息与代理手续/01_委托合同与授权委托书；可自选任意文件夹（如与不同律师合作的坚果云同步文件夹）。
   */
  targetDir?: string;
  caseType: RetainerCaseType;
  /** 指定要生成的文书种类；省略时生成整套。 */
  documentKinds?: RetainerDocumentKind[];
  /** 模块 5 内容版本：legacy=现有 27 份；342=retainer-offline 3.4.2 的 13 份委托类 + 25 份程序性模板。 */
  contentVersion?: 'legacy' | '342';
  /** 3.4.2 的附加程序性文书模板 id（A1…D2）；仅 contentVersion=342 时有效。 */
  proceduralTemplateIds?: string[];
  partyType?: 'individual' | 'organization';
  feeType?: 'fixed' | 'semi-risk' | 'pure-risk';
  /** 固定收费的结构化金额文本（固定收费时为一审阶段律师费）；服务端按分核验，与 feeDesc 不得矛盾。半风险不得传此字段。 */
  feeAmount?: string;
  /** 固定收费的二审阶段律师费（元文本）；仅 fixed + civil 有效。缺省时文书中留空（______）并在 pendingItems 提示。 */
  secondInstanceFee?: string;
  upfrontFee?: string;
  riskRate?: string;
  /** 委托方：民事甲方 / 刑事签约委托人 / 常法甲方 */
  plaintiff: string;
  /** 对方当事人；刑事为犯罪嫌疑人/被告人 */
  defendant?: string;
  /** 刑事罪名（不带“罪”字，脚本自动补） */
  crime?: string;
  /** 案由（组织民事授权委托书使用） */
  cause?: string;
  /** 律师费描述，如 “8万元”、“前期3万元加回款5%” */
  feeDesc: string;
  /** 代理阶段，如 “一审、二审” */
  stage: string;
  court?: string;
  legalRep?: string;
  legalRepPosition?: string;
  detention?: string;
  clientIdNo?: string;
  clientPhone?: string;
  clientRelationship?: string;
  counselStartDate?: string;
  counselEndDate?: string;
  counselTerm?: string;
  /** 案件真实案号；缺省回退案件资料的 caseNumber，都缺失时文书中留空占位。 */
  caseNo?: string;
  /** 委托方多当事人逐人结构化事实；提供时以其为准并逐人渲染（民事）。 */
  parties?: RetainerPartyFact[];
}

export const RETAINER_PROFILE_SYNC_FIELDS = [
  'ourParties', 'opponentParties', 'thirdParties', 'attorney', 'stage', 'court',
  'causeOfAction', 'ourPosition', 'businessCategory'
] as const;

export type RetainerProfileSyncField = typeof RETAINER_PROFILE_SYNC_FIELDS[number];

export interface RetainerProfileSyncChange {
  field: RetainerProfileSyncField;
  label: string;
  before: unknown;
  after: unknown;
}

export interface RetainerRemovedParty {
  field: 'ourParties' | 'opponentParties' | 'thirdParties';
  name: string;
}

export interface RetainerProfileSyncRequest {
  /** 稳定操作号：网络断包后重试必须沿用，原号已生效时只返回核实回执，不再写入。 */
  operationId: string;
  /** 冻结的原档案版本；只有与当前版本一致且明确授权时才更新所选字段。 */
  expectedUpdatedAt: string;
  authorized: boolean;
  fields: RetainerProfileSyncField[];
  patch: Partial<Pick<CaseProfile, RetainerProfileSyncField>>;
  /** 移除自然人/机构前已向用户列明姓名与影响并取得二次确认的姓名集合。 */
  removedPartiesConfirmed?: string[];
  /** 关联已生成并读回的文书留痕，便于分列文件/档案回执；不重新产件。 */
  generatedRecordId?: string;
}

export interface RetainerProfileSyncResult {
  ok: boolean;
  status: 'applied' | 'replayed' | 'conflict';
  operationId: string;
  caseId: string;
  expectedUpdatedAt: string;
  fields: RetainerProfileSyncField[];
  changes: RetainerProfileSyncChange[];
  removedParties: RetainerRemovedParty[];
  currentUpdatedAt?: string;
  profile?: CaseProfile;
  message: string;
  generatedRecordId?: string;
}

export interface RetainerGeneratedFile {
  /** 案内生成件的下载链接。案外生成件直接从保存目录取得。 */
  downloadUrl?: string;
  fileName: string;
  kind: string;
  role: string;
  /** 案卷根目录下的相对路径；案卷外保存时不登记索引，值为空。 */
  relPath: string;
}

export interface RetainerGenerateResult {
  success: boolean;
  /** 实际保存目录：案内为根目录相对路径；选择案件根目录时为空；案外为绝对路径。 */
  batchDirRelPath: string;
  files: RetainerGeneratedFile[];
  pendingItems: string[];
  errors: string[];
  /** 模板治理（v0.171）：本次出件使用的模板版本/hash 快照与本地生成留痕 id。 */
  templateRegistryVersion?: string;
  templateSnapshot?: RetainerTemplateSnapshot[];
  recordId?: string;
  /** 文书已生成但本地留痕写入失败时的显式告警；不得静默省略 recordId。 */
  traceWarning?: string;
}

// ─── 程序性材料模板治理（v0.171） ───────────────────────────────

export interface RetainerTemplateSnapshot {
  key: string;
  profile: string;
  fileName: string;
  kind: string;
  role: string;
  version: string;
  sha256: string;
}

export interface RetainerTemplateRegistryEntry extends RetainerTemplateSnapshot {
  relativePath: string;
  byteSize: number;
  requiredSlots: string[];
  /** 请求字段 schema：required/optional 为 RetainerGenerateRequest 的字段名。 */
  fieldSchema: { required: string[]; optional: string[] };
  defaultOutputFileName: string;
  outputNamingRule: string;
  defaultArchiveDir: string;
}

export interface RetainerTemplateRegistryReport {
  registryVersion: string;
  generatorVersion: string;
  generatedAt: string;
  templates: RetainerTemplateRegistryEntry[];
  /** 实际文件与注册表一致的校验结果；不一致只报告，不静默改写模板。 */
  verification: {
    ok: boolean;
    missingFiles: string[];
    hashMismatches: string[];
    unregisteredFiles: string[];
    missingRequiredSlots: Array<{ key: string; slots: string[] }>;
  };
}

export interface RetainerFieldIssue {
  field: string;
  label: string;
  message: string;
  slot?: string;
}

export interface RetainerFieldValidationResult {
  ok: boolean;
  issues: RetainerFieldIssue[];
}

export interface RetainerTemplateGenerationRecord {
  id: string;
  caseId: string;
  registryVersion: string;
  templateSnapshot: RetainerTemplateSnapshot[];
  inputsSnapshot: Record<string, unknown>;
  outputFiles: Array<{
    fileName: string;
    kind: string;
    role: string;
    relPath: string;
    sha256?: string;
  }>;
  batchDirRelPath: string;
  createdAt: string;
}

// ─── 金助理立案准备单与台账 ───────────────────────────────

export interface KinglexGateItem {
  id: string;
  label: string;
  status: 'pending' | 'confirmed' | 'unresolved';
  detail?: string;
  confirmedBy?: string;
  confirmedAt?: string;
}

export interface KinglexPrepareRequest {
  caseId: string;
  /** 已结构化校验的完整人工填报内容，预览和批准使用同一来源。 */
  draft?: import('./kinglexFiling.js').FilingDraft;
  /** 仅供旧版服务端单元测试，生产接口不接收任意覆盖对象。 */
  overrides?: Record<string, unknown>;
}

export type KinglexFilingStep = 'save_case' | 'submit_case' | 'verify';
export type KinglexWorkflowStatus = 'pending' | 'approved' | 'returned' | 'rejected' | 'withdrawn' | 'other_confirmed';

export interface KinglexFilingProgress {
  caseId: string;
  status: string;
  fingerprint: string;
  nextStep: KinglexFilingStep | null;
  inFlight: KinglexFilingStep | null;
  ids: { project?: string; workflow?: string };
  workflowStatus: string | null;
  finalFormChecked: boolean;
  route: { status?: string; summary?: string; source?: string } | null;
  notice: string;
  preparation?: Record<string, unknown>;
  draft?: import('./kinglexFiling.js').FilingDraft;
}

export interface KinglexPrepareResult {
  ok: boolean;
  runDir?: string;
  fingerprint?: string;
  preparation?: Record<string, unknown>;
  gates: KinglexGateItem[];
  message?: string;
}

export interface KinglexRecordRequest {
  caseId: string;
  step: KinglexFilingStep;
  id: string;
  status: string;
  relatedId?: string;
  evidence?: string;
}

export interface KinglexDuplicateRecord {
  caseId: string;
  caseName: string;
  caseStatus?: number;
}

export interface KinglexConflictResult {
  ok: boolean;
  resultText?: string;
  message?: string;
  checkedParties: string[];
}

export interface KinglexSessionStatus {
  browserOpen: boolean;
  loggedIn: boolean;
  empName?: string;
  companyName?: string;
  homeUrl?: string;
  message?: string;
}

// ─── 团队待办：只追加共享记录与本机私有人员配置 ───────────────

export type TeamTodoSource = 'workbench' | 'wechat';
/** 未做可选署名绑定时使用的微信待办身份，不参与成员目录发现。 */
export const WECHAT_UNBOUND_PERSON_KEY = 'wechat_unbound';
export const WECHAT_UNBOUND_PERSON_NAME = '微信发送人';
export type TeamTodoStatus = 'pending' | 'completed' | 'cancelled' | 'conflict';
export type TeamTodoEventType = 'accepted' | 'completed' | 'reopened' | 'comment' | 'cancelled' | 'reassigned';

export interface TeamPerson {
  /** 跨设备成员 UUID 的紧凑形式。 */
  personKey: string;
  memberUuid?: string;
  identityConfirmed?: boolean;
  /** 旧版路径编号仅在本机解析，不写入共享记录。 */
  aliases?: string[];
  name: string;
  workLogFolder: string;
  /** 仅在律师名册中存在唯一精确同名时关联。 */
  lawyerId?: string;
  /** 目录不可用时保留历史成员，但标记为不可用。 */
  available: boolean;
  /** 仅在私有配置快照中标记：所在文件夹已被排除为团队非成员目录，不对外作为可用成员展示。 */
  excluded?: boolean;
}

export interface TeamTodoEvent {
  eventId: string;
  type: TeamTodoEventType;
  operator: string;
  content?: string;
  createdAt: string;
  operationId: string;
  /** 状态事件所依据的上一状态事件；首个状态事件为空，评论不使用。 */
  baseStatusEventId?: string;
  /** type=reassigned 时的新负责人 personKey。 */
  assigneePersonKey?: string;
}

export interface TeamTodoItem {
  todoId: string;
  content: string;
  /** 状态版本与当前状态事件：接手确认只推进版本，不办结；改派后需重新确认。 */
  statusVersion?: number;
  currentStatusEventId?: string | null;
  /** 记录人与当前负责人均保存 TeamPerson.personKey。 */
  recordedBy: string;
  assignee: string;
  status: TeamTodoStatus;
  active: boolean;
  createdAt: string;
  events: TeamTodoEvent[];
  portableCaseId?: string;
  caseId?: string;
  caseNameSnapshot?: string;
  /** 仅保存调用方明确提供的日期，不由正文推断。 */
  dueAt?: string;
  source: TeamTodoSource;
  operationId: string;
}

export interface TeamTodoIssue {
  code: string;
  message: string;
  path?: string;
  todoId?: string;
  eventId?: string;
}

/** GET /api/team-todos/config 运行时计算的候选成员文件夹，不持久化、不包含本机绝对路径。 */
export interface TeamTodoMemberFolderCandidate {
  /** workLogRoot 直接子文件夹名称（NFC basename）。 */
  name: string;
  /** 是否在 excludedMemberFolders 中（界面显示为未勾选「作为团队成员」）。 */
  excluded: boolean;
  /** 该文件夹目录当前是否在磁盘上可用。 */
  available: boolean;
  /** 若该文件夹对应已发现成员或被排除的历史成员，提供其标识用于恢复与当前操作人标记。 */
  personKey?: string;
  memberName?: string;
}

export interface TeamTodoConfig {
  /** 运行时发现的目录异常，不写入私有配置。 */
  discoveryWarning?: string;
  /** 共享的只追加待办数据目录；空字符串表示尚未配置。 */
  todoRoot: string;
  /** 工作日志根目录，第一层为成员目录。 */
  workLogRoot: string;
  /** 可补充独立同步到本机其他位置的成员目录，仅保存在私有设置。 */
  memberFolders?: string[];
  /** 不纳入团队成员的 workLogRoot 直接子文件夹名称（basename），仅保存在私有设置。 */
  excludedMemberFolders?: string[];
  /** 运行时计算的候选文件夹列表，不写入私有配置。 */
  memberFolderCandidates?: TeamTodoMemberFolderCandidate[];
  currentOperatorPersonKey: string | null;
  /** fromUserId -> TeamPerson.personKey，仅存本机私有配置。 */
  wechatBindings: Record<string, string>;
  /** 已发现成员及不可用历史成员快照，仅存本机私有配置。 */
  members: TeamPerson[];
}

export type TeamTodoConfigPatch = Partial<Pick<TeamTodoConfig,
  'todoRoot' | 'workLogRoot' | 'memberFolders' | 'excludedMemberFolders' | 'currentOperatorPersonKey' | 'wechatBindings'>>;

// ─── 案件物理文件夹协作（按案目录模式，与旧全局团队目录并存） ───────────────

/** 诊断只含错误码、相对位置和简短说明，不返回任何本机绝对路径。 */
export interface FolderCollabIssue {
  code: string;
  /** 相对案件根目录的位置（POSIX 分隔），仅诊断使用。 */
  path?: string;
  message: string;
}

export interface FolderCollabAuthor {
  /** person_ + 无连字符 memberUuid。 */
  personKey: string;
  memberUuid: string;
  /** 本案署名快照；缺失普通标记时服务端回退为 UUID 短码。 */
  name: string;
}

export type FolderCollabTodo = TeamTodoItem;

export interface FolderCollabLog {
  logId: string;
  /** 日志首次署名快照。 */
  author: string;
  memberUuid: string;
  date: string;
  createdAt: string;
  content: string;
}

export interface FolderCollabSnapshot {
  caseId: string;
  /** 目录不可用/离线快照时为空字符串。 */
  rootRevision: string;
  readAt: string;
  degraded: boolean;
  issues: FolderCollabIssue[];
  authors: FolderCollabAuthor[];
  todos: FolderCollabTodo[];
  logs: FolderCollabLog[];
}

export interface FolderCollabWriteBase {
  rootRevision: string;
  authorId: string;
  operationId: string;
}

export interface FolderCollabCreateLogInput extends FolderCollabWriteBase {
  date: string;
  content: string;
}

export interface FolderCollabCreateTodoInput extends FolderCollabWriteBase {
  content: string;
  assigneePersonKey?: string;
  dueAt?: string;
}

export type FolderCollabTodoEventType = 'completed' | 'reopened';

export interface FolderCollabTodoEventInput extends FolderCollabWriteBase {
  type: FolderCollabTodoEventType;
  requireCurrentBase: true;
  baseStatusEventId: string | null;
}

export interface FolderCollabWriteResult {
  operationId: string;
  id: string;
}

export interface TeamTodoOverview {
  configured: boolean;
  members: TeamPerson[];
  activeItems: TeamTodoItem[];
  historyItems: TeamTodoItem[];
  issues: TeamTodoIssue[];
  todoRoot: string;
  workLogRoot: string;
  currentOperator?: TeamPerson;
}

export interface CreateTeamTodoInput {
  content: string;
  recordedByPersonKey: string;
  assigneePersonKey?: string;
  operationId: string;
  source: TeamTodoSource;
  dueAt?: string;
  caseId?: string;
  caseNameSnapshot?: string;
}

export interface AddTeamTodoEventInput {
  /** 非评论事件必须传 true；旧客户端省略或为 false 时服务端返回 426。 */
  requireCurrentBase?: boolean;
  type: TeamTodoEventType;
  operatorPersonKey: string;
  operationId: string;
  content?: string;
  assigneePersonKey?: string;
  /** 非评论事件必须显式提供：并发状态传所见事件 ID，初始状态传 null；省略/undefined 返回 409。 */
  baseStatusEventId?: string | null;
  /** 远程版本竞争校验；省略时客户端按当前快照版本填充。 */
  expectedStatusVersion?: number;
}

/** 微信助理（微信 ClawBot / iLink 长轮询）通道状态与配置。 */
export type WechatChannelStateKind =
  | 'disabled'
  | 'unbound'
  | 'qr_pending'
  | 'qr_expired'
  | 'bound'
  | 'online'
  | 'offline'
  | 'cooling'
  | 'error';

export interface WechatChannelConfig {
  enabled: boolean;
  /** 结果回传粒度：摘要（默认）或较完整文本。 */
  resultDetail: 'summary' | 'full';
  /** 链接归档是否需要回复「确认」才放入待归档区。 */
  confirmArchive: boolean;
}

export interface WechatRecentResult {
  id: string;
  at: string;
  command: string;
  summary: string;
  fromUserId?: string;
  taskId?: string;
  caseId?: string;
  todoId?: string;
}

export interface WechatConversationEntry {
  id: number;
  at: string;
  direction: 'incoming' | 'outgoing';
  sender: string;
  text: string;
  status: 'received' | 'processing' | 'processed' | 'unsupported' | 'sending' | 'sent' | 'failed' | 'interrupted' | 'historical';
  error?: string;
}

export interface WechatConversationPage {
  entries: WechatConversationEntry[];
  nextBefore?: number;
  channel: Pick<WechatChannelStatus, 'state' | 'detail' | 'lastHeartbeatAt'>;
}

/** 微信下载的法院文书识别结果（服务端后台任务产出）。 */
export interface DocumentAnalysis {
  docType: string;
  usedOcr: boolean;
  caseNumber?: string;
  matchedCaseId?: string;
  matchedCaseName?: string;
  /** 文书明示的保全到期日；缺失时为空。 */
  expiryDate?: string;
  /** explicit=文书明示 / missing=保全文书未写明 / none=非保全文书 */
  expirySource: 'explicit' | 'missing' | 'none';
  todoIds: string[];
  pendingNotes: string[];
  relationAnalysis: string;
}

/** 回发来源的可核实状态：只有接收时记下原消息、会话与绑定代次的文件才允许回发。 */
export type WechatDeliverySourceStatus =
  | 'verified'
  | 'legacy'
  | 'unverified'
  | 'rebinding'
  | 'ambiguous';

/** 法院短信 PDF 自动发送的逐件状态：发送前登记，后件不得越过未知项。 */
export type WechatCourtDeliveryState = 'registered' | 'accepted' | 'unknown' | 'rejected' | 'blocked';
export interface WechatCourtDeliverySummary {
  intentId: string;
  fileId?: string;
  fileName: string;
  state: WechatCourtDeliveryState;
  operationKey?: string;
  sourceMessageId?: string;
  bindingEpoch?: number;
  messageId?: string;
  registeredAt?: string;
  acceptedAt?: string;
  updatedAt: string;
  reason?: string;
}

/** 微信助理下载并确认保留的文件，可在工作台打开或另存到案卷。 */
export interface WechatDownloadedFile {
  id: string;
  fileName: string;
  size: number;
  downloadedAt: string;
  sourceUrl: string;
  fromUserId?: string;
  /** 文件正文信息提取后的摘要（已通过微信文本回执发送）。 */
  summary?: string;
  /** 法院文书识别与待办登记结果。 */
  documentAnalysis?: DocumentAnalysis;
  savedCaseId?: string;
  savedPath?: string;
  /** 来源会话是否可核实；缺省视为未核实（历史记录），只允许本机查看。 */
  sourceStatus?: WechatDeliverySourceStatus;
  /** 接收该文件时的原消息标识，用于核对「回到原会话」。 */
  sourceMessageId?: string;
  sourceContextToken?: string;
  /** 接收该文件时的绑定账号代次；换绑后一律不得再回发。 */
  sourceBindingEpoch?: number;
  /** 接收时记录的文件指纹；回发前必须与磁盘一致。 */
  sha256?: string;
  /** 后台识别完成但尚未经预览确认的内容；识别结果绝不直接发给联系人。 */
  pendingDelivery?: {
    state: 'recognizing' | 'awaiting_preview' | 'failed';
    text?: string;
    reason?: string;
    updatedAt: string;
  };
  /** 法院短信自动发回逐件状态（不含正文/绝对路径/会话凭据）。 */
  courtDelivery?: WechatCourtDeliverySummary;
  /** 本机手动回发最近一次意图摘要，供页面重开后核对（不含正文/凭据）。 */
  latestDeliveries?: Partial<Record<WechatDeliveryKind, WechatDeliverySummary>>;
}

export type WechatDeliveryKind = 'summary' | 'original';

/**
 * 回发计划的状态。accepted 只表示通道已受理，不代表对方已阅读；
 * unknown 表示结果未知，禁止自动重发。
 */
export type WechatDeliveryState =
  | 'previewed'
  | 'registered'
  | 'accepted'
  | 'unknown'
  | 'rejected';

/** 一次性回发计划：固定收件人、来源会话、文件指纹与实际将发送的内容。 */
export interface WechatDeliveryPlan {
  planId: string;
  kind: WechatDeliveryKind;
  fileId: string;
  fileName: string;
  fileSha256: string;
  /** 服务端已核实的收件人，前端不得改写。 */
  to: string;
  sourceConversation: {
    fromUserId: string;
    messageId?: string;
    receivedAt: string;
    bindingEpoch: number;
  };
  sendMethod: 'text' | 'file';
  /** 实际将发送的内容（限长后的真实文本，或附件说明）。 */
  content: string;
  contentDigest: string;
  createdAt: string;
  expiresAt: string;
  state: WechatDeliveryState;
  operationId?: string;
  registeredAt?: string;
  acceptedAt?: string;
  receipt?: { channel: 'ilink'; messageId?: string };
  error?: string;
}

/** 对象查询/重开核对返回的最小回执摘要，不暴露正文或会话凭据。 */
export interface WechatDeliverySummary {
  planId: string;
  operationId?: string;
  kind: WechatDeliveryKind;
  fileId: string;
  fileName: string;
  fileSha256: string;
  state: WechatDeliveryState;
  to: string;
  sourceConversation: WechatDeliveryPlan['sourceConversation'];
  sendMethod: 'text' | 'file';
  createdAt: string;
  expiresAt: string;
  registeredAt?: string;
  acceptedAt?: string;
  receipt?: { channel: 'ilink'; messageId?: string };
  error?: string;
}

export interface WechatDeliveryFindResponse {
  ok: boolean;
  plan?: WechatDeliverySummary;
  /** 阻断或台账不可读时给用户看的原因。 */
  message?: string;
  code?: string;
}

export interface WechatDeliveryPreviewResponse {
  ok: boolean;
  plan?: WechatDeliveryPlan;
  /** 已存在未决/已受理意图时的最小回执摘要（不包含正文）。 */
  existing?: WechatDeliverySummary;
  /** 阻断或需要等待时给用户看的原因。 */
  message?: string;
  code?: string;
}

export interface WechatDeliveryExecuteResponse {
  ok: boolean;
  state: WechatDeliveryState | 'blocked';
  message: string;
  planId?: string;
  operationId?: string;
  receipt?: { channel: 'ilink'; messageId?: string };
  code?: string;
}

export interface WechatPendingCourtItem {
  id: string;
  fileName: string;
  status: 'analyzing' | 'ready' | 'failed' | 'done';
  docType?: string;
  caseNumber?: string;
  summary?: string;
  matchedCaseId?: string;
  matchedCaseName?: string;
  caseNumberExact?: boolean;
  suggestedFolderPath?: string;
  todoTitles?: string[];
  hearing?: { date: string; time?: string; place?: string } | null;
  preservationExpiries?: Array<{ eventDate: string; propertySummary?: string }>;
  appealDeadline?: { eventDate: string; title?: string } | null;
  error?: string;
}

export interface WechatPendingCourtBatch {
  id: string;
  fromUserId: string;
  createdAt: string;
  status: 'analyzing' | 'awaiting_decision' | 'done';
  promptDelivered?: boolean;
  targetCaseId?: string;
  targetCaseName?: string;
  candidateCases?: Array<{ caseId: string; caseName: string; caseNumber?: string; reasons?: string[] }>;
  question?: string;
  items: WechatPendingCourtItem[];
}

export interface WechatChannelStatus {
  enabled: boolean;
  state: WechatChannelStateKind;
  detail: string;
  bound: boolean;
  boundAt?: string;
  lastHeartbeatAt?: string;
  lastError?: string;
  qrcode?: string;
  qrcodeImgContent?: string;
  qrcodeExpiresAt?: number;
  /** 最近一条入站消息的发送人，供本机设置页完成团队待办绑定。 */
  lastFromUserId?: string;
  needsVerifyCode: boolean;
  prerequisites: string[];
  recentResults: WechatRecentResult[];
  /** 最近确认保留的下载文件（不含本机绝对路径，前端通过接口访问）。 */
  downloadedFiles: WechatDownloadedFile[];
  /** 后台识别完成、等待律师在工作台确认归档的法院文书批次（不含本机绝对路径）。 */
  pendingCourtIntakes?: WechatPendingCourtBatch[];
  config: WechatChannelConfig;
}

// ─── 核对案卷目录（只检查、不改动；逐案给出状态、原因与候选） ───────────────

export type CaseReconcileStatus =
  | 'ok'
  | 'moved'
  | 'parent_unavailable'
  | 'no_permission'
  | 'multiple_candidates'
  | 'needs_manual_locate';

export interface CaseReconcileCandidate {
  path: string;
  portableId?: string;
  reason: string;
}

export interface CaseReconcileItem {
  caseId: string;
  name: string;
  rootPath: string;
  portableId?: string;
  /** 映射版本：重定位时必须回传，防止两窗口互相覆盖。 */
  mappingVersion?: number;
  status: CaseReconcileStatus;
  reason: string;
  candidates: CaseReconcileCandidate[];
  lastKnown: { fileCount: number; updatedAt: string };
}

export interface CaseDismissalImpact {
  caseId: string;
  caseName: string;
  caseNumber: string;
  rootPath: string;
  counts: { documents: number; deadlines: number; logs: number; chatMessages: number; tasks: number };
  willRename: boolean;
  newFolderName?: string;
  newPath?: string;
  effects: string[];
  /** 清单摘要：执行移出时必须回传，状态变化即失效。 */
  digest: string;
  generatedAt: string;
}

export interface RelocateCaseResult {
  ok: true;
  caseId: string;
  previousRootPath: string;
  rootPath: string;
  portableId?: string;
  caseNumberMatched: boolean;
  materialMatched?: boolean;
  preserved: { documents: number; deadlines: number; logs: number; chatMessages: number; tasks: number };
  watcherReset: boolean;
}

// ─── 平台排除清单（人工确认「这不是案件」，仅删平台登记、不碰物理文件夹） ───────

export interface CaseDismissalMarkerBackfillResult {
  ok: true;
  dryRun: boolean;
  total: number;
  wouldWrite: number;
  written: number;
  skipped: Array<{ caseName: string; rootPath: string; reason: string }>;
  errors: Array<{ caseName: string; rootPath: string; error: string }>;
}

export interface CaseDismissal {
  id: string;
  /** 规范化绝对路径 */
  rootPath: string;
  /** 移出前的案件名称 */
  caseName: string;
  /** 移出前案件资料快照（用于恢复登记时回填） */
  profileSnapshot: CaseProfile | null;
  /** 平台内材料索引数量（仅记录，便于说明将清理多少条） */
  documentCount: number;
  dismissedAt: string;
  source: 'manual' | 'bulk';
}

// ─── 疑似误扫批量核查（嵌套/不纳入看板/已结案） ───────────────

export type SuspectCaseGroup = 'nested' | 'not_in_board' | 'closed';

export interface SuspectCaseItem {
  caseId: string;
  name: string;
  rootPath: string;
  fileCount: number;
  workStatus?: CaseWorkStatus;
  businessCategory?: CaseBusinessCategory;
  /** 命中的分组（可能同时命中多个） */
  groups: SuspectCaseGroup[];
  /** 若嵌套在另一已登记案件内，给出父案件名称 */
  nestedParentName?: string;
  nestedParentPath?: string;
}

export interface SuspectCaseAudit {
  total: number;
  groups: Record<SuspectCaseGroup, number>;
  items: SuspectCaseItem[];
}

// ─── 刑事阅卷：精确 PDF 文件选择、只读预检与可恢复批次 ───────

export type CriminalReviewFileSelection = string[];

export interface CriminalReviewScopeSnapshot {
  caseId: string;
  /** 仅允许本案 root 内的具体 PDF 相对路径；不代表目录递归授权。 */
  sourceRelativePaths: string[];
  selectedAt: string;
  scopeHash: string;
}

export type CriminalReviewTextSource = 'native_pdf' | 'ocr_markdown';

export interface CriminalReviewReadableFile {
  path: string;
  docId?: string;
  sha256: string;
  sizeBytes: number;
  pageCount: number;
  coverage: string;
  textSource: CriminalReviewTextSource;
  /** textSource=ocr_markdown 时，必须有与源 PDF 路径及 SHA 双重匹配的台账。 */
  ocrPath?: string;
  ocrSha256?: string;
  textLineCount?: number;
  textCharCount: number;
}

export interface CriminalReviewPreflightIssue {
  path: string;
  sha256?: string;
  sizeBytes?: number;
  pageCount?: number;
  reason: string;
}

export interface CriminalReviewPreflight {
  caseId: string;
  checkedAt: string;
  sourceRelativePaths: string[];
  readable: CriminalReviewReadableFile[];
  needsOcr: CriminalReviewPreflightIssue[];
  unsupported: CriminalReviewPreflightIssue[];
  failed: CriminalReviewPreflightIssue[];
  excluded: CriminalReviewPreflightIssue[];
  duplicateCandidates: Array<{ path: string; relatedPath: string; basis: string }>;
}

export type CriminalReviewLocatorType = 'physical_page' | 'line_range' | 'document_structure';

export interface CriminalReviewSourceRef {
  /** 原 PDF 的本案相对路径，而不是 OCR 输出 MD 路径。 */
  path: string;
  docId?: string;
  sha256: string;
  locatorType: CriminalReviewLocatorType;
  pageNumber?: number;
  startLine?: number;
  endLine?: number;
  /** OCR 文本行号必须同时披露承载它的 MD，避免冒充原卷纸张页码。 */
  ocrPath?: string;
  quote?: string;
}

export type CriminalReviewArtifactKind = 'summary' | 'notes' | 'evidence' | 'defense';

export const CRIMINAL_REVIEW_ARTIFACT_FILE_NAMES: Record<CriminalReviewArtifactKind, string> = {
  summary: '阅卷摘要.md',
  notes: '阅卷笔录.md',
  evidence: '证据清单与质证要点.md',
  defense: '辩护要点与量刑情节梳理.md'
};

export type CriminalReviewRunStatus =
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'interrupted';

export type CriminalReviewRunFileState = 'pending' | 'reading' | 'completed' | 'failed' | 'skipped';

export interface CriminalReviewRunFile {
  path: string;
  docId?: string;
  sha256?: string;
  sizeBytes?: number;
  pageCount?: number;
  preflightStatus: 'readable' | 'needsOcr' | 'unsupported' | 'failed' | 'excluded';
  included: boolean;
  state: CriminalReviewRunFileState;
  textSource?: CriminalReviewTextSource;
  ocrPath?: string;
  ocrSha256?: string;
  textLineCount?: number;
  textCharCount?: number;
  reason?: string;
}

export interface CriminalReviewFact {
  text: string;
  sourceRefs: CriminalReviewSourceRef[];
}

export interface CriminalReviewCheckpoint {
  path: string;
  sha256: string;
  chunkIndex: number;
  chunkCount: number;
  coverage: string;
  completedAt: string;
  summary: string;
  keyFacts: CriminalReviewFact[];
  evidenceIssues: string[];
  defenseIdeas: string[];
  sentencingFactors: string[];
}

export interface CriminalReviewArtifactRecord {
  kind: CriminalReviewArtifactKind;
  relPath: string;
  sha256: string;
  generatedAt: string;
}

export interface CriminalReviewProgress {
  completed: number;
  total: number;
  currentFile?: string;
  currentChunk?: number;
  chunkCount?: number;
  action: string;
  updatedAt: string;
}

export interface CriminalReviewRunRecord {
  schemaVersion: 1;
  runId: string;
  caseId: string;
  status: CriminalReviewRunStatus;
  scopeSnapshot: CriminalReviewScopeSnapshot;
  /** 启动时冻结；刷新目录或改选文件均不会改变本批次。 */
  files: CriminalReviewRunFile[];
  outputDir: string;
  stage: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  modelLabel?: string;
  progress: CriminalReviewProgress;
  checkpoints: CriminalReviewCheckpoint[];
  artifacts: CriminalReviewArtifactRecord[];
  artifactFiles: Partial<Record<CriminalReviewArtifactKind, string>>;
  /** 系统成果和过程 MD 的逻辑名到当前系统版本路径。 */
  generatedFilePaths: Record<string, string>;
  /** 系统最近写入 SHA；用于识别人工修改并避免覆盖。 */
  generatedSha256: Record<string, string>;
  error?: string;
}

export interface CriminalReviewStatusResult {
  caseId: string;
  run: CriminalReviewRunRecord | null;
}

export interface CriminalReviewStartRequest {
  sourceRelativePaths: string[];
  /** 缺省为预检当前全部 readable；如提供，必须是 readable 的精确子集。 */
  selectedReadablePaths?: string[];
  /** 本次刑事阅卷思考档位；缺省默认 high（深度思考）。 */
  reasoningEffort?: QwenReasoningEffort;
}

export interface CriminalReviewOcrRequest {
  sourceRelativePaths: string[];
  /** 用户明确确认的扫描 PDF 子集，默认不能为空，也不能自动全选。 */
  ocrPaths: string[];
  retryFailed?: boolean;
}

export interface CriminalReviewOcrResult {
  caseId: string;
  groupCount: number;
  convertedFiles: string[];
  failedFiles: Array<{ sourceRelPath: string; error: string }>;
  /** 每组 OCR 串行完成后重新盘点，仍不启动模型。 */
  preflight: CriminalReviewPreflight;
}

export type CriminalReviewOperationStatus =
  | 'idle'
  | 'preflight'
  | 'awaiting_ocr'
  | 'ocr'
  | 'ready'
  | CriminalReviewRunStatus;

export interface CriminalReviewOperationView {
  status: CriminalReviewOperationStatus;
  runId?: string;
  message?: string;
  error?: string;
  preflight?: CriminalReviewPreflight;
  run?: CriminalReviewRunRecord | null;
  progress?: CriminalReviewProgress;
}

export type CriminalReviewProgressCallback = (progress: CriminalReviewProgress) => void;


export interface BulkDismissResult {
  ok: boolean;
  dismissed: Array<{ caseId: string; caseName: string; rootPath: string; documentCount: number }>;
  skipped: Array<{ caseId: string; reason: string }>;
  physicalFilesUntouched: true;
}

// ─── Agent 高危操作审批单（服务端 agent_approvals 表形状） ───────────────
export type AgentApprovalRisk = 'low' | 'medium' | 'high' | 'critical';
export type AgentApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface AgentApprovalItem {
  id: string;
  fingerprint: string;
  tool: string;
  session_kind: 'workbench' | 'wechat' | 'mcp';
  session_key: string;
  args_json: string;
  risk: AgentApprovalRisk;
  status: AgentApprovalStatus;
  result_json: string | null;
  error: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  summary?: string;
  executionState?: 'unclaimed' | 'executing' | 'committed' | 'blocked' | 'unknown';
  canReview?: boolean;
  canApprove?: boolean;
  blockedReason?: string;
}

// ─── 案件「待办与日志」合并工作台：转日志、编辑与本案批量事务 ─────────────
export interface ConvertDeadlineToLogInput {
  date?: string;
  content?: string;
  authorId?: string | null;
  completeDeadline?: boolean;
  /** 所见待办版本：首次请求必须携带，服务端据此做条件写。 */
  expectedUpdatedAt?: string;
  /** 一次意图一个操作号：重试沿用同一号。 */
  operationId?: string;
  /** default：默认转换（同主体同来源只记一次）；new：明确另记一条。缺省按 default。 */
  intent?: 'default' | 'new';
}

/** 分步回执状态：日志与办结分别确认，结果不明时只核对不重做。 */
export interface ConvertDeadlineToLogStep {
  operationId: string;
  state: 'committed' | 'skipped' | 'conflict' | 'manual' | 'not_applied' | 'unknown';
  referenceId?: string;
  message?: string;
}

export interface ConvertDeadlineToLogSteps {
  log: ConvertDeadlineToLogStep;
  deadline: ConvertDeadlineToLogStep;
}

export interface ConvertDeadlineToLogResult {
  log: CaseLogEntry;
  deadline: DeadlineRecord;
  completed: boolean;
  /** 跨系统步骤未能安全办结时给出明确人工核对提示，不伪报整批成功。 */
  completionWarning?: string;
  /** 本次操作号（默认转换协调后可能与客户端请求号一致，重试按此号回查）。 */
  operationId?: string;
  /** committed=所有选定步骤已有凭据；partial=日志已保存但办结未生效/待核对。 */
  state?: 'committed' | 'partial';
  steps?: ConvertDeadlineToLogSteps;
}

export interface CaseLogUpdateInput {
  date?: string;
  content?: string;
  /** 独立的用途变更：仅本机条件更新显式传入时改变可见范围；旧记录不自动改。 */
  clientVisible?: boolean;
  /** 新版本协议字段；旧本机客户端可省略，远程模式必须提供。 */
  expectedRevision?: number;
  operationId?: string;
  reason?: string;
  scope?: 'private' | 'team';
}

export type CaseTodosLogsBatchOperation =
  | {
      op: 'create_deadline';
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
      operationId?: string;
    }
  | {
      op: 'edit_deadline';
      deadlineId: string;
      expectedUpdatedAt?: string;
      title?: string;
      eventType?: string;
      eventDate?: string;
      eventTime?: string | null;
      place?: string | null;
      owner?: string | null;
      notes?: string | null;
      remindBeforeDays?: number[];
      propertySummary?: string | null;
      preservationCourt?: string | null;
    }
  | {
      op: 'reschedule_deadline';
      deadlineId: string;
      eventDate: string;
      eventTime?: string;
      expectedUpdatedAt?: string;
    }
  | {
      op: 'complete_deadline';
      deadlineId: string;
      result?: string;
      expectedUpdatedAt?: string;
      next?: {
        eventType: string;
        title: string;
        eventDate: string;
        eventTime?: string;
        place?: string;
        owner?: string;
        notes?: string;
      };
    }
  | {
      op: 'set_deadline_status';
      deadlineId: string;
      status: DeadlineStatus;
      result?: string;
      expectedUpdatedAt?: string;
    }
  | {
      op: 'convert_deadline_to_log';
      deadlineId: string;
      date?: string;
      content?: string;
      authorId?: string | null;
      completeDeadline?: boolean;
      expectedUpdatedAt?: string;
      operationId?: string;
      intent?: 'default' | 'new';
    }
  | {
      op: 'create_log';
      date: string;
      content: string;
      authorId?: string | null;
      operationId?: string;
    }
  | {
      op: 'update_log';
      logId: string;
      date?: string;
      content?: string;
      expectedRevision: number;
      operationId: string;
    }
  | {
      op: 'merge_logs';
      targetLogId: string;
      sourceLogIds: string[];
      date?: string;
      content: string;
      expectedRevision: number;
      operationId: string;
      sourceRevisions: Record<string, number>;
    };

export interface CaseTodosLogsBatchResult {
  ok: true;
  caseId: string;
  applied: Array<{ index: number; op: string; id: string; summary: string }>;
  pendingDeleteLogIds?: string[];
  deadlines: DeadlineRecord[];
  logs: CaseLogEntry[];
}

export interface DeadlineDeleteTargetInput {
  deadlineId: string;
  expectedUpdatedAt: string;
  targetDigest?: string;
  /** 只限已认证的桌面直连请求。 */
  confirmationToken?: string;
}
export interface CaseTodosLogsDeleteInput {
  deadlineIds?: string[];
  logIds?: string[];
  logTargets?: Array<{ logId: string; expectedRevision: number; operationId: string; confirmationId?: string }>;
  /** 人工直连批量删除须逐项绑定 delete-preview 的核对凭证；代理提议由服务端冻结完整集合与版本。 */
  deadlineTargets?: DeadlineDeleteTargetInput[];
  operationId?: string;
  confirmed?: boolean;
  reason?: string;
}

// ─── 模块 6：事实梳理（legal-fact-chronology 修订底稿与候选投影） ─────────────
export type FactChronologyStatus = 'not_started' | 'ready' | 'partial' | 'blocked' | 'failed';

/** 与 case-qa / hearing-preparation 的案卷点击引用对齐；ref 仅在物理页与唯一登记材料可确定时生成。 */
export interface FactSourceCitation {
  schema_version: 1;
  document_id: string | null;
  material_id: string;
  page: number | null;
  locator: string;
  block_ids: string[];
  quote: string;
  verification_status: string;
  label: string;
  ref: string | null;
}

export interface FactChronologyExcerpt {
  excerpt_id: string;
  material_id: string;
  block_ids: string[];
  locator: string;
  literal_text: string;
  carrier_digest: string;
  verification_status: 'text_read' | 'original_checked' | 'unresolved';
  verification_ref?: string | null;
  fact_ids: string[];
  /** 视图/确认版导出的派生定位，不回写到封存修订 JSONL。 */
  source_citation?: FactSourceCitation;
}

export interface FactChronologyPersonSourceItem {
  value: string;
  source_excerpt_ids: string[];
}

export interface FactChronologyPerson {
  person_id: string;
  display_name: string;
  person_type: 'natural' | 'organization' | 'unknown';
  name_variants: FactChronologyPersonSourceItem[];
  roles: FactChronologyPersonSourceItem[];
  identity_status: 'active' | 'candidate' | 'unresolved' | 'retracted';
  pending: string[];
  revision_log: unknown[];
}

export interface FactChronologyFact {
  fact_id: string;
  statement: string;
  person_ids: string[];
  block_ids: string[];
  time_text: string;
  sort_time: string | null;
  time_precision: 'exact' | 'month' | 'range' | 'relative' | 'unknown';
  evidence_form: string;
  content_nature: string;
  proof_scope: string;
  source_excerpt_ids: string[];
  material_ids: string[];
  reading_status: 'text_read' | 'original_checked' | 'unresolved';
  dispute_status: 'uncontested_record' | 'contested' | 'corroborated' | 'unknown';
  lifecycle_status: 'active' | 'retracted';
  revision_log: unknown[];
}

export interface FactChronologyRelation {
  relation_id: string;
  relation_type: 'supports' | 'contradicts' | 'duplicates' | 'sequence';
  from_type: string;
  from_id: string;
  to_type: string;
  to_id: string;
  basis: string;
  review_status: 'candidate' | 'confirmed' | 'rejected' | string;
}

export interface FactChronologyEvent {
  event_id: string;
  time_text: string;
  persons: string[];
  statement: string;
  fact_ids: string[];
  sources: string[];
  batch_folder?: string | null;
}

export interface FactChronologyValidationView {
  status: 'ready' | 'partial' | 'blocked' | 'failed' | string;
  errors: string[];
  warnings: string[];
  counts: { materials?: number; blocks?: number; excerpts?: number; persons?: number; facts?: number; relations?: number };
}

export interface FactChronologyBatchView {
  batchFolder: string;
  batchId: string;
  revisionId: string;
  /** AI 整理候选状态；ready/partial 仍须律师复核，绝不等于已确认。 */
  status: Exclude<FactChronologyStatus, 'not_started'>;
  /** 待复核 → 已自署复核 → 已封存；仅 finalized 且封存校验一致时才可导出。 */
  reviewStatus: 'pending_lawyer' | 'reviewed' | 'finalized';
  confirmedExportAvailable: boolean;
  reviewed: boolean;
  finalized: boolean;
  /** 当前修订全部复核绑定来源（Q/P/F/R、覆盖账、报告等）的稳定摘要。 */
  revisionDigest: string;
  exportAvailable: boolean;
  reviewedBy?: string;
  reviewedAt?: string;
  finalizedAt?: string;
  finalizedRevision?: string;
  /** 封存发布摘要（与技能 output/current.json 的 revision_digest 一致）。 */
  publicationDigest?: string;
  exportDigest?: string;
  /** 已存在复核记录但其来源摘要与当前候选不一致，必须重新复核。 */
  reviewStale?: boolean;
  createdAt?: string;
  sourceDocumentName?: string;
  sourceSha256?: string;
  ocrMethod?: 'mineru_ocr' | string;
  ocrPageCount?: number;
  ocrAnchorCount?: number;
  textLayerVerdict?: string;
  textLayerReasons?: string[];
  validation?: FactChronologyValidationView;
  chronology?: { events: FactChronologyEvent[] };
  persons?: FactChronologyPerson[];
  facts?: FactChronologyFact[];
  excerpts?: FactChronologyExcerpt[];
  relations?: FactChronologyRelation[];
  coverage?: { total: number; resolved: number };
  error?: string;
}

export interface FactChronologyAttempt {
  attemptId: string;
  documentId: string;
  documentName: string;
  sourceSha256: string;
  status: 'running' | 'ocr_completed' | 'completed' | 'partial' | 'failed';
  startedAt: string;
  finishedAt?: string;
  totalPages?: number;
  pageRange?: { from: number; to: number } | null;
  coveredPages?: number[];
  unreadPages?: number[];
  failedPages?: number[];
  message?: string;
  retriedFromAttemptId?: string;
  recovered?: boolean;
}

export interface FactChronologyResponse {
  caseId: string;
  status: FactChronologyStatus;
  latestBatchFolder?: string;
  batches: FactChronologyBatchView[];
  attempts?: FactChronologyAttempt[];
}

/** 工作台事实复核：固定确认语与逐项清单；服务端拒绝任何未全选的复核请求。 */
export const FACT_CHRONOLOGY_REVIEW_CONFIRMATION = '已逐项复核人物、原文、事实、关系、覆盖账及两表投影';

export const FACT_CHRONOLOGY_REVIEW_CHECKLIST = [
  { key: 'person_identity', label: '人物误并与身份归属已核对' },
  { key: 'statement_attribution', label: '陈述归属与原文主体已核对' },
  { key: 'fact_escalation', label: '事实升级与证明范围已核对' },
  { key: 'adverse_conflicts', label: '不利/冲突/待核事实遗漏已核对' },
  { key: 'relations', label: '关系及当事主体指代已核对' },
  { key: 'coverage', label: '覆盖账与来源原文已核对' },
  { key: 'source_wording', label: '来源措辞与时间表达已核对' },
  { key: 'legal_boundaries', label: '法律定性越界已核对' }
] as const;

export type FactChronologyChecklistKey = typeof FACT_CHRONOLOGY_REVIEW_CHECKLIST[number]['key'];

export interface FactChronologyReviewRequest {
  revisionId: string;
  expectedRevisionDigest: string;
  reviewer: string;
  confirmation: string;
  checklist: Partial<Record<FactChronologyChecklistKey, boolean>>;
  notes?: string;
}

export interface FactChronologyReviewResult {
  ok: true;
  revisionId: string;
  revisionDigest: string;
  reviewer: string;
  reviewedAt: string;
  reviewed: true;
}

export interface FactChronologyFinalizeRequest {
  revisionId: string;
  expectedRevisionDigest: string;
  confirm: true;
}

export interface FactChronologyFinalizeResult {
  ok: true;
  revisionId: string;
  status: 'ready' | 'partial';
  publicationDigest: string;
  finalizedAt: string;
  finalized: true;
}

// ─── 模块 4：合同审查与临时项目（临时项目严禁自动写入 cases） ────────────────
export type ContractReviewRole = '甲方' | '乙方' | '通用';
export type ContractReviewMode = 'full-fix' | 'partial';
/** llm = LLM 按技能主审协议自主审查/起草，脚本只做定位校验与写回；rules = 旧关键词规则筛查（辅助/兼容，不是主审）。 */
export type ContractReviewEngine = 'llm' | 'rules';
/** v0.2 审查尺度请求：auto 由 Skill 按结构地板/模型建议/产出特征解析生效尺度。 */
export type ContractReviewScale = 'auto' | 'concise' | 'standard' | 'deep';
export type ContractReviewEffectiveScale = 'concise' | 'standard' | 'deep';
export type ContractReviewStatus = 'running' | 'succeeded' | 'failed';
export type TempProjectStatus = 'active' | 'converted';
export type TempProjectConversionMode = 'link_case' | 'new_retainer';

export interface ContractReviewRiskSummary {
  id: string;
  name: string;
  category?: string;
  /** LLM 主审发现的标题（旧规则条目可能没有）。 */
  title?: string;
  severity: 'high' | 'medium' | 'low' | string;
  recommendation?: string;
  revised?: string;
  clause?: string[];
  /** 模型建议的处理方式：replace/append/delete/advice_only/no_change（旧规则条目没有）。 */
  action?: string;
  /** LLM 方法论的优先级：red 阻断 / orange 高 / yellow 中 / blue 低（旧规则条目没有）。 */
  priority?: 'red' | 'orange' | 'yellow' | 'blue' | string;
  /** 所属四模块：交易主体/交易内容/交易方式/问题处理/整体。 */
  module?: string;
  /** 问题性质：legality/imbalance/clarity/structure/evidence/language。 */
  issueNature?: string;
  /** 意见类型：explain/suggest/question/remind/warn。 */
  opinionType?: string;
  /** A/B/C 方案：争取/可谈/底线替代；待律师核验。 */
  options?: { primary?: string; fallback?: string; bottom_line?: string };
  origin?: 'llm' | 'rules' | string;
}

export interface ContractReviewSkippedItem {
  id?: string;
  category?: string;
  reason: string;
}

export interface ContractReviewRecord {
  id: string;
  tempProjectId: string;
  caseId?: string | null;
  tempProjectName: string;
  tempProjectStatus: TempProjectStatus;
  originalFileName: string;
  originalSha256: string;
  role: ContractReviewRole;
  mode: ContractReviewMode;
  contractType: string;
  /** 审查方式；历史记录没有该字段时按 rules 兼容展示。 */
  reviewEngine: ContractReviewEngine;
  /** LLM 主审时写入的模型/通道标注（不含密钥）。 */
  reviewerLabel?: string;
  /** LLM 主审的结构化下一步建议（待律师核验）：fix_before_signing/negotiate/sign_with_mitigation/sign_as_is/insufficient_information。 */
  recommendedNextStep?: string;
  /** 请求的审查尺度（v0.2，缺省 auto；历史记录无该字段）。 */
  reviewScale?: ContractReviewScale;
  /** Skill Gate Resolver 解析出的生效尺度（报告 gate_profile.effective_scale）。 */
  effectiveScale?: ContractReviewEffectiveScale;
  status: ContractReviewStatus;
  error?: string;
  risks: ContractReviewRiskSummary[];
  applied: number;
  appended: number;
  skipped: ContractReviewSkippedItem[];
  redlineAvailable: boolean;
  cleanAvailable: boolean;
  reportAvailable: boolean;
  /** v0.7: 是否可下载人类可读的内部审查底稿 Markdown。 */
  reportMarkdownAvailable?: boolean;
  redlineSha256?: string;
  cleanSha256?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TempProjectRecord {
  id: string;
  name: string;
  clientName?: string;
  originalFileName: string;
  originalSha256: string;
  status: TempProjectStatus;
  convertedCaseId?: string | null;
  convertedCaseName?: string;
  conversionMode?: TempProjectConversionMode | null;
  convertedAt?: string | null;
  convertedArtifacts?: Array<{ kind: 'original' | 'redline' | 'clean' | 'report'; fileName: string; caseRelPath: string }>;
  reviewCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ContractReviewListResponse {
  reviews: ContractReviewRecord[];
}

export interface TempProjectListResponse {
  tempProjects: TempProjectRecord[];
}

export type ContractReviewConversionArtifactKind = 'original' | 'redline' | 'clean';

export interface ContractReviewConversionArtifactSelection {
  kind: ContractReviewConversionArtifactKind;
  /** 仅 redline/clean 需要；original 不需要 reviewId。 */
  reviewId?: string;
}

export interface ContractReviewConversionRequest {
  mode: TempProjectConversionMode;
  caseId?: string;
  caseName?: string;
  /** 必须显式 true：转正二次确认由前端收集后提交；服务端不自动建案或关联。 */
  confirm: true;
  /** 稳定操作号：断包/重启恢复必须沿用；目标切换会 409 且新目标零写。 */
  operationId?: string;
  /** 逐件白名单：仅允许 original/redline/clean；内部底稿 JSON 永不随案带入。 */
  artifacts: ContractReviewConversionArtifactSelection[];
}

export interface ContractReviewConversionPlanFile {
  artifactKey: string;
  kind: ContractReviewConversionArtifactKind;
  reviewId?: string;
  fileName: string;
  caseRelPath: string;
  sourceSha256: string;
  /** pending=待补；completed=已完成/已回读；unverified=待核实（源或目标变化/中断）。 */
  status: 'pending' | 'completed' | 'unverified';
}

export interface ContractReviewConversionPlanView {
  operationId: string;
  tempProjectId: string;
  targetCaseId: string;
  targetCaseName: string;
  targetRootPath: string;
  mode: TempProjectConversionMode;
  status: 'in_progress' | 'completed' | 'failed';
  files: ContractReviewConversionPlanFile[];
  createdAt: string;
  updatedAt: string;
}

export interface ContractReviewConversionResponse {
  tempProject: TempProjectRecord;
  caseId: string;
  caseName: string;
  mode: TempProjectConversionMode;
  alreadyConverted: boolean;
  artifacts: Array<{
    kind: ContractReviewConversionArtifactKind | 'report';
    fileName: string;
    caseRelPath: string;
    reviewId?: string;
    sha256?: string;
    status?: 'pending' | 'completed' | 'unverified';
  }>;
  conversionPlan?: ContractReviewConversionPlanView | null;
}
/** 模块 3：本机案件的坚果云汇聚状态。写入共享目录不代表对方已接收。 */
export interface TeamLogStatus {
  enabled: boolean;
  member?: string;
  scope: string;
  root: string;
  pending: number;
  published: number;
  degraded: boolean;
  issues: string[];
  unmapped: Array<{ portableCaseId: string; name: string; number: string }>;
  preview?: Array<{ id: string; date: string; content: string; token: string }>;
}
export interface TeamLogAction {
  scope: string;
  action: 'enable' | 'pause' | 'preview' | 'migrate' | 'link' | 'sync';
  tokens?: string[];
  portableCaseId?: string;
}

/** 案卷根目录 `_案件标识.md`：唯一身份与单案云端能力码（不含个人 Token 或本机绝对路径）。 */
export interface CaseIdentityMarker {
  schemaVersion: number;
  markerType: 'litigation_case_identity';
  portableCaseId: string;
  caseShareKey: string;
  keyVersion: number;
  initialCategory?: CaseBusinessCategory;
  createdAt: string;
}

export type CaseFolderSyncState =
  | 'ok'
  | 'duplicate_identity'
  | 'identity_conflict_copy'
  | 'identity_mismatch'
  | 'key_revoked'
  | 'folder_unavailable';

export interface FolderRenamePreview {
  caseId: string;
  rootPath: string;
  oldBasename: string;
  newBasename: string;
  newPath: string;
  action: 'dismiss_strip' | 'clear_tag' | 'change_category' | 'restore_add_tag';
  canRename: boolean;
  isSyncRoot: boolean;
  conflict: boolean;
  reason?: string;
  message?: string;
}

export interface FolderRenameResult {
  ok: boolean;
  renamed: boolean;
  oldPath: string;
  newPath: string;
  oldBasename: string;
  newBasename: string;
  downgradedToMarkerOnly?: boolean;
  reason?: string;
  message?: string;
}

export type TagScanGroup =
  | 'matched'
  | 'tag_conflict'
  | 'nested_tagged_case'
  | 'category_rule_conflict'
  | 'duplicate_identity'
  | 'identity_conflict_copy'
  | 'tag_exclusion_mismatch';

export interface TagScanItem {
  absPath: string;
  folderName: string;
  sourceRootPath: string;
  group: TagScanGroup;
  category?: CaseBusinessCategory;
  tags: string[];
  portableCaseId?: string;
  hasIdentityMarker: boolean;
  hasPortableMetadata: boolean;
  alreadyRegisteredCaseId?: string | null;
  parentCaseName?: string;
  parentCasePath?: string;
  duplicatePaths?: string[];
  conflictCopies?: string[];
  message?: string;
}

export interface TagScanResult {
  scannedAt: string;
  roots: string[];
  inspectedDirCount: number;
  truncated: boolean;
  counts: LocalScanCounts;
  items: TagScanItem[];
}
