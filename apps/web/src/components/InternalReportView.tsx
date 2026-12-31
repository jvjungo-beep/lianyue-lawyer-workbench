import React from 'react';
import { useModalDialog } from '../useModalDialog';
import type { ContractReviewRecord } from '@litigation/shared';
import { ContractReviewEdit, reviewActionLabel } from './ContractReviewEdit';

interface InternalReportViewProps {
  review: ContractReviewRecord;
  data: Record<string, unknown>;
  reportSha256?: string;
  onClose: () => void;
}

const AXIS_LABEL: Record<string, string> = {
  typicality: '典型性', reciprocity: '互负义务', onerousness: '有偿性', continuity: '持续性',
  formality: '形式成立', standard_terms: '格式条款', accessory: '主从关系', negotiated: '通用专用/固定填空'
};
const PRIORITY_LABEL: Record<string, string> = { red: '红色 / 阻断', orange: '橙色 / 高', yellow: '黄色 / 中', blue: '蓝色 / 低' };
const PRIORITY_BADGE: Record<string, string> = {
  red: 'border-rose-300 bg-rose-100 text-rose-900', orange: 'border-orange-300 bg-orange-50 text-orange-900',
  yellow: 'border-amber-200 bg-amber-50 text-amber-900', blue: 'border-sky-200 bg-sky-50 text-sky-800'
};
const ISSUE_LABEL: Record<string, string> = {
  legality: '合法性/合规', imbalance: '商务失衡', clarity: '明确性/可履行', structure: '结构性缺陷', evidence: '证据/通知/履行', language: '语言/格式'
};
const OPINION_LABEL: Record<string, string> = { explain: '说明', suggest: '建议', question: '疑问', remind: '提醒', warn: '警告' };
const NEXT_STEP_LABEL: Record<string, string> = {
  fix_before_signing: '先处理阻断/重大事项', negotiate: '需谈判修改', sign_with_mitigation: '缓释后可签',
  sign_as_is: '按现状可签（待核验）', insufficient_information: '信息不足'
};
const QUALITY_LABEL: Record<string, string> = { business: '营业', commercial: '商务', professional: '专业', expert: '专家', unclear: '无法判断/未说明' };
const PURPOSE_LABEL: Record<string, string> = { actual_transaction: '实际交易', decision_reference: '决策参考', unclear: '不清楚' };

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function arr(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function txt(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}
function txtList(value: unknown): string[] { return arr(value).map(txt).filter(Boolean); }

function PrimaryEvidence({ finding }: { finding: Record<string, unknown> }) {
  const primary = arr(finding.evidence).map(rec).find(item => item.role === 'primary');
  const quote = txt(primary ? primary.quote : finding.quote);
  if (!quote) return null;
  const location = primary ? txt(primary.block_id) : txtList(finding.block_ids).join('、');
  return <div className="mt-1 rounded border border-slate-200 bg-white px-2 py-1">主证据（{location}）：「{quote}」</div>;
}

function relatedEvidence(finding: Record<string, unknown>) {
  const related = arr(finding.evidence).map(rec).filter(item => item.role === 'related');
  return related.length ? related : arr(finding.related_quotes).map(rec);
}

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="rounded-lg border border-slate-200 bg-white px-4 py-3">
    <h3 className="mb-2 text-sm font-semibold text-slate-800">{title}</h3>
    <div className="space-y-1.5 text-xs leading-6 text-slate-700">{children}</div>
  </section>
);

const SubTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="mt-2 text-[11px] font-semibold text-slate-600">{children}</div>
);

