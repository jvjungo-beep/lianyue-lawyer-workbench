import fs from 'node:fs';
import path from 'node:path';
import { createModelClient, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';
import { runLegalFactPython } from './factChronologyBridge.js';

/**
 * 模块 6 抽取 worker：legal-fact-chronology 只提供契约与机器门禁，不调用模型。
 * 本文件用工作台既有 chat provider 将 blocks 整理成 Q/P/F/R + 覆盖账候选，
 * 运行 validate_facts.py，失败时把错误反馈给模型重试（默认 2 轮）。
 *
 * 重要边界：
 * - 只产出 text_read 候选；绝不伪报 original_checked（原图/原件核读只能由真实核读记录产生）；
 * - 不按昵称/相似度合并人物，不把聊天/收据断言升级为底层事实，不做法律定性；
 * - 模型未配置/隐私模式关闭时返回 blocked，不发起任何外呼。
 */

export interface FactWorkerBlock {
  block_id: string;
  material_id?: string;
  locator: string;
  text: string;
}

export interface FactWorkerValidation {
  status: string;
  errors: string[];
  warnings: string[];
  counts: Record<string, number>;
}

export interface FactWorkerCounts {
  excerpts: number;
  persons: number;
  facts: number;
  relations: number;
  blocks: number;
}

export interface FactWorkerResult {
  status: 'succeeded' | 'blocked' | 'failed';
  errors: string[];
  warnings: string[];
  counts: FactWorkerCounts;
  validation?: FactWorkerValidation;
  attempts: number;
  message?: string;
}

export type FactModelMessage = { role: 'system' | 'user'; content: string };
export type FactModelClassifier = (messages: FactModelMessage[]) => Promise<string>;

export interface ExtractFactsOptions {
  /** 缺省使用工作台当前 chat 模型；显式 null 表示禁用模型（测试/用户关闭），不发外呼。 */
  classifier?: FactModelClassifier | null;
  attempts?: number;
  maxCharsPerChunk?: number;
  maxBlocksPerChunk?: number;
  materialId: string;
  effectiveTextDigest: string;
  onProgress?: (message: string) => void;
}

const ALLOWED_PERSON_TYPES = new Set(['natural', 'organization', 'unknown']);
const ALLOWED_IDENTITY = new Set(['active', 'candidate', 'unresolved', 'retracted']);
const ALLOWED_PRECISION = new Set(['exact', 'month', 'range', 'relative', 'unknown']);
const ALLOWED_EVIDENCE_FORM = new Set([
  'documentary', 'electronic_data', 'audio_visual', 'party_statement', 'witness_testimony',
  'expert_opinion', 'inspection_record', 'physical', 'other', 'unknown'
]);
const ALLOWED_CONTENT_NATURE = new Set([
  'unilateral_assertion', 'bilateral_record', 'third_party_record', 'transaction_record',
  'contractual_terms', 'court_finding', 'analyst_inference', 'other'
]);
const ALLOWED_PROOF_SCOPE = new Set([
  'document_formed', 'statement_made', 'content_recorded', 'event_recorded',
  'bilateral_confirmation_appearance', 'court_found', 'underlying_fact_pending'
]);
const ALLOWED_DISPUTE = new Set(['uncontested_record', 'contested', 'corroborated', 'unknown']);
const ALLOWED_COVERAGE = new Set(['source_only', 'duplicate', 'out_of_scope', 'unreadable']);
const ATTRIBUTION_RE = /称|主张|表示|陈述|否认|通知|承诺|确认|载明|记载|显示/;

class ModelOutputFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelOutputFormatError';
  }
}

