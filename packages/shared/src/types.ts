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
  closedDate?: string;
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
  /** 对话模型上下文窗口（tokens），dsh 内核据此计算自动压缩阈值。 */
  chatContextWindow: number;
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
  id: string;
  caseId: string;
  caseName: string;
  date: string;
  content: string;
  source: 'manual' | 'daily';
  /** 登记时的律师名册 ID；历史数据允许未署名。 */
  authorId: string | null;
  /** 登记时的姓名快照，不随后续名册改名或删除而变化。 */
  authorName: string | null;
  createdAt: string;
}

export interface DailyCaseLogItem {
  id: string;
  content: string;
  status: 'logged' | 'pending';
  candidates: Array<{ caseId: string; caseName: string; caseNumber: string }>;
  log?: CaseLogEntry;
}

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

export interface RetainerGenerateRequest {
  caseId: string;
  /** 勾选律师（顺序即律师1、律师2，最多两名） */
  lawyerIds: string[];
  /**
   * 生成件的保存文件夹（绝对路径）：
   * 缺省平铺写入本案 01_基础信息与代理手续；可自选任意文件夹（如与不同律师合作的坚果云同步文件夹）。
   */
  targetDir?: string;
  caseType: RetainerCaseType;
  partyType?: 'individual' | 'organization';
  feeType?: 'fixed' | 'semi-risk';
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
  /** 显式覆盖律师职务（缺省用名册中的职务） */
  lawyerTitles?: string[];
}

export interface RetainerGeneratedFile {
  fileName: string;
  kind: string;
  role: string;
  /** 案卷根目录下的相对路径 */
  relPath: string;
}

export interface RetainerGenerateResult {
  success: boolean;
  /** 案卷根目录下的批次子目录相对路径 */
  batchDirRelPath: string;
  files: RetainerGeneratedFile[];
  pendingItems: string[];
  errors: string[];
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
  taskId?: string;
  caseId?: string;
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
  needsVerifyCode: boolean;
  prerequisites: string[];
  recentResults: WechatRecentResult[];
  config: WechatChannelConfig;
}

// ─── 平台排除清单（人工确认「这不是案件」，仅删平台登记、不碰物理文件夹） ───────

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

export interface BulkDismissResult {
  ok: boolean;
  dismissed: Array<{ caseId: string; caseName: string; rootPath: string; documentCount: number }>;
  skipped: Array<{ caseId: string; reason: string }>;
  physicalFilesUntouched: true;
}