/** 人类可读内部审查报告全文（只读；数据来自已脱敏的审查底稿 data）。 */
export const InternalReportView: React.FC<InternalReportViewProps> = ({ review, data, reportSha256, onClose }) => {
  const dialogRef = useModalDialog<HTMLDivElement>(true, onClose);
  const cu = rec(data.contract_understanding);
  const reviewer = rec(data.reviewer);
  const gateProfile = rec(data.gate_profile);
  const applicability = rec(data.applicability);
  const characteristics = txtList(applicability.characteristics);
  const classification = arr(cu.classification).map(rec);
  const fourFunctions = arr(cu.four_functions).map(rec);
  const chain = arr(cu.performance_chain).map(rec);
  const findings = arr(data.findings).map(rec);
  const edits = arr(data.edits).map(rec);
  const selfReview = rec(data.self_review);
  const questions = arr(data.questions).map(rec);
  const triggers = arr(data.scale_triggers).map(rec);
  const activeGates = arr(gateProfile.active_gates).map(rec);

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/40 p-4 outline-none" role="dialog" aria-modal="true" aria-label="内部审查报告全文">
      <div className="mx-auto w-full max-w-4xl rounded-xl bg-white shadow-2xl" data-testid="internal-report-view">
        <div className="sticky top-0 flex items-start justify-between gap-3 rounded-t-xl border-b border-slate-200 bg-white px-5 py-3">
          <div>
            <div className="text-base font-semibold text-slate-900">内部审查工作底稿 · 人类可读全文（待律师核验）</div>
            <div className="text-[11px] text-slate-500">{review.originalFileName} · 内部报告不写入合同正文；只有“拟写入合同修订版的条款文本”一节可进入 DOCX · 法条/标准均为待核验候选</div>
          </div>
          <button type="button" onClick={onClose} className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer">关闭</button>
        </div>

        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
            <span>来源：LLM 主审{txt(reviewer.label) ? ' · ' + txt(reviewer.label) : ''}</span>
            <span>协议：{txt(data.review_protocol_version) || '—'}</span>
            <span>审查时间：{txt(data.reviewed_at) || '—'}</span>
            <span>立场：{txt(data.role)}</span>
            <span>模式：{txt(data.review_mode)}</span>
            <span>生效尺度：{txt(data.effective_scale) || '—'}</span>
            <span className="break-all">底稿 SHA-256　{reportSha256 || '未提供'}</span>
            <span className="break-all">原件 SHA-256　{txt(data.source_file_sha256) || '未提供'}</span>
            <span className="break-all">正文 SHA-256　{txt(data.source_text_sha256) || '未提供'}</span>
          </div>
          {txt(data.disclaimer) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900">
              {txt(data.disclaimer)}
            </div>
          )}

          <Section title="一、交易定位与合同地图（内部报告，不写入合同正文）">
            <div><b>合同类型：</b>{txt(cu.contract_type) || '未说明'}；{txt(cu.type_reasoning)}</div>
            <div><b>我方立场：</b>{txt(cu.our_role) || '未说明'}；<b>审查目的：</b>{PURPOSE_LABEL[txt(cu.review_purpose)] || txt(cu.review_purpose) || '未说明'}；<b>质量层面：</b>{QUALITY_LABEL[txt(cu.quality_profile)] || txt(cu.quality_profile) || '未说明'}</div>
            <div><b>交易目的/使用场景：</b>{txt(cu.transaction_purpose) || '未说明'}</div>
            <div><b>审查深度依据：</b>{txt(cu.depth_reasoning) || '未说明'}</div>
            <div><b>交易摘要：</b>{txt(cu.summary) || '未说明'}</div>
            <div><b>标的与核心安排：</b>{txt(cu.subject_matter) || '未说明'}</div>
            {arr(cu.parties).length > 0 && (
              <div><b>当事人：</b>{arr(cu.parties).map((x, i) => {
                const p = typeof x === 'string' ? { name: x, capacity: '' } : rec(x);
                return <span key={i}>{i > 0 ? '；' : ''}{txt(p.name)}{txt(p.capacity) ? '（' + txt(p.capacity) + '）' : ''}</span>;
              })}</div>
            )}
            <SubTitle>八轴定性</SubTitle>
            {classification.map((item, i) => (
              <div key={i}><b>{AXIS_LABEL[txt(item.axis)] || txt(item.axis)}：</b>{txt(item.assessment)}</div>
            ))}
            <SubTitle>四大功能模块</SubTitle>
            {fourFunctions.map((item, i) => (
              <div key={i}>
                <b>{txt(item.module)}</b>（{txtList(item.block_ids).join('、') || '无对应块'}）：{txt(item.assessment)}
                {txtList(item.gaps).length > 0 && <div className="ml-3 text-slate-500">缺口：{txtList(item.gaps).join('；')}</div>}
              </div>
            ))}
            <SubTitle>履约链</SubTitle>
            {chain.map((step, i) => (
              <div key={i} className="ml-1">
                {i + 1}. <b>{txt(step.step)}</b>（{txtList(step.block_ids).join('、') || '无对应块'}） {txt(step.actor)} · {txt(step.timing)}：{txt(step.action)}；标准/交付：{txt(step.standard_or_deliverable)}；证据：{txt(step.evidence)}；失败处理：{txt(step.failure_handling)}
              </div>
            ))}
            {[
              ['关键时间轴', cu.key_timeline], ['关键金额链', cu.key_amount_chain],
              ['附件/文件与优先顺序', cu.files_and_precedence], ['条款引用与交叉关系', cu.cross_references],
              ['初筛红旗', cu.preliminary_red_flags]
            ].map(([title, value], i) => (
              <div key={i}><b>{title as string}：</b>{txtList(value).length ? txtList(value).join('；') : '未列示'}</div>
            ))}
          </Section>

          <Section title={'二、实质审查发现（' + findings.length + ' 项问题台账，内部报告，不写入合同正文）'}>
            {findings.length === 0 && <div className="text-slate-500">模型未提出需列示的问题；这不等于无风险，请结合未审边界与追问判断。</div>}
            {findings.map((f, i) => (
              <div key={i} className="rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={'rounded-full border px-2 py-0.5 text-[10px] font-medium ' + (PRIORITY_BADGE[txt(f.priority)] || PRIORITY_BADGE.yellow)}>
                    {PRIORITY_LABEL[txt(f.priority)] || txt(f.priority)}
                  </span>
                  <span className="font-medium text-slate-900">{txt(f.id)} · {txt(f.title)}</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  分类：{txt(f.category)}｜模块：{txt(f.module)}｜问题性质：{ISSUE_LABEL[txt(f.issue_nature)] || txt(f.issue_nature)}｜意见类型：{OPINION_LABEL[txt(f.opinion_type)] || txt(f.opinion_type)}｜行动：{reviewActionLabel(txt(f.action))}｜比对视角：{txtList(f.lenses).join('、') || '未标注'}
                </div>
                <PrimaryEvidence finding={f} />
                {relatedEvidence(f).map((item, j) => (
                  <div key={j} className="mt-1 text-[11px] text-slate-600">关联证据（{txt(item.block_id) || '未标注'}）「{txt(item.quote)}」</div>
                ))}
                <div className="mt-1"><b>问题分析：</b>{txt(f.analysis)}</div>
                <div><b>按现有约定的后果：</b>{txt(f.agreed_consequence)}</div>
                <div><b>法定/其他法律后果分析（待核验）：</b>{txt(f.statutory_analysis)}</div>
                {txtList(f.legal_basis_candidates).length > 0 && <div><b>候选法律依据：</b>{txtList(f.legal_basis_candidates).join('；')}</div>}
                <div><b>给律师的处理建议：</b>{txt(f.recommendation)}</div>
                <div className="mt-1">
                  {['primary', 'fallback', 'bottom_line'].map((key) => {
                    const opts = rec(f.options);
                    return txt(opts[key]) ? <div key={key}><b>{key === 'primary' ? 'A 争取/首选' : key === 'fallback' ? 'B 可谈/备选' : 'C 底线/替代缓释'}：</b>{txt(opts[key])}</div> : null;
                  })}
                </div>
              </div>
            ))}
          </Section>

          <Section title="三、拟写入合同修订版的条款文本（仅此部分条款文本进入 DOCX，不含分析/分级/方案）">
            {edits.length === 0 && <div className="text-slate-500">本次模型未提出可执行修订（可能仅提示、需补充事实或认为无需修改）；这是有效审查结论，不是审查失败。</div>}
            {edits.map((edit, i) => <ContractReviewEdit key={i} edit={edit} />)}
          </Section>

          <Section title="四、自我复核（三种换位）、追问、假设与未审事项（内部报告）">
            <div><b>换成对方：</b>{txt(selfReview.counterparty_perspective) || '未提供'}</div>
            <div><b>换成裁判者：</b>{txt(selfReview.adjudicator_perspective) || '未提供'}</div>
            <div><b>换成履行人员：</b>{txt(selfReview.executor_perspective) || '未提供'}</div>
            <div><b>一致性/形式复核：</b>{txt(selfReview.consistency_check) || '未提供'}</div>
            <SubTitle>需要向委托人/律师确认的问题（{questions.length}）</SubTitle>
            {questions.length === 0 && <div className="text-slate-500">模型未提出补充问题；仍请律师核对未提交的附件、授权与交易背景。</div>}
            {questions.map((q, i) => (
              <div key={i}>
                <b>{txt(q.id)} · {txt(q.issue)}</b>（关联：{txtList(q.related_finding_ids).join('、') || '未关联具体发现'}）
                <div className="ml-3">需确认：{txt(q.ask)}</div>
                <div className="ml-3 text-slate-500">影响：{txt(q.why_it_matters)}</div>
              </div>
            ))}
            <SubTitle>模型作出的假设（未经核实）</SubTitle>
            {txtList(data.assumptions).length ? txtList(data.assumptions).map((a, i) => <div key={i}>· {a}</div>) : <div className="text-slate-500">模型未声明额外假设。</div>}
            <SubTitle>未审/无法确认事项（含工具统一披露）</SubTitle>
            {txtList(data.not_reviewed).map((a, i) => <div key={i}>· {a}</div>)}
          </Section>

          <Section title="五、总体意见与下一步（内部决策线索，不是签约许可）">
            <div><b>结构化下一步：</b>{NEXT_STEP_LABEL[txt(data.recommended_next_step)] || txt(data.recommended_next_step) || '未给出'}（{txt(data.recommended_next_step)}）</div>
            <div className="whitespace-pre-wrap"><b>总体意见：</b>{txt(data.overall_conclusion) || '未给出'}</div>
          </Section>

          <Section title="六、审查尺度与门禁画像（审计）">
            <div>生效尺度：{txt(data.effective_scale) || '—'}；请求：{txt(gateProfile.requested_scale) || '—'}；模型建议：{txt(gateProfile.proposed_scale) || '—'}</div>
            {txt(applicability.basis) && <div className="whitespace-pre-wrap break-words"><b className="mr-2">模型建议依据</b>{txt(applicability.basis)}</div>}
            {characteristics.length > 0 && (
              <div>
                <b>合同特征</b>
                <ul className="ml-4 list-disc whitespace-pre-wrap break-words">
                  {characteristics.map((item, i) => <li key={i}>{item}</li>)}
                </ul>
              </div>
            )}
            {triggers.length > 0 && <div>触发依据：{triggers.map((t, i) => <span key={i}>{i > 0 ? '；' : ''}{txt(t.kind)}→{txt(t.scale)}：{txt(t.reason)}</span>)}</div>}
            <div>启用的门禁 {activeGates.length} 项；always 硬门禁 {arr(gateProfile.always_gate_ids).length} 项（任何尺度不可关闭）。</div>
            {activeGates.length > 0 && <div className="text-slate-500">{activeGates.map((g) => txt(g.id)).join('、')}</div>}
          </Section>

          <div className="pb-4 text-[11px] text-slate-400">本页面只读取已脱敏的内部审查底稿，不写入合同；模型意见、法条候选与下一步建议均待执业律师核验。</div>
        </div>
      </div>
    </div>
  );
};