const SYSTEM_PROMPT = `你是律师工作台模块 6 的案卷事实整理者，唯一职责是依据给定内容块整理人物、原文摘录、原子事实、关系与覆盖账。
必须遵守：
1. 只使用给定内容块；不得补写没有原文的内容，不得用常识推断日期、身份、金额或关系。
2. 每条事实只表达一个可核验命题；保留原文的否定、条件、例外和归属。
3. 区分“材料证明某人作出陈述”和“陈述内容真实”：聊天记录、收据、单方函件只写“某材料显示某人称/主张/表示……”，proof_scope=statement_made，必须保留陈述者；不得升级为已付款、已欠款或法院认定。银行回单/发票写“回单/发票载明”，不得直接写成资金真实收付或基础事实。
4. 合同/协议条款写 content_nature=contractual_terms、proof_scope=content_recorded；书中法院“本院查明/认定”才可写 court_finding；不得作法律定性、请求权、抗辩、证据采信或胜负判断。
5. 人物不得按昵称、相似度、频次或角色猜测合并。真实身份不确定时 identity_status=candidate，pending 写明待核事项；每个姓名/角色都必须有 source_excerpt_keys。
6. Q 的 literal_text 必须逐字来自对应块的文字（可跨相邻块，但不得拼接不存在的句子）。所有输出统一标记 reading_status=text_read、verification_status=text_read；禁止输出 original_checked。
7. 第一轮全量登记：每个给定 B 块必须在 coverage 中处置为 extracted/source_only/duplicate/out_of_scope/unreadable；非 extracted 必须写 reason。没有可独立核验事实的块用 source_only 并保留原文备查。
8. time_text 保留原文表达；无法确定时写“时间待核”且 sort_time=null、time_precision=unknown，不得编造日期。
只输出一个合法 JSON 对象，不要 Markdown 代码块、解释或分析过程。`;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown, max = 4000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function asStringArray(value: unknown, max = 80): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map((item) => asString(item, 500)).filter(Boolean))).slice(0, max);
}

function normalizeLiteral(value: string): string {
  return value.replace(/\s+/g, '');
}

function parseModelJson(raw: string): Record<string, unknown> {
  const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* fall through */ }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  }
  throw new Error('模型未返回可解析的 JSON 对象');
}

function padNumber(prefix: string, value: number, width: number): string {
  return `${prefix}${String(value).padStart(width, '0')}`;
}

function normalizeSortTime(value: unknown): string | null {
  const text = asString(value, 80);
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const normalized = `${text}T00:00:00+08:00`;
    return Number.isFinite(Date.parse(normalized)) ? normalized : null;
  }
  return Number.isFinite(Date.parse(text)) ? text : null;
}

function localKey(item: Record<string, unknown>, candidates: string[], fallback: string): string {
  for (const field of candidates) {
    const value = asString(item[field], 120);
    if (value) return value;
  }
  return fallback;
}

function normalizeSourceItems(
  raw: unknown,
  qKeyToId: Map<string, string>,
  options: { fallbackValue?: string; fallbackExcerptKeys?: string[] } = {}
): Array<{ value: string; source_excerpt_ids: string[] }> {
  const rows: Array<{ value: string; source_excerpt_ids: string[] }> = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === 'string') {
        const value = entry.trim();
        const keys = options.fallbackExcerptKeys || [];
        const ids = keys.map((key) => qKeyToId.get(key)).filter((id): id is string => Boolean(id));
        if (value && ids.length) rows.push({ value, source_excerpt_ids: Array.from(new Set(ids)) });
        continue;
      }
      const item = asRecord(entry);
      const value = asString(item.value ?? item.name ?? item.label, 300);
      const keys = [
        ...asStringArray(item.source_excerpt_keys, 40),
        ...asStringArray(item.source_excerpt_ids, 40)
      ];
      const ids = keys.map((key) => qKeyToId.get(key)).filter((id): id is string => Boolean(id));
      if (value && ids.length) rows.push({ value, source_excerpt_ids: Array.from(new Set(ids)) });
    }
  }
  if (!rows.length && options.fallbackValue && options.fallbackExcerptKeys?.length) {
    const ids = options.fallbackExcerptKeys.map((key) => qKeyToId.get(key)).filter((id): id is string => Boolean(id));
    if (ids.length) rows.push({ value: options.fallbackValue, source_excerpt_ids: Array.from(new Set(ids)) });
  }
  return rows;
}

interface Chunk {
  blocks: FactWorkerBlock[];
  text: string;
}

function buildChunks(blocks: FactWorkerBlock[], maxChars: number, maxBlocks: number): Chunk[] {
  const chunks: Chunk[] = [];
  let current: FactWorkerBlock[] = [];
  let currentChars = 0;
  const flush = () => {
    if (!current.length) return;
    chunks.push({
      blocks: current,
      text: current.map((block) => `【块 ${block.block_id}｜${block.locator}】\n${block.text}`).join('\n\n')
    });
    current = [];
    currentChars = 0;
  };
  for (const block of blocks) {
    const length = block.text.length + 80;
    if (current.length && (current.length >= maxBlocks || currentChars + length > maxChars)) flush();
    current.push(block);
    currentChars += length;
  }
  flush();
  return chunks;
}

