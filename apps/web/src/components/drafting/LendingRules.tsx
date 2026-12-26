import { useEffect, useMemo, useRef, useState } from 'react';
import type { LendingRuleInput, LendingRulePreview } from '@litigation/shared';
import { ArrowLeft, Download, History, RotateCcw } from 'lucide-react';
import { templateCenter } from '../../api';
import {
  DOCX_MIME,
  formatLendingRuleFen,
  hundredthsToMultiple,
  lendingRuleFileName,
  lendingRuleFormDefaults,
  lendingRuleFormIssue,
  lendingRuleRequest,
  millionthsToPercent,
  multipleToHundredths,
  percentToMillionths,
  readyToDownloadLendingRules,
  type LendingRuleForm,
} from '../../lendingRules';
import { LendingRuleHistory } from './LendingRuleHistory';
import { LendingRehearsal } from './LendingRehearsal';
import './lendingRules.css';

type Review = { request: LendingRuleInput } & ({ data: LendingRulePreview } | { error: string });
type LatestDownload = { file: File; input: LendingRuleInput };

const fixedUnits: { value: Exclude<LendingRuleInput['unit'], 'lpr'>; label: string }[] = [
  { value: 'year', label: '固定年利率' },
  { value: 'quarter', label: '固定季利率' },
  { value: 'month', label: '固定月利率' },
  { value: 'day', label: '固定日利率' },
];

