import type { CaseProfile } from './types.js';
import type { DocKind } from './docKind.js';

/**
 * 案件概况抽取的公共类型（v0.145 抽取改造 · 共享层）。
 *
 * 改造要点：抽取不再「一次读全、一次给结论」，而是
 *   关键页定位 → 按字段切窗取证 → 逐字引用校验 → 跨文件冲突表 → 「待确认」人工确认。
 * 因此报告除原有汇总字段外，还必须带上候选（candidates）、冲突（conflicts）、
 * 被拒（rejected）、告警（warnings）与截断标记（truncated）。
 *
 * 兼容性要求：profile / updatedFields / sourceDocumentCount / diskReadCount / sources / message
 * 六个既有字段的语义与类型**保持不变**，新字段只做追加。
 */

/** 可抽字段（与 CaseProfile 上由抽取写入的字段一一对应）。 */
export type ProfileExtractionField =
  | 'caseNumber'
  | 'court'
  | 'causeOfAction'
  | 'ourParties'
  | 'opponentParties'
  | 'thirdParties';

/** 全部可抽字段，顺序即确认表展示顺序。 */
export const PROFILE_EXTRACTION_FIELDS: readonly ProfileExtractionField[] = [
  'caseNumber',
  'court',
  'causeOfAction',
  'ourParties',
  'opponentParties',
  'thirdParties'
];

/** 字段中文标签（确认 UI 表头）。 */
export const PROFILE_FIELD_LABELS: Record<ProfileExtractionField, string> = {
  caseNumber: '案号',
  court: '法院',
  causeOfAction: '案由',
  ourParties: '我方当事人',
  opponentParties: '对方当事人',
  thirdParties: '第三人'
};

/**
 * 候选确认状态：
 * - pending：待律师确认（v0.145 默认状态，未经确认不得写入概况）；
 * - confirmed：律师已确认，可写入；
 * - rejected：律师否决或校验不通过。
 */
export type ProfileCandidateStatus = 'pending' | 'confirmed' | 'rejected';

/**
 * 单个字段候选。数组型字段（当事人）一个候选人一条，value 是单个名称；
 * 其余字段一条候选即一个完整取值。
 */
export interface ProfileCandidate {
  /** 候选唯一 id（用于确认表回传与去重）。 */
  id: string;
  field: ProfileExtractionField;
  /** 候选值：当事人字段为单个名称，其余字段为完整取值。 */
  value: string;
  status: ProfileCandidateStatus;
  /** 0~1，用于确认表排序；逐字引用校验失败时必须为 0。 */
  confidence: number;
  /** 来源原文的逐字引用（必须是同页原文的子串）。 */
  quote: string;
  /** 引用是否逐字命中原文；false 表示该候选只能人工核对，不得自动写入。 */
  quoteVerified: boolean;
  /** 原件或登记页已失效。仍可查看或忽略，不参与本次冲突，也不可采纳。 */
  sourceChanged?: boolean;
  /** 引文所在物理页码（从 1 起；无法定位记 0）。 */
  page: number;
  /** 来源材料（案卷内相对路径或文件名）。 */
  source: string;
  /** 来源文书类型，供角色判定与展示。 */
  docKind?: DocKind;
  /** 命中位置说明，如「首页抬头」「判决主文段」，便于律师回看。 */
  locatorLabel?: string;
  /** 待确认/被否决的原因（例如引用未逐字命中、命中代称词）。 */
  reason?: string;
  /** 记录时间（ISO），便于确认表显示新鲜度。 */
  updatedAt?: string;
}

/** 冲突的处置状态：自动取高置信度（auto）/ 挂起待确认（pending_manual）/ 律师已决（resolved_manual）。 */
export type ProfileConflictResolution = 'auto' | 'pending_manual' | 'resolved_manual';

/**
 * 跨文件冲突：同一字段在不同材料里给出不同取值时，把所有候选并列，
 * 由律师在确认表里一次选定；系统绝不静默择一。
 */
export interface ProfileConflict {
  /** 冲突唯一 id。 */
  id: string;
  field: ProfileExtractionField;
  /** 参与冲突的全部候选（含最终被选中的那条）。 */
  candidates: ProfileCandidate[];
  /** 冲突描述，可直接作为确认表标题，如「案号存在 3 个不同取值」。 */
  message: string;
  resolution: ProfileConflictResolution;
  /** 已选定的候选 id；未定时为空（此时必须走人工确认）。 */
  chosenCandidateId?: string;
}

/** 被拒绝的候选（引用校验失败、命中代称词、类型不在白名单等），保留原因供追溯。 */
export interface RejectedProfileCandidate {
  field: ProfileExtractionField;
  /** 被拒的原始取值。 */
  value: string;
  /** 来源材料（无来源时为空串）。 */
  source: string;
  /** 拒绝原因（可直接展示）。 */
  reason: string;
}

/**
 * 抽取报告。既有六个字段语义不变，仅追加 conflicts / candidates / rejected / warnings / truncated。
 */
export interface ProfileExtractionReport {
  /** 抽取后的案件概况（未确认的新值不得写入这里）。 */
  profile: CaseProfile;
  /** 本次确认写入概况的字段。 */
  updatedFields: ProfileExtractionField[];
  /** 参与抽取的来源材料份数。 */
  sourceDocumentCount: number;
  /** 其中来自磁盘原件（而非已解析文本）的份数。 */
  diskReadCount: number;
  /** 字段级来源引证（既有结构，保持 field/source/quote）。 */
  sources: Array<{ field: string; source: string; quote: string }>;
  /** 给用户的一句话结果说明。 */
  message: string;
  /** 跨文件冲突表。 */
  conflicts: ProfileConflict[];
  /** 全部候选（含已确认与被拒的，便于前端一次渲染）。 */
  candidates: ProfileCandidate[];
  /** 被拒绝的候选及原因。 */
  rejected: RejectedProfileCandidate[];
  /** 非致命告警（关键页未定位、材料读取失败、字段窗截断等）。 */
  warnings: string[];
  /** 是否因材料过多/超长而截断（截断时 message 必须提示人工复核）。 */
  truncated: boolean;
}