function modelOutputSchemaPrompt(): string {
  return `请输出 JSON：
{
  "excerpts": [{"key":"q1","block_ids":["B000001"],"locator":"第1页第2行","literal_text":"逐字原文"}],
  "persons": [{"key":"p1","display_name":"显示名称","person_type":"natural|organization|unknown","name_variants":[{"value":"名称变体","source_excerpt_keys":["q1"]}],"roles":[{"value":"材料载明的角色","source_excerpt_keys":["q1"]}],"identity_status":"active|candidate|unresolved","pending":["待核事项"]}],
  "facts": [{"key":"f1","statement":"原子事实表述","person_keys":["p1"],"excerpt_keys":["q1"],"time_text":"原文时间表达或时间待核","sort_time":"ISO时间或null","time_precision":"exact|month|range|relative|unknown","evidence_form":"documentary|electronic_data|audio_visual|party_statement|witness_testimony|expert_opinion|inspection_record|physical|other|unknown","content_nature":"unilateral_assertion|bilateral_record|third_party_record|transaction_record|contractual_terms|court_finding|other","proof_scope":"document_formed|statement_made|content_recorded|event_recorded|bilateral_confirmation_appearance|court_found|underlying_fact_pending","reading_status":"text_read","dispute_status":"uncontested_record|contested|corroborated|unknown"}],
  "relations": [{"from_type":"fact|person","from_key":"f1","to_type":"fact|person","to_key":"f2","relation_type":"supports|contradicts|duplicates|sequence","basis":"依据摘要","review_status":"candidate"}],
  "coverage": [{"block_id":"B000001","status":"extracted|source_only|duplicate|out_of_scope|unreadable","fact_keys":["f1"],"reason":"非 extracted 时必填"}]
}
每个 excerpts 必须且只能包含一个 block_id，literal_text 必须逐字来自这一单块的原文；禁止跨块拼接，跨块内容拆成多条 Q/F。
proof_scope=statement_made 必须在 statement 保留真实陈述者/归属措辞，并在 person_keys 指向该陈述者对应的 P。
每个给定块都必须出现在 coverage；每个 excerpt/person/fact 的 key 必须使用简单唯一英文数字标识并在本块内引用一致。不要输出最终 Q/P/F/R 编号。`;
}

function createDefaultClassifier(): { classifier?: FactModelClassifier; blockedMessage?: string } {
  try {
    const model = resolveChatModel();
    if (!model.isLocal && !model.apiKey) {
      return { blockedMessage: '未配置文本模型密钥，无法发起抽取' };
    }
    const client = createModelClient(model);
    const defaults = getModelRequestDefaults(model);
    return {
      classifier: async (messages) => {
        const completion = await client.chat.completions.create({
          ...defaults,
          messages,
          response_format: { type: 'json_object' },
          temperature: 0.1
        });
        const choice = completion.choices[0];
        if (choice?.finish_reason === 'length') {
          throw new ModelOutputFormatError('模型输出达到 token 上限（finish_reason=length）');
        }
        const content = choice?.message?.content;
        if (typeof content !== 'string' || !content.trim()) throw new Error('模型未返回抽取内容');
        return content;
      }
    };
  } catch (error) {
    return { blockedMessage: `模型通道不可用（${error instanceof Error ? error.message : String(error)}）` };
  }
}

/**
 * 在做任何 PRO 4000 OCR 之前先确认本次抽取是否具备可用模型通道。
 * 显式禁用、缺少密钥或隐私模式禁止云端模型时返回 blocked 信息且不初始化外呼。
 */
export function resolveFactModelForRun(
  explicit?: FactModelClassifier | null
): { classifier?: FactModelClassifier; blockedMessage?: string } {
  if (explicit === null) return { blockedMessage: '抽取模型已被禁用' };
  if (explicit) return { classifier: explicit };
  return createDefaultClassifier();
}

interface RawFact {
  key: string;
  statement: string;
  qKeys: string[];
  pKeys: string[];
  timeText: string;
  sortTime: string | null;
  timePrecision: string;
  evidenceForm: string;
  contentNature: string;
  proofScope: string;
  disputeStatus: string;
}

interface RawPerson {
  key: string;
  displayName: string;
  personType: string;
  nameVariants: Array<{ value: string; source_excerpt_ids: string[] }>;
  roles: Array<{ value: string; source_excerpt_ids: string[] }>;
  identityStatus: string;
  pending: string[];
}

