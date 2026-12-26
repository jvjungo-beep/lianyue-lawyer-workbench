import { useEffect, useMemo, useRef, useState } from 'react';
import type { LendingTrialPreview, LendingTrialRequest } from '@litigation/shared';
import { ArrowLeft, Download } from 'lucide-react';
import { templateCenter } from '../../api';
import { readyToDownload, trialDefaults, trialRequest, type TrialForm } from '../../lendingTrial';
import { LendingRules } from './LendingRules';
import './lendingTrial.css';

type Review = { request: LendingTrialRequest } & ({ data: LendingTrialPreview } | { error: string });

export function LendingTrial({ close }: { close: () => void }) {
  const [rules, showRules] = useState(false);
  const [form, setForm] = useState(() => trialDefaults('round2'));
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const activeDownload = useRef<AbortController | null>(null);
  const fourth = form.scenario === 'round4';
  const request = useMemo(() => trialRequest(form), [form]);

  // 输入一变，同一次渲染即隐藏旧结果。即使输入改回原值也须等本次核对。
  const current = review?.request === request ? review : undefined;
  const preview = current && 'data' in current ? current.data : undefined;
  useEffect(() => {
    if (rules || !request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const data = await templateCenter.previewLendingTrial(request, signal);
        if (!signal.aborted) setReview({ request, data });
      } catch (e) {
        if (!signal.aborted) setReview({ request, error: e instanceof Error ? e.message : '核对失败，请重试。' });
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request, rules]);

  useEffect(() => () => activeDownload.current?.abort(), []);

  function update(next: TrialForm) {
    setForm(next);
    setError('');
  }

  async function download() {
    if (!request || !readyToDownload(preview, form.scenario) || activeDownload.current) return;
    const controller = new AbortController();
    activeDownload.current = controller;
    setPending(true);
    setError('');
    try {
      const file = await templateCenter.lendingTrial(request, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = '虚拟试填-民间借贷起诉状-' + (fourth ? '第四轮' : '第二轮') + '-本金' + preview?.balance + '元.docx';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '试填失败，请检查候选模板。');
    } finally {
      activeDownload.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  if (rules) return <LendingRules back={() => showRules(false)} />;

  return <>
    <header>
      <button disabled={pending} onClick={close}><ArrowLeft />返回文书起草</button>
      <b>民间借贷纠纷 · 要素式起诉状</b>
      <button disabled={pending} onClick={() => showRules(true)}>第五轮 · 规则试填</button>
      <small>本机试填　·　虚拟数据　·　不得提交</small>
    </header>
    <main className="lending-trial">
      <section>
        <h2>模拟借款与还款</h2>
        <div className="trial-switch" role="group" aria-label="试填场景">
          {(['round2', 'round4'] as const).map(scenario => (
            <button key={scenario} aria-pressed={form.scenario === scenario} disabled={pending}
              className={form.scenario === scenario ? 'selected' : ''}
              onClick={() => { if (form.scenario !== scenario) update(trialDefaults(scenario)); }}>
              {scenario === 'round2' ? '第二轮 · 无息' : '第四轮 · 多人有息'}
            </button>
          ))}
        </div>
        <p>不读取当前案件，不保存输入。请仅填虚拟金额，切换场景时恢复该轮默认值。</p>
        <dl><dt>首笔放款</dt><dd>120,000 元</dd></dl>
        <label>第二笔放款（元）
          <input disabled={pending} inputMode="numeric" value={form.second}
            onChange={e => update({ ...form, second: e.target.value })} />
          <small>1 至 80,000，约定借款额随两笔放款合计调整</small>
        </label>
        <label>{fourth ? '首次还本' : '已还本金'}（元）
          <input disabled={pending} inputMode="numeric" value={form.paid}
            onChange={e => update({ ...form, paid: e.target.value })} />
          <small>{fourth ? '1 至 100,000，另有逾期还本 10,000 元' : '1 至 120,000，借期内及逾期均无息'}</small>
        </label>
        <label>主张本金（元，可选）
          <input disabled={pending} inputMode="numeric" value={form.claimed} placeholder="留空时随核算本金联动"
            onChange={e => update({ ...form, claimed: e.target.value })} />
          <small>0 至 200,000，手填后不随放款、还款自动调整</small>
        </label>
        {fourth ? <p>律师费 5,000 元。诉讼费、保全费待定，保证责任仅限本金，不重复计入总额。</p> :
          <label>核对演示
            <select disabled={pending} value={form.variant ?? ''}
              onChange={e => update({ ...form, variant: (e.target.value || undefined) as TrialForm['variant'] })}>
              <option value="">默认样例</option>
              <option value="missingClause">缺项 · 合同条号</option>
              <option value="missingCount">缺项 · 证据份数</option>
              <option value="unknownAgency">缺项 · 代理情况未知</option>
              <option value="noAgent">对照 · 明确无代理人</option>
              <option value="conflict">冲突 · 多来源金额不一致</option>
              <option value="doubleTotal">金额 · 保证责任重复计入</option>
            </select>
          </label>}
        <button disabled={pending} onClick={() => update(trialDefaults(form.scenario))}>恢复样例金额</button>
      </section>
      <section>
        <div className="trial-heading">
          <h2>核对结果</h2>
          <button className="selected" disabled={pending || !readyToDownload(preview, form.scenario)} onClick={download}>
            <Download />{pending ? '正在生成…' : '下载虚拟样张 Word'}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {!request ? <p role="alert">请按左侧范围填写整数元，主张本金可留空。</p>
          : current && 'error' in current ? <>
            <p role="alert">{current.error}</p>
            <button onClick={() => update({ ...form })}>重新核对</button>
          </> : preview ? <TrialPreview data={preview} scenario={form.scenario} /> : <p role="status">正在核对…</p>}
      </section>
    </main>
  </>;
}

const yuan = (n: number | null) => n === null ? '待核对' : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' 元';
const issueLabels = { missing: '缺项', invalid: '无效值', conflict: '来源冲突', difference: '金额差异' };

function TrialPreview({ data, scenario }: { data: LendingTrialPreview; scenario: TrialForm['scenario'] }) {
  return <>
    <div className="trial-amounts" aria-live="polite">
      <dl><dt>核算本金</dt><dd>{yuan(data.balance)}</dd></dl>
      <dl><dt>主张本金</dt><dd>{yuan(data.claimed)}</dd></dl>
      <dl><dt>标的总额</dt><dd>{yuan(data.totalFen === null ? null : data.totalFen / 100)}</dd></dl>
    </div>
    {data.issues.length > 0 ? <div role="alert">
      <b>发现 {data.issues.length} 项问题，已暂停生成。请调整金额或切换核对演示。</b>
      {data.issues.map((issue, i) => <div key={i} className="trial-issue">
        <strong>{issueLabels[issue.code]}</strong>　{issue.message}
        <small>涉及字段　{issue.slots.join('、')}</small>
      </div>)}
    </div> : readyToDownload(data, scenario) ? <>
      <h2>诉讼请求总述</h2>
      <ol>{data.claims.map((line, i) => <li key={i}>{line}</li>)}</ol>
      <b>{data.summary}</b>
    </> : <p role="alert">核对结果不完整，请恢复样例后重试。</p>}
    {data.schedules.map(table => <details key={table.title}>
      <summary>{table.title}　{yuan(table.totalFen / 100)}（每年 {table.dayBasis} 天）</summary>
      <table>
        <thead><tr><th>起始日</th><th>截止日</th><th>天数</th><th>本金基数</th><th>年利率</th><th>利息</th></tr></thead>
        <tbody>{table.segments.map((row, i) => <tr key={i}>
          <td>{row.start}</td><td>{row.end}</td><td>{row.days}</td>
          <td>{yuan(row.baseFen / 100)}</td><td>{(row.rateBps / 100).toFixed(2)}%</td><td>{yuan(row.amountFen / 100)}</td>
        </tr>)}</tbody>
      </table>
    </details>)}
  </>;
}