export function LendingRules({ back }: { back: () => void }) {
  const [form, setForm] = useState<LendingRuleForm>(lendingRuleFormDefaults);
  const [review, setReview] = useState<Review>();
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const [latest, setLatest] = useState<LatestDownload>();
  const [rehearsalOpen, setRehearsalOpen] = useState(false);
  const [rehearsalRules, setRehearsalRules] = useState<LendingRuleInput | null>(null);
  const activeDownload = useRef<AbortController | null>(null);
  const lastDownloadStamp = useRef(0);
  const request = useMemo(() => lendingRuleRequest(form), [form]);
  const formIssue = useMemo(() => lendingRuleFormIssue(form), [form]);

  // 预览必须与当前请求对象严格对应；输入即使改回原值，也须重新取得核对结果。
  const current = review?.request === request ? review : undefined;
  const preview = current && 'data' in current ? current.data : undefined;

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const data = await templateCenter.previewLendingRules(request, signal);
        if (!signal.aborted) setReview({ request, data });
      } catch (error) {
        if (!signal.aborted) {
          setReview({ request, error: error instanceof Error ? error.message : '规则核对失败，请重试。' });
        }
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request, retry]);

  useEffect(() => () => activeDownload.current?.abort(), []);

  function update<K extends keyof LendingRuleForm>(key: K, value: LendingRuleForm[K]) {
    setForm(old => {
      const next = { ...old, [key]: value } as LendingRuleForm;
      if (key === 'cutoff' && String(value) < '2026-04-01') {
        next.penalty = false;
        next.loss = false;
      }
      return next;
    });
    setDownloadError('');
  }

  function restoreDefaults() {
    setForm(lendingRuleFormDefaults());
    setDownloadError('');
  }

  function openRehearsal() {
    setRehearsalRules(request ? { ...request } : null);
    setRehearsalOpen(true);
  }

  async function download() {
    if (!request || !readyToDownloadLendingRules(preview) || activeDownload.current) return;
    const controller = new AbortController();
    activeDownload.current = controller;
    setPending(true);
    setDownloadError('');
    try {
      const blob = await templateCenter.lendingRules(request, controller.signal);
      if (controller.signal.aborted) return;
      const timestamp = Math.max(Date.now(), lastDownloadStamp.current + 1);
      lastDownloadStamp.current = timestamp;
      const file = new File([blob], lendingRuleFileName(timestamp), {
        type: blob.type || DOCX_MIME,
        lastModified: timestamp,
      });
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setLatest({ file, input: { ...request } });
    } catch (error) {
      if (!controller.signal.aborted) {
        setDownloadError(error instanceof Error ? error.message : '生成失败，请先完成规则核对。');
      }
    } finally {
      activeDownload.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const beforeOverdue = !/^2026-\d{2}-\d{2}$/.test(form.cutoff) || form.cutoff < '2026-04-01';
  const visibleRepayments = form.cutoff >= '2026-04-10' ? '2 月 28 日、4 月 10 日各还本 10,000 元' :
    form.cutoff >= '2026-02-28' ? '仅引用 2 月 28 日还本 10,000 元' : '暂计日有效后再判断可引用还款';

  return <>
    <div className="lending-rules-view" hidden={rehearsalOpen}>
    <header>
      <button disabled={pending} onClick={back}><ArrowLeft />返回第二／四轮试填</button>
      <b>第五轮 · 民间借贷规则试填</b>
      <small>本机内存　·　固定虚拟合同　·　禁止提交</small>
    </header>
    <main className="lending-rules">
      <aside className="rule-form" aria-label="规则输入">
        <article className="rule-contract">
          <div><span>固定虚拟合同</span><strong>两笔放款 · 两名共同借款人</strong></div>
          <dl>
            <dt>放款</dt><dd>2026-01-01　80,000 元<br />2026-02-01　40,000 元</dd>
            <dt>到期</dt><dd>2026-03-31；自 04-01 起逾期</dd>
            <dt>还本</dt><dd>{visibleRepayments}</dd>
            <dt>保证</dt><dd>{form.secured ? '方戊仅对剩余本金承担连带保证' : '无担保对照'}</dd>
          </dl>
        </article>

        <details open>
          <summary>核算时点与抵扣</summary>
          <div className="rule-fields">
            <label className="wide">暂计日
              <input type="date" min="2026-02-28" max="2026-06-30" disabled={pending}
                value={form.cutoff} onChange={event => update('cutoff', event.target.value)} />
              <small>未到暂计日的还款不会进入事实或计算。</small>
            </label>
            <label className="rule-check"><input type="checkbox" disabled={pending} checked={form.includeStart}
              onChange={event => update('includeStart', event.target.checked)} /><span>含各笔起息首日</span></label>
            <label className="rule-check"><input type="checkbox" disabled={pending} checked={form.includeEnd}
              onChange={event => update('includeEnd', event.target.checked)} /><span>含暂计日</span></label>
            <label>还款减本时点
              <select disabled={pending} value={form.reduction}
                onChange={event => update('reduction', event.target.value as LendingRuleForm['reduction'])}>
                <option value="same">还款当天减本</option><option value="next">还款次日减本</option>
              </select>
            </label>
            <label>还本抵扣顺序
              <select disabled={pending} value={form.allocation}
                onChange={event => update('allocation', event.target.value as LendingRuleForm['allocation'])}>
                <option value="oldest">先抵最早放款</option><option value="newest">先抵最近放款</option>
              </select>
            </label>
          </div>
        </details>

        <details open>
          <summary>利率、折算与取分</summary>
          <div className="rule-fields">
            <label className="wide">利率类型
              <select disabled={pending} value={form.unit}
                onChange={event => update('unit', event.target.value as LendingRuleForm['unit'])}>
                {fixedUnits.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                <option value="lpr">一年期 LPR × 倍数</option>
              </select>
            </label>
            {form.unit === 'lpr' ? <>
              <label>LPR 倍数（倍）
                <input inputMode="decimal" disabled={pending} value={form.lprMultiple}
                  onChange={event => update('lprMultiple', event.target.value)}
                  onBlur={() => {
                    const value = multipleToHundredths(form.lprMultiple);
                    const formatted = value === null ? null : hundredthsToMultiple(value);
                    if (formatted !== null && formatted !== form.lprMultiple) update('lprMultiple', formatted);
                  }} />
                <small>0.01 至 10.00，精确到 0.01 倍</small>
              </label>
              <label>虚拟报价
                <select disabled={pending} value={form.lpr}
                  onChange={event => update('lpr', event.target.value as LendingRuleForm['lpr'])}>
                  <option value="complete">完整：1 月 3.00%，4 月 3.10%</option>
                  <option value="missing">缺少 4 月报价（问题演示）</option>
                </select>
              </label>
              <label className="wide">4 月报价生效日
                <select disabled={pending} value={form.lprReset ?? 1}
                  onChange={event => update('lprReset', Number(event.target.value) as 1 | 15)}>
                  <option value="1">季度首月 1 日（4 月 1 日）</option>
                  <option value="15">季度首月 15 日（4 月 15 日）</option>
                </select>
              </label>
            </> : <label className="wide">固定周期利率（%）
              <input inputMode="decimal" disabled={pending} value={form.ratePercent}
                onChange={event => update('ratePercent', event.target.value)}
                onBlur={() => {
                  const value = percentToMillionths(form.ratePercent);
                    const formatted = value === null ? null : millionthsToPercent(value);
                    if (formatted !== null && formatted !== form.ratePercent) update('ratePercent', formatted);
                }} />
              <small>0.0000% 至 100.0000%，界面最多四位小数。</small>
            </label>}
            <label>年折算天数
              <select disabled={pending} value={form.basis}
                onChange={event => update('basis', Number(event.target.value) as 360 | 365)}>
                <option value="365">365 天</option><option value="360">360 天</option>
              </select>
            </label>
            <label>金额取分
              <select disabled={pending} value={form.rounding}
                onChange={event => update('rounding', event.target.value as LendingRuleForm['rounding'])}>
                <option value="segment">逐段四舍五入到分</option><option value="total">汇总后四舍五入到分</option>
              </select>
            </label>
          </div>
        </details>

        <details open>
          <summary>责任与费用范围</summary>
          <div className="rule-options">
            <label className="rule-check"><input type="checkbox" disabled={pending} checked={form.secured}
              onChange={event => update('secured', event.target.checked)} /><span><b>方戊连带保证</b><small>仅覆盖剩余本金，不重复计入</small></span></label>
            <label className="rule-check"><input type="checkbox" disabled={pending} checked={form.fee}
              onChange={event => update('fee', event.target.checked)} /><span><b>律师费 2,000 元</b><small>独立主张时计入</small></span></label>
            <label className="rule-check"><input type="checkbox" disabled={pending || beforeOverdue} checked={form.penalty}
              onChange={event => update('penalty', event.target.checked)} /><span><b>违约金 200 元</b><small>自 4 月 1 日起可独立计入</small></span></label>
            <label className="rule-check"><input type="checkbox" disabled={pending || beforeOverdue} checked={form.loss}
              onChange={event => update('loss', event.target.checked)} /><span><b>逾期付款损失 300 元</b><small>自 4 月 1 日起可独立计入</small></span></label>
            <label className="rule-check"><input type="checkbox" disabled={pending} checked={form.costs}
              onChange={event => update('costs', event.target.checked)} /><span><b>诉讼费 500 元、保全费 100 元</b><small>列请求但不计入标的总额</small></span></label>
            <label className="rule-check"><input type="checkbox" disabled={pending} checked={form.continuing}
              onChange={event => update('continuing', event.target.checked)} /><span><b>请求后续利息</b><small>写明续计条件，不计入暂计总额</small></span></label>
            <label className="wide">独立主张总额（元，可选）
              <input inputMode="decimal" disabled={pending} placeholder="留空时按分项自动汇总"
                value={form.claimedYuan} onChange={event => update('claimedYuan', event.target.value)} />
              <small>0 至 1,000,000,000 元，最多两位小数；用于核对差异，不覆盖系统值。</small>
            </label>
          </div>
        </details>

        <details>
          <summary>代理、证据与特殊选项</summary>
          <div className="rule-fields">
            <label>代理关系
              <select disabled={pending} value={form.agency}
                onChange={event => update('agency', event.target.value as LendingRuleForm['agency'])}>
                <option value="shared">两原告共用代理人</option><option value="separate">两原告分别委托</option>
                <option value="multiple">同一原告多名代理人</option><option value="none">明确无代理人</option>
                <option value="unknown">代理情况未知（问题演示）</option>
              </select>
            </label>
            <label>证据目录
              <select disabled={pending} value={form.evidence}
                onChange={event => update('evidence', event.target.value as LendingRuleForm['evidence'])}>
                <option value="existing">引用既有目录</option><option value="generate">生成虚拟附件</option>
                <option value="absent">无目录（问题演示）</option><option value="noCount">缺份数（问题演示）</option>
                <option value="unverified">事实未核验（阻断演示）</option>
              </select>
            </label>
            <label className="wide">特殊选项
              <select disabled={pending} value={form.special}
                onChange={event => update('special', event.target.value as LendingRuleForm['special'])}>
                <option value="none">逐组明确，无歧义</option><option value="ambiguous">并选或联动关系待核对</option>
              </select>
            </label>
          </div>
        </details>

        <button className="rule-reset" disabled={pending} onClick={restoreDefaults}><RotateCcw />恢复第五轮默认</button>
      </aside>

      <section className="rule-result" aria-label="规则核对结果">
        <div className="rule-result-heading">
          <div><small>确定性核算</small><h2>逐项核对结果</h2></div>
          <div className="rule-result-actions">
            <button disabled={pending} onClick={openRehearsal}><History />来源核对与本机版本</button>
            <button className="selected" disabled={pending || !readyToDownloadLendingRules(preview)} onClick={download}>
              <Download />{pending ? '正在生成…' : '下载独立虚拟 Word'}
            </button>
          </div>
        </div>
        {downloadError && <p className="rule-alert" role="alert">{downloadError}</p>}
        {!request ? <p className="rule-alert" role="alert">{formIssue || '请恢复默认后重新填写规则。'}</p>
          : current && 'error' in current ? <div className="rule-alert" role="alert">
            <p>{current.error}</p>
            <button onClick={() => { setReview(undefined); setRetry(value => value + 1); }}>重新核对</button>
          </div> : preview ? <RulePreview data={preview} /> : <p className="rule-loading" role="status">正在按当前规则重新核对…</p>}
        <div className="rule-history-slot"><LendingRuleHistory latest={latest} /></div>
      </section>
    </main>
    </div>
    {rehearsalOpen && <LendingRehearsal rules={rehearsalRules} back={() => setRehearsalOpen(false)} backToOldTrials={back} />}
  </>;
}

function RulePreview({ data }: { data: LendingRulePreview }) {
  const calculation = data.calculation;
  return <div className="rule-preview" aria-live="polite">
    {data.issues.length > 0 && <section className="rule-issues" role="alert">
      <div><b>发现 {data.issues.length} 项待核对问题</b><span>当前仅展示核算，不生成文书。</span></div>
      {data.issues.map((issue, index) => <article key={index}>
        <strong>{issue.message}</strong>
        <small>涉及槽位　{issue.slots.length ? issue.slots.join('、') : '未指定'}</small>
      </article>)}
    </section>}

    {calculation && <>
      <div className="rule-metrics">
        <dl><dt>剩余本金</dt><dd>{formatLendingRuleFen(calculation.principalFen)}</dd></dl>
        <dl><dt>暂计利息</dt><dd>{formatLendingRuleFen(calculation.interestFen)}</dd></dl>
        <dl className="total"><dt>标的总额</dt><dd>{formatLendingRuleFen(data.totalFen)}</dd></dl>
      </div>
      <p className="rule-status-line">
        <b>{calculation.matured ? '已到期' : '尚未到期'}</b>
        <span>逾期 {calculation.overdueDays} 天</span><span>{calculation.rateLabel}</span>
      </p>
    </>}

    {data.items.length > 0 && <section className="rule-block">
      <div className="rule-block-title"><div><small>总额口径</small><h3>逐项计入／排除</h3></div>
        <b>{formatLendingRuleFen(data.totalFen)}</b></div>
      <table className="rule-item-table">
        <thead><tr><th>处理</th><th>项目</th><th>金额</th><th>理由</th></tr></thead>
        <tbody>{data.items.map((item, index) => <tr key={item.label + index}>
          <td><span className={item.included ? 'rule-included' : 'rule-excluded'}>{item.included ? '计入' : '排除'}</span></td>
          <td><b>{item.label}</b></td><td>{formatLendingRuleFen(item.amountFen)}</td><td>{item.reason}</td>
        </tr>)}</tbody>
      </table>
    </section>}

    {calculation && <section className="rule-block">
      <div className="rule-block-title"><div><small>内部边界不重复扣日</small><h3>借款分段</h3></div>
        <span>{calculation.rows.length} 段</span></div>
      {calculation.rows.length ? <div className="rule-table-wrap"><table>
        <thead><tr><th>笔次</th><th>起始日</th><th>截止日</th><th>天数</th><th>本金基数</th><th>利率</th><th>金额</th></tr></thead>
        <tbody>{calculation.rows.map((row, index) => <tr key={`${row.tranche}-${row.start}-${row.end}-${index}`}>
          <td>第 {row.tranche} 笔</td><td>{row.start}</td><td>{row.end}</td><td>{row.days}</td>
          <td>{formatLendingRuleFen(row.baseFen)}</td><td>{row.rateLabel}</td><td>{formatLendingRuleFen(row.amountFen)}</td>
        </tr>)}</tbody>
      </table></div> : <p className="rule-empty">当前口径没有形成可展示的计息分段。</p>}
      {calculation.differenceFen !== 0 && <p className="rule-rounding">分段展示与应计总额尾差：{formatLendingRuleFen(calculation.differenceFen)}</p>}
      {calculation.notes.length > 0 && <ul className="rule-notes">
        {calculation.notes.map((note, index) => <li key={index}>{note}</li>)}
      </ul>}
    </section>}

    <section className="rule-block rule-claims">
      <div className="rule-block-title"><div><small>请求与核算共用同一明细</small><h3>诉讼请求总述</h3></div></div>
      {data.claims.length ? <><ol>{data.claims.map((claim, index) => <li key={index}>{claim}</li>)}</ol>
        <p className="rule-summary">{data.summary}</p></> :
        <p className="rule-empty">问题解决前不形成诉请总述，避免把待核对内容写入 Word。</p>}
    </section>

    {(data.agency.length > 0 || data.evidence.length > 0) && <details className="rule-output-details">
      <summary>代理与证据输出核对</summary>
      <div>{data.agency.length > 0 && <article><h4>代理栏</h4>{data.agency.map((line, index) => <p key={index}>{line}</p>)}</article>}
        {data.evidence.length > 0 && <article><h4>虚拟证据目录</h4>{data.evidence.map((line, index) => <p key={index}>{line}</p>)}</article>}</div>
    </details>}
  </div>;
}