function mergeChunk(
  output: Record<string, unknown>,
  chunk: Chunk,
  materialId: string,
  digest: string,
  state: {
    excerpts: FactChronologyOutputExcerpt[];
    persons: FactChronologyOutputPerson[];
    facts: FactChronologyOutputFact[];
    relations: FactChronologyOutputRelation[];
    coverage: Map<string, FactChronologyOutputCoverage>;
  }
): void {
  const blockMap = new Map(chunk.blocks.map((block) => [block.block_id, block]));

  // 1) Q：先校验逐字命中，未命中直接不登记，避免把幻觉文本带入事实链。
  const qKeyToId = new Map<string, string>();
  const localExcerpts = new Map<string, { id: string; blockIds: string[]; locator: string; literal: string }>();
  const rawExcerpts = Array.isArray(output.excerpts) ? output.excerpts : [];
  rawExcerpts.forEach((raw, index) => {
    const item = asRecord(raw);
    const local = localKey(item, ['key', 'excerpt_key', 'excerpt_id'], `q${index + 1}`);
    if (localExcerpts.has(local)) return;
    const blockIds = asStringArray(item.block_ids, 12).filter((id) => blockMap.has(id));
    if (!blockIds.length) return;
    // 单条 Q 必须逐字来自同一个真实内容块。禁止先拼接跨块文本再去空白子串匹配，
    // 否则可以把两个块的首尾拼成原文中并不存在的连续句；跨块内容应拆成多条 Q/F。
    if (blockIds.length !== 1) return;
    const literal = asString(item.literal_text ?? item.literal, 4000);
    if (!literal) return;
    const haystack = normalizeLiteral(blockMap.get(blockIds[0])?.text || '');
    if (!normalizeLiteral(literal) || !haystack.includes(normalizeLiteral(literal))) return;
    const id = padNumber('Q', state.excerpts.length + 1, 6);
    // 页/块定位取自已登记内容块，而不是信任模型自由生成的 locator。
    const locator = blockMap.get(blockIds[0])?.locator || '定位待核';
    qKeyToId.set(local, id);
    localExcerpts.set(local, { id, blockIds, locator, literal });
    state.excerpts.push({
      excerpt_id: id,
      material_id: materialId,
      block_ids: blockIds,
      locator,
      literal_text: literal,
      carrier_digest: digest,
      verification_status: 'text_read',
      verification_ref: null,
      fact_ids: []
    });
  });

  // 2) P：仅保留有真实 Q 来源的人物；不跨块/跨昵称合并。
  const pKeyToId = new Map<string, string>();
  const rawPersons = Array.isArray(output.persons) ? output.persons : [];
  rawPersons.forEach((raw, index) => {
    const item = asRecord(raw);
    const local = localKey(item, ['key', 'person_key', 'person_id'], `p${index + 1}`);
    if (pKeyToId.has(local)) return;
    const displayName = asString(item.display_name ?? item.name, 200);
    if (!displayName) return;
    const qKeysForName = [
      ...asStringArray(item.source_excerpt_keys, 20),
      ...Array.from(localExcerpts.entries()).filter(([, value]) => normalizeLiteral(value.literal).includes(normalizeLiteral(displayName))).map(([key]) => key)
    ].filter((key, idx, arr) => arr.indexOf(key) === idx);
    const variants = normalizeSourceItems(item.name_variants, qKeyToId, {
      fallbackValue: displayName,
      fallbackExcerptKeys: qKeysForName
    });
    const roles = normalizeSourceItems(item.roles, qKeyToId);
    if (!variants.length && !roles.length) return;
    const rawType = asString(item.person_type, 40);
    const personType = ALLOWED_PERSON_TYPES.has(rawType) ? rawType : 'unknown';
    const rawIdentity = asString(item.identity_status, 40);
    const pending = asStringArray(item.pending, 20);
    let identityStatus = ALLOWED_IDENTITY.has(rawIdentity) ? rawIdentity : 'candidate';
    if (identityStatus === 'retracted') return; // 本轮抽取不主动撤回历史；撤回须走修订流程。
    if (identityStatus === 'active' && (personType === 'unknown' || pending.length > 0)) identityStatus = 'candidate';
    const id = padNumber('P', state.persons.length + 1, 4);
    pKeyToId.set(local, id);
    state.persons.push({
      person_id: id,
      display_name: displayName,
      person_type: personType as FactChronologyOutputPerson['person_type'],
      name_variants: variants,
      roles,
      identity_status: identityStatus as FactChronologyOutputPerson['identity_status'],
      pending,
      revision_log: []
    });
  });

  // 3) F：必须先有有效 Q；人物引用可选，未解析的本地 key 丢弃而非猜测。
  const fKeyToId = new Map<string, string>();
  const localFacts: RawFact[] = [];
  const rawFacts = Array.isArray(output.facts) ? output.facts : [];
  rawFacts.forEach((raw, index) => {
    const item = asRecord(raw);
    const local = localKey(item, ['key', 'fact_key', 'fact_id'], `f${index + 1}`);
    if (localFacts.some((fact) => fact.key === local)) return;
    const statementRaw = asString(item.statement, 4000);
    const qKeys = asStringArray(item.excerpt_keys, 24).filter((key) => localExcerpts.has(key));
    if (!statementRaw || !qKeys.length) return;
    const contentNature = asString(item.content_nature, 60);
    const proofScope = asString(item.proof_scope, 60);
    if (!ALLOWED_CONTENT_NATURE.has(contentNature)) {
      throw new ModelOutputFormatError(`模型事实 content_nature 缺失或非法：${contentNature || '空'}；不得静默降级为 other`);
    }
    if (!ALLOWED_PROOF_SCOPE.has(proofScope)) {
      throw new ModelOutputFormatError(`模型事实 proof_scope 缺失或非法：${proofScope || '空'}；不得静默降级为 content_recorded`);
    }
    const pKeys = asStringArray(item.person_keys, 40).filter((key) => pKeyToId.has(key));
    if (proofScope === 'statement_made') {
      // 严禁程序补“材料记载：”绕过校验。必须由模型保留真实陈述者/归属措辞，否则整组重试。
      if (!ATTRIBUTION_RE.test(statementRaw) || !pKeys.length) {
        throw new ModelOutputFormatError('proof_scope=statement_made 的陈述未保留真实陈述者或归属措辞；不得自动补前缀伪装归属');
      }
    }
    const timePrecisionRaw = asString(item.time_precision, 40);
    const evidenceFormRaw = asString(item.evidence_form, 40);
    const disputeStatusRaw = asString(item.dispute_status, 40);
    if (!ALLOWED_PRECISION.has(timePrecisionRaw)) throw new ModelOutputFormatError(`模型事实 time_precision 缺失或非法：${timePrecisionRaw || '空'}`);
    if (!ALLOWED_EVIDENCE_FORM.has(evidenceFormRaw)) throw new ModelOutputFormatError(`模型事实 evidence_form 缺失或非法：${evidenceFormRaw || '空'}`);
    if (!ALLOWED_DISPUTE.has(disputeStatusRaw)) throw new ModelOutputFormatError(`模型事实 dispute_status 缺失或非法：${disputeStatusRaw || '空'}`);
    localFacts.push({
      key: local,
      statement: statementRaw,
      qKeys,
      pKeys,
      timeText: asString(item.time_text, 300) || '时间待核',
      sortTime: normalizeSortTime(item.sort_time),
      timePrecision: timePrecisionRaw,
      evidenceForm: evidenceFormRaw,
      contentNature,
      proofScope,
      disputeStatus: disputeStatusRaw
    });
  });

  for (const local of localFacts) {
    const id = padNumber('F', state.facts.length + 1, 6);
    const sourceExcerptIds = Array.from(new Set(local.qKeys.map((key) => localExcerpts.get(key)!.id)));
    const blockIds = Array.from(new Set(local.qKeys.flatMap((key) => localExcerpts.get(key)!.blockIds)));
    let timePrecision = local.timePrecision;
    if (!local.sortTime && timePrecision !== 'relative' && timePrecision !== 'unknown') timePrecision = 'unknown';
    fKeyToId.set(local.key, id);
    state.facts.push({
      fact_id: id,
      statement: local.statement,
      person_ids: Array.from(new Set(local.pKeys.map((key) => pKeyToId.get(key)).filter((pid): pid is string => Boolean(pid)))),
      block_ids: blockIds,
      time_text: local.timeText,
      sort_time: local.sortTime,
      time_precision: timePrecision as FactChronologyOutputFact['time_precision'],
      evidence_form: local.evidenceForm,
      content_nature: local.contentNature,
      proof_scope: local.proofScope,
      source_excerpt_ids: sourceExcerptIds,
      material_ids: [materialId],
      reading_status: 'text_read',
      dispute_status: local.disputeStatus as FactChronologyOutputFact['dispute_status'],
      lifecycle_status: 'active',
      revision_log: []
    });
  }

  // 4) 反向引用：Q.fact_ids 与事实来源同步；同时回填覆盖账的 extracted 关联。
  for (const fact of state.facts) {
    for (const qid of fact.source_excerpt_ids) {
      const excerpt = state.excerpts.find((row) => row.excerpt_id === qid);
      if (excerpt && !excerpt.fact_ids.includes(fact.fact_id)) excerpt.fact_ids.push(fact.fact_id);
    }
  }

  // 5) R：只保留两端已解析的关系；模型给的 confirmed 一律降为 candidate，等待律师确认。
  const rawRelations = Array.isArray(output.relations) ? output.relations : [];
  rawRelations.forEach((raw, index) => {
    const item = asRecord(raw);
    const fromType = asString(item.from_type, 20);
    const toType = asString(item.to_type, 20);
    const resolve = (type: string, key: string): string | null => {
      if (type === 'fact') return fKeyToId.get(key) || null;
      if (type === 'person') return pKeyToId.get(key) || null;
      if (type === 'material' && key) return materialId;
      return null;
    };
    const fromKey = asString(item.from_key ?? item.from_id, 120);
    const toKey = asString(item.to_key ?? item.to_id, 120);
    const fromId = resolve(fromType, fromKey);
    const toId = resolve(toType, toKey);
    const relationType = asString(item.relation_type, 30);
    if (!fromId || !toId || !['supports', 'contradicts', 'duplicates', 'sequence'].includes(relationType)) return;
    state.relations.push({
      relation_id: padNumber('R', state.relations.length + 1, 6),
      relation_type: relationType as FactChronologyOutputRelation['relation_type'],
      from_type: fromType as FactChronologyOutputRelation['from_type'],
      from_id: fromId,
      to_type: toType as FactChronologyOutputRelation['to_type'],
      to_id: toId,
      basis: asString(item.basis, 800) || '模型整理候选关系，待律师复核',
      review_status: 'candidate'
    });
  });

  // 6) 覆盖账：逐块闭合；块没有有效事实时一律 source_only 并说明，不伪报 extracted。
  const rawCoverage = new Map<string, Record<string, unknown>>();
  for (const raw of Array.isArray(output.coverage) ? output.coverage : []) {
    const item = asRecord(raw);
    const bid = asString(item.block_id, 80);
    if (blockMap.has(bid)) rawCoverage.set(bid, item);
  }
  for (const block of chunk.blocks) {
    if (state.coverage.has(block.block_id)) continue;
    const factIds = state.facts.filter((fact) => fact.block_ids.includes(block.block_id)).map((fact) => fact.fact_id);
    if (factIds.length) {
      state.coverage.set(block.block_id, {
        block_id: block.block_id, material_id: materialId, status: 'extracted', fact_ids: factIds, reason: ''
      });
      continue;
    }
    const raw = rawCoverage.get(block.block_id) || {};
    const status = asString(raw.status, 30);
    const reason = asString(raw.reason, 500);
    state.coverage.set(block.block_id, {
      block_id: block.block_id,
      material_id: materialId,
      status: ALLOWED_COVERAGE.has(status) ? status as FactChronologyOutputCoverage['status'] : 'source_only',
      fact_ids: [],
      reason: ALLOWED_COVERAGE.has(status) && reason ? reason : '未提取可独立核验的事实，仅保留原文备查'
    });
  }
}

export interface FactChronologyOutputExcerpt {
  excerpt_id: string; material_id: string; block_ids: string[]; locator: string; literal_text: string;
  carrier_digest: string; verification_status: 'text_read'; verification_ref: null; fact_ids: string[];
}
export interface FactChronologyOutputPerson {
  person_id: string; display_name: string; person_type: 'natural' | 'organization' | 'unknown';
  name_variants: Array<{ value: string; source_excerpt_ids: string[] }>;
  roles: Array<{ value: string; source_excerpt_ids: string[] }>;
  identity_status: 'active' | 'candidate' | 'unresolved'; pending: string[]; revision_log: unknown[];
}
export interface FactChronologyOutputFact {
  fact_id: string; statement: string; person_ids: string[]; block_ids: string[]; time_text: string;
  sort_time: string | null; time_precision: 'exact' | 'month' | 'range' | 'relative' | 'unknown';
  evidence_form: string; content_nature: string; proof_scope: string; source_excerpt_ids: string[];
  material_ids: string[]; reading_status: 'text_read';
  dispute_status: 'uncontested_record' | 'contested' | 'corroborated' | 'unknown';
  lifecycle_status: 'active'; revision_log: unknown[];
}
export interface FactChronologyOutputRelation {
  relation_id: string; relation_type: 'supports' | 'contradicts' | 'duplicates' | 'sequence';
  from_type: 'material' | 'fact' | 'person' | 'event'; from_id: string;
  to_type: 'material' | 'fact' | 'person' | 'event'; to_id: string;
  basis: string; review_status: 'candidate';
}
export interface FactChronologyOutputCoverage {
  block_id: string; material_id: string;
  status: 'extracted' | 'source_only' | 'duplicate' | 'out_of_scope' | 'unreadable';
  fact_ids: string[]; reason: string;
}

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
}

function writeJsonl(filePath: string, rows: unknown[]): void {
  fs.writeFileSync(filePath, rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''), 'utf-8');
}

async function validateRevisionWithSkill(revisionAbsPath: string): Promise<FactWorkerValidation> {
  const result = await runLegalFactPython(
    'scripts/validate_facts.py',
    ['--revision', revisionAbsPath],
    { timeoutMs: 60_000 }
  );
  try {
    const parsed = JSON.parse(result.stdout.trim() || '{}') as Partial<FactWorkerValidation>;
    if (!Array.isArray(parsed.errors) || !Array.isArray(parsed.warnings)) {
      throw new Error('缺少 errors/warnings');
    }
    return {
      status: String(parsed.status || (parsed.errors.length ? 'blocked' : 'ready')),
      errors: parsed.errors.map((item) => String(item)),
      warnings: parsed.warnings.map((item) => String(item)),
      counts: (parsed.counts || {}) as Record<string, number>
    };
  } catch (error) {
    const detail = result.stderr || result.stdout || result.error?.message || '';
    return {
      status: 'failed',
      errors: [`validate_facts.py 未返回合法 JSON（exit ${result.exitCode}）：${String(detail).slice(-400)}`],
      warnings: [],
      counts: {}
    };
  }
}

function emptyState() {
  return {
    excerpts: [] as FactChronologyOutputExcerpt[],
    persons: [] as FactChronologyOutputPerson[],
    facts: [] as FactChronologyOutputFact[],
    relations: [] as FactChronologyOutputRelation[],
    coverage: new Map<string, FactChronologyOutputCoverage>()
  };
}

/**
 * 对候选修订目录写入 Q/P/F/R + 覆盖账，运行 validate_facts.py，错误时反馈重试。
 * 调用前修订必须尚未封存；本函数只写候选，不负责 render/finalize。
 */
export async function extractFactsForRevision(
  revisionAbsPath: string,
  blocks: FactWorkerBlock[],
  options: ExtractFactsOptions
): Promise<FactWorkerResult> {
  const counts: FactWorkerCounts = { excerpts: 0, persons: 0, facts: 0, relations: 0, blocks: blocks.length };
  if (!blocks.length) {
    return { status: 'failed', errors: ['候选修订没有可读取的内容块'], warnings: [], counts, attempts: 0 };
  }
  const resolved = resolveFactModelForRun(options.classifier);
  if (!resolved.classifier) {
    return {
      status: 'blocked',
      errors: [],
      warnings: [],
      counts,
      attempts: 0,
      message: `${resolved.blockedMessage || '模型通道不可用'}；未发起任何外部模型请求`
    };
  }
  const classifier = resolved.classifier;
  const attempts = Math.max(1, Math.min(4, Math.floor(options.attempts ?? 2)));
  // 真实 37 页案卷曾在约 2.6 万字符的密集组触及输出上限；默认降低单组输入并监听 finish_reason。
  const chunks = buildChunks(blocks, options.maxCharsPerChunk ?? 16_000, options.maxBlocksPerChunk ?? 20);
  let lastValidation: FactWorkerValidation | undefined;
  let lastState = emptyState();
  let feedback = '';

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const state = emptyState();
    let modelFailure = '';
    let formatFailure = '';
    const processChunk = async (chunk: Chunk, label: string, depth = 0): Promise<void> => {
      options.onProgress?.(`正在整理内容块（${label}，第 ${attempt}/${attempts} 轮）...`);
      const userPrompt = [
        `【材料】${options.materialId}（有效文本摘要 ${options.effectiveTextDigest.slice(0, 16)}…）`,
        ...(feedback ? [`【上一轮校验错误；请完整修正后重新输出本组全部对象】\n${feedback}`] : []),
        `【本组内容块；只能引用以下 B 块】\n${chunk.text}`,
        modelOutputSchemaPrompt()
      ].join('\n\n');
      const splitAndRetry = async (reason: string): Promise<boolean> => {
        if (chunk.blocks.length <= 1 || depth >= 6) return false;
        // 只重试失败的那组并二分块，不丢弃已成功整理的其它块，也不把截断输出当合法候选。
        const middle = Math.ceil(chunk.blocks.length / 2);
        const firstBlocks = chunk.blocks.slice(0, middle);
        const secondBlocks = chunk.blocks.slice(middle);
        const makeSubChunk = (part: FactWorkerBlock[]): Chunk => ({
          blocks: part,
          text: part.map((block) => `【块 ${block.block_id}｜${block.locator}】\n${block.text}`).join('\n\n')
        });
        options.onProgress?.(
          `模型输出不完整（${reason.slice(0, 100)}），自动把 ${chunk.blocks.length} 个块拆为 ${firstBlocks.length}+${secondBlocks.length} 后重试...`
        );
        await processChunk(makeSubChunk(firstBlocks), `${label}a`, depth + 1);
        await processChunk(makeSubChunk(secondBlocks), `${label}b`, depth + 1);
        return true;
      };
      let raw: string;
      try {
        raw = await classifier([
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt }
        ]);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof ModelOutputFormatError && await splitAndRetry(message)) return;
        throw error;
      }
      let output: Record<string, unknown>;
      try {
        output = parseModelJson(raw);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const isFormatError = error instanceof SyntaxError || /可解析的 JSON/.test(message);
        if (isFormatError && await splitAndRetry(message)) return;
        throw error;
      }
      mergeChunk(output, chunk, options.materialId, options.effectiveTextDigest, state);
    };
    try {
      for (let index = 0; index < chunks.length; index += 1) {
        const chunk = chunks[index];
        await processChunk(chunk, `${index + 1}/${chunks.length}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/模型通道不可用|未配置.*(密钥|模型)|隐私模式已禁止云端模型/.test(message)) {
        return { status: 'blocked', errors: [], warnings: [], counts, attempts: attempt - 1, message: `${message}；未把部分结果标为完成` };
      }
      if (error instanceof SyntaxError || error instanceof ModelOutputFormatError || /可解析的 JSON|模型未返回抽取内容/.test(message)) {
        formatFailure = message;
      } else {
        modelFailure = message;
      }
    }
    if (modelFailure) {
      return {
        status: 'failed', errors: [modelFailure], warnings: [], counts, attempts: attempt,
        message: '模型调用失败；已写内容未标为完成'
      };
    }
    lastState = state;
    counts.excerpts = state.excerpts.length;
    counts.persons = state.persons.length;
    counts.facts = state.facts.length;
    counts.relations = state.relations.length;
    if (formatFailure) {
      lastValidation = { status: 'failed', errors: [formatFailure], warnings: [], counts: { ...counts } };
      feedback = formatFailure;
      if (attempt < attempts) continue;
    } else {
      // 写出候选 JSON 后才运行门禁；校验失败时的错误反馈驱动下一轮。
      const coverageEntries = blocks.map((block) => state.coverage.get(block.block_id)).filter(Boolean) as FactChronologyOutputCoverage[];
      writeJsonl(path.join(revisionAbsPath, 'excerpts.jsonl'), state.excerpts);
      writeJson(path.join(revisionAbsPath, 'persons.json'), state.persons);
      writeJsonl(path.join(revisionAbsPath, 'facts.jsonl'), state.facts);
      writeJsonl(path.join(revisionAbsPath, 'relations.jsonl'), state.relations);
      writeJson(path.join(revisionAbsPath, 'coverage.json'), {
        entries: coverageEntries,
        counts: { total: coverageEntries.length, resolved: coverageEntries.length }
      });
      const validation = await validateRevisionWithSkill(revisionAbsPath);
      lastValidation = validation;
      if (!validation.errors.length) {
        return {
          status: 'succeeded',
          errors: [],
          warnings: validation.warnings,
          counts,
          validation,
          attempts: attempt
        };
      }
      feedback = validation.errors.slice(0, 20).map((item) => `- ${item}`).join('\n');
    }
  }

  // 最后一轮仍失败：保留已写候选供排查，但返回 failed；不 render、不标完成。
  return {
    status: 'failed',
    errors: lastValidation?.errors?.length ? lastValidation.errors : ['事实校验未通过'],
    warnings: lastValidation?.warnings || [],
    counts,
    validation: lastValidation,
    attempts,
    message: '事实校验仍有错误；候选未标为完成，请检查模型输出或人工修订'
  };
}
