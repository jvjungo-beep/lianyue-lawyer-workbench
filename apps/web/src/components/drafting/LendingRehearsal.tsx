import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  LendingRuleInput,
  RehearsalCandidate,
  RehearsalElement,
  RehearsalInput,
  RehearsalList,
  RehearsalRecord,
  RehearsalReview,
  RehearsalScenario,
} from '@litigation/shared';
import { ArrowLeft, Download, History, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { templateCenter } from '../../api';
import { formatLendingRuleFen } from '../../lendingRules';
import { RehearsalSnapshot } from './RehearsalSnapshot';
import {
  buildRehearsalInput,
  canReplayRehearsal,
  rehearsalInputKey,
  rehearsalIssueCount,
  type RehearsalDecision,
  type RehearsalOperationIntent,
  type RehearsalOperationSession,
  RehearsalRequestEpoch,
  rehearsalScenarioLabel,
  rehearsalScenarioOptions,
  rehearsalStatusLabel,
  rehearsalWordName,
  reuseRehearsalOperation,
} from '../../lendingRehearsal';
import './lendingRehearsal.css';

type PreviewState =
  | { key: string; review: RehearsalReview }
  | { key: string; error: string };

interface Props {
  rules: LendingRuleInput | null;
  back: () => void;
  backToOldTrials: () => void;
}

const originLabels: Record<RehearsalCandidate['origin'], string> = {
  fact: '模块 6 虚拟事实',
  roster: '模块 5 虚拟名册',
  manual: '律师手填候选',
  choice: '律师逐案选择',
};

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function createdLabel(created: string): string {
  const date = new Date(created);
  return Number.isNaN(date.valueOf()) ? created : date.toLocaleString('zh-CN', { hour12: false });
}

function isRosterElement(element: RehearsalElement): boolean {
  return element.candidates.some(candidate => candidate.origin === 'roster') ||
    /名册|授权|代理|委托/.test(`${element.rowId}${element.label}`);
}

export function LendingRehearsal({ rules, back, backToOldTrials }: Props) {
  const [scenario, setScenario] = useState<RehearsalScenario>('matched');
  const [decision, setDecision] = useState<RehearsalDecision>();
  const [previewState, setPreviewState] = useState<PreviewState>();
  const [previewRetry, setPreviewRetry] = useState(0);
  const [history, setHistory] = useState<RehearsalList>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [detail, setDetail] = useState<RehearsalRecord>();
  const [detailLoading, setDetailLoading] = useState('');
  const [detailError, setDetailError] = useState('');
  const [writing, setWriting] = useState<'save' | 'replay'>();
  const [writeError, setWriteError] = useState('');
  const [writeNotice, setWriteNotice] = useState('');
  const [downloading, setDownloading] = useState('');
  const [downloadError, setDownloadError] = useState('');

  const mounted = useRef(true);
  const previewAbort = useRef<AbortController | undefined>(undefined);
  const listAbort = useRef<AbortController | undefined>(undefined);
  const readAbort = useRef<AbortController | undefined>(undefined);
  const wordAbort = useRef<AbortController | undefined>(undefined);
  const previewEpoch = useRef(new RehearsalRequestEpoch());
  const listEpoch = useRef(new RehearsalRequestEpoch());
  const readEpoch = useRef(new RehearsalRequestEpoch());
  const wordEpoch = useRef(new RehearsalRequestEpoch());
  const writeEpoch = useRef(new RehearsalRequestEpoch());
  const writeBusy = useRef(false);
  const wordBusy = useRef(false);
  const operation = useRef<RehearsalOperationSession | undefined>(undefined);

  const input = useMemo<RehearsalInput | null>(() =>
    rules ? buildRehearsalInput(rules, scenario, decision) : null,
  [rules, scenario, decision]);
  const inputKey = input ? rehearsalInputKey(input) : '';
  const currentPreview = previewState?.key === inputKey ? previewState : undefined;
  const review = currentPreview && 'review' in currentPreview ? currentPreview.review : undefined;
  const blocked = review ? rehearsalIssueCount(review) > 0 : false;

  async function refreshHistory() {
    listAbort.current?.abort();
    const controller = new AbortController();
    listAbort.current = controller;
    const epoch = listEpoch.current.begin();
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const data = await templateCenter.listLendingRehearsals(controller.signal);
      if (!controller.signal.aborted && mounted.current && listEpoch.current.isCurrent(epoch)) setHistory(data);
    } catch (error) {
      if (!controller.signal.aborted && mounted.current && listEpoch.current.isCurrent(epoch)) {
        setHistoryError(errorMessage(error, '读取本机虚拟版本失败，请重试。'));
      }
    } finally {
      if (!controller.signal.aborted && mounted.current && listEpoch.current.isCurrent(epoch)) setHistoryLoading(false);
    }
  }

  async function readRecord(id: string) {
    if (writeBusy.current) return;
    readAbort.current?.abort();
    const controller = new AbortController();
    readAbort.current = controller;
    const epoch = readEpoch.current.begin();
    setDetail(undefined);
    setDetailLoading(id);
    setDetailError('');
    try {
      const record = await templateCenter.readLendingRehearsal(id, controller.signal);
      if (!controller.signal.aborted && mounted.current && readEpoch.current.isCurrent(epoch)) setDetail(record);
    } catch (error) {
      if (!controller.signal.aborted && mounted.current && readEpoch.current.isCurrent(epoch)) {
        setDetailError(errorMessage(error, '读取该版本详情失败，请刷新历史。'));
      }
    } finally {
      if (!controller.signal.aborted && mounted.current && readEpoch.current.isCurrent(epoch)) setDetailLoading('');
    }
  }

  useEffect(() => {
    mounted.current = true;
    void refreshHistory();
    return () => {
      mounted.current = false;
      previewAbort.current?.abort();
      listAbort.current?.abort();
      readAbort.current?.abort();
      wordAbort.current?.abort();
      previewEpoch.current.invalidate();
      listEpoch.current.invalidate();
      readEpoch.current.invalidate();
      wordEpoch.current.invalidate();
      writeEpoch.current.invalidate();
    };
  }, []);

  useEffect(() => {
    previewAbort.current?.abort();
    const controller = new AbortController();
    previewAbort.current = controller;
    const epoch = previewEpoch.current.begin();
    setPreviewState(undefined);
    setWriteError('');
    setWriteNotice('');
    if (!input) return () => controller.abort();
    const timer = window.setTimeout(async () => {
      try {
        const next = await templateCenter.previewLendingRehearsal(input, controller.signal);
        if (!controller.signal.aborted && mounted.current && previewEpoch.current.isCurrent(epoch)) {
          setPreviewState({ key: inputKey, review: next });
        }
      } catch (error) {
        if (!controller.signal.aborted && mounted.current && previewEpoch.current.isCurrent(epoch)) {
          setPreviewState({ key: inputKey, error: errorMessage(error, '虚拟来源核对失败，请重试。') });
        }
      }
    }, 140);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [inputKey, previewRetry]);

  function changeScenario(next: RehearsalScenario) {
    if (writeBusy.current) return;
    setScenario(next);
    setDecision(current => next === 'changed' && current
      ? { candidateId: current.candidateId, revision: 'r1' }
      : undefined);
  }

  function chooseCandidate(candidateId: RehearsalDecision['candidateId']) {
    if (writeBusy.current) return;
    setDecision(current => ({
      candidateId,
      revision: scenario === 'changed' ? current?.revision || 'r2' : 'r1',
    }));
  }

  async function writeRecord(intent: RehearsalOperationIntent) {
    if (writeBusy.current) return;
    // 写入结果优先于此前发起的历史详情读取，迟到的旧详情不得覆盖新记录。
    readAbort.current?.abort();
    readEpoch.current.invalidate();
    setDetailLoading('');
    const session = reuseRehearsalOperation(operation.current, intent);
    operation.current = session;
    writeBusy.current = true;
    const epoch = writeEpoch.current.begin();
    setWriting(intent.kind);
    setWriteError('');
    setWriteNotice('');
    try {
      const record = intent.kind === 'save'
        ? await templateCenter.saveLendingRehearsal(session.operationId, intent.input)
        : await templateCenter.replayLendingRehearsal(session.operationId, intent.id);
      if (!mounted.current || !writeEpoch.current.isCurrent(epoch)) return;
      operation.current = undefined;
      setDetail(record);
      setDetailError('');
      setWriteNotice(`${rehearsalStatusLabel(record.status)}；已写入一条新的本机虚拟记录。`);
      void refreshHistory();
    } catch (error) {
      if (mounted.current && writeEpoch.current.isCurrent(epoch)) {
        setWriteError(`${errorMessage(error, '操作失败，请安全重试。')} 再次点击会沿用本次操作号 ${session.operationId}。`);
      }
    } finally {
      if (mounted.current && writeEpoch.current.isCurrent(epoch)) setWriting(undefined);
      writeBusy.current = false;
    }
  }

  async function downloadRecord(id: string) {
    if (writeBusy.current || wordBusy.current) return;
    wordBusy.current = true;
    wordAbort.current?.abort();
    const controller = new AbortController();
    wordAbort.current = controller;
    const epoch = wordEpoch.current.begin();
    setDownloading(id);
    setDownloadError('');
    try {
      const blob = await templateCenter.lendingRehearsalWord(id, controller.signal);
      if (controller.signal.aborted || !mounted.current || !wordEpoch.current.isCurrent(epoch)) return;
      const file = new File([blob], rehearsalWordName(id), { type: blob.type, lastModified: Date.now() });
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (error) {
      if (!controller.signal.aborted && mounted.current && wordEpoch.current.isCurrent(epoch)) {
        setDownloadError(errorMessage(error, '下载本机虚拟原稿失败，请刷新记录后重试。'));
      }
    } finally {
      if (!controller.signal.aborted && mounted.current && wordEpoch.current.isCurrent(epoch)) setDownloading('');
      wordBusy.current = false;
    }
  }

  const controlsDisabled = Boolean(writing);
  return <>
    <header className="rehearsal-header">
      <button disabled={controlsDisabled} onClick={back}><ArrowLeft />返回第五轮规则试填</button>
      <b>来源核对与本机版本</b>
      <small>固定虚拟来源　·　本机非同步记录　·　禁止提交</small>
      <button className="rehearsal-old-entry" disabled={controlsDisabled} onClick={backToOldTrials}>返回第二／四轮旧试填</button>
    </header>
    <main className="lending-rehearsal">
      <aside className="rehearsal-controls" aria-label="虚拟来源场景">
        <section className="rehearsal-warning">
          <ShieldCheck />
          <div><b>仅做第 1 步虚拟演练</b><p>不接入真实案卷、名册、OCR 或云端；不能上传文件，也不授予任何事实核验状态。</p></div>
        </section>
        <section className="rehearsal-snapshot">
          <div className="rehearsal-section-title"><small>打开视图时固定</small><h2>第五轮表单快照</h2></div>
          {rules ? <dl>
            <dt>暂计日</dt><dd>{rules.cutoff}</dd>
            <dt>利率口径</dt><dd>{rules.unit === 'lpr' ? '虚拟 LPR' : `固定${({ year: '年', quarter: '季', month: '月', day: '日' } as const)[rules.unit]}利率`}</dd>
            <dt>代理</dt><dd>{rules.agency}</dd>
            <dt>证据</dt><dd>{rules.evidence}</dd>
            <dt>保证</dt><dd>{rules.secured ? '有保证对照' : '无担保对照'}</dd>
          </dl> : <p className="rehearsal-form-invalid" role="status">第五轮当前表单无效，不能新建核对；本机历史仍可刷新、查看和下载。</p>}
        </section>
        <section className="rehearsal-scenarios">
          <div className="rehearsal-section-title"><small>固定虚拟来源状态</small><h2>选择核对场景</h2></div>
          {rehearsalScenarioOptions.map(option => <button type="button" key={option.value}
            disabled={controlsDisabled || !rules} aria-pressed={scenario === option.value}
            onClick={() => changeScenario(option.value)}>
            <b>{option.label}</b><small>{option.description}</small>
          </button>)}
        </section>
      </aside>

      <section className="rehearsal-review" aria-label="来源与规则核对">
        <div className="rehearsal-review-heading">
          <div><small>当前预览不落盘</small><h1>{rehearsalScenarioLabel(scenario)}</h1></div>
          <button className={blocked ? 'rehearsal-save-blocked' : 'selected'}
            disabled={controlsDisabled || !input || !review}
            onClick={() => input && void writeRecord({ kind: 'save', input })}>
            <Save />{writing === 'save' ? '正在保存…' : blocked ? '保存核对记录（当前受阻）' : '生成并保存本机虚拟原稿'}
          </button>
        </div>
        <p className="rehearsal-persistence-note">预览、切换场景和选择候选均不会保存。只有点击上方按钮，服务端重新核对后才会新增不可变本机记录；受阻和失败记录不提供 Word。</p>
        {writeNotice && <p className="rehearsal-notice" role="status">{writeNotice}</p>}
        {writeError && <p className="rehearsal-alert" role="alert">{writeError}</p>}
        {!input ? <p className="rehearsal-alert">当前表单没有有效快照。可直接查看下方历史，返回第五轮修正后再重新打开本视图。</p>
          : currentPreview && 'error' in currentPreview ? <div className="rehearsal-alert" role="alert">
            <p>{currentPreview.error}</p><button onClick={() => setPreviewRetry(value => value + 1)}>重新核对</button>
          </div>
          : review ? <ReviewPanel review={review} input={input} interactive disabled={controlsDisabled}
            onCandidate={chooseCandidate} onRevision={revision => setDecision(current => current ? { ...current, revision } : current)}
            onClearDecision={() => setDecision(undefined)} />
          : <p className="rehearsal-loading" role="status">正在从固定虚拟来源重新核对…</p>}
      </section>

      <section className="rehearsal-history" aria-label="本机虚拟版本">
        <div className="rehearsal-history-heading">
          <div><small>每次刷新重新读取</small><h2>本机虚拟版本</h2></div>
          <button disabled={historyLoading} onClick={() => void refreshHistory()}><RefreshCw />{historyLoading ? '正在刷新…' : '刷新本机版本'}</button>
        </div>
        {historyError && <p className="rehearsal-alert" role="alert">{historyError}</p>}
        {downloadError && <p className="rehearsal-alert" role="alert">{downloadError}</p>}
        {history?.unavailable ? <p className="rehearsal-alert">另有 {history.unavailable} 条本机记录不可读，未用其他目录或旧预览替代。</p> : null}
        <div className="rehearsal-history-grid">
          <div className="rehearsal-version-list">
            {!historyLoading && history?.items.length === 0 && <p className="rehearsal-empty">尚未保存任何虚拟记录。</p>}
            {history?.items.map(item => <article key={item.id} className={detail?.id === item.id ? 'active' : ''}>
              <button className="rehearsal-version-main" disabled={controlsDisabled} onClick={() => void readRecord(item.id)}>
                <span className={`rehearsal-status ${item.status}`}>{rehearsalStatusLabel(item.status)}</span>
                <b>{rehearsalScenarioLabel(item.scenario)} · 截至 {item.cutoff}</b>
                <small>{createdLabel(item.created)} · 合计 {formatLendingRuleFen(item.totalFen)}</small>
                <code>{item.id}{item.parent ? `　← ${item.parent}` : ''}</code>
              </button>
              <div className="rehearsal-version-actions">
                <button disabled={controlsDisabled || detailLoading === item.id} onClick={() => void readRecord(item.id)}>{detailLoading === item.id ? '读取中…' : '查看详情'}</button>
                {item.status === 'generated' && <button disabled={controlsDisabled || downloading === item.id} onClick={() => void downloadRecord(item.id)}>
                  <Download />{downloading === item.id ? '下载中…' : '下载历史原稿'}
                </button>}
              </div>
            </article>)}
          </div>
          <div className="rehearsal-version-detail">
            {detailError && <p className="rehearsal-alert" role="alert">{detailError}</p>}
            {!detail && !detailError && <div className="rehearsal-detail-placeholder"><History /><p>选择一条记录查看保存时的完整输入、来源、问题、槽位和版本。历史详情只读，不会替换当前预览。</p></div>}
            {detail && <RecordDetail record={detail} writing={writing} downloading={downloading === detail.id}
              onDownload={() => void downloadRecord(detail.id)}
              onReplay={() => void writeRecord({ kind: 'replay', id: detail.id })} />}
          </div>
        </div>
      </section>
    </main>
  </>;
}

function ReviewPanel({ review, input, interactive, disabled, onCandidate, onRevision, onClearDecision }: {
  review: RehearsalReview;
  input: RehearsalInput;
  interactive?: boolean;
  disabled?: boolean;
  onCandidate?: (candidate: RehearsalDecision['candidateId']) => void;
  onRevision?: (revision: RehearsalDecision['revision']) => void;
  onClearDecision?: () => void;
}) {
  const factElements = review.elements.filter(element => !isRosterElement(element));
  const rosterElements = review.elements.filter(isRosterElement);
  const decisionScenario = input.scenario === 'conflict' || input.scenario === 'changed';
  return <div className="rehearsal-review-body">
    {decisionScenario && <section className="rehearsal-decision">
      <div><small>两个候选属于同一笔款项，不能相加</small><h3>第二笔放款选择</h3></div>
      <p><b>回单：</b>{input.scenario === 'changed' ? 'r2' : 'r1'} · 40,000 元　　<b>手填：</b>{input.scenario === 'changed' ? 'r2' : 'r1'} · 30,000 元</p>
      <p>两项都可选择；手填候选没有上游核验，选择后仍会拦截生成。</p>
      {interactive && input.scenario === 'changed' && <label>决定所引用的修订
        <select disabled={disabled || !input.decision} value={input.decision?.revision || 'r2'}
          onChange={event => onRevision?.(event.target.value as RehearsalDecision['revision'])}>
          <option value="r2">当前 r2（可重新选择）</option>
          <option value="r1">旧 r1（演示旧选择失效）</option>
        </select>
      </label>}
      {interactive && input.decision && <button disabled={disabled} onClick={onClearDecision}>清除选择，恢复未决冲突</button>}
      {!interactive && <p>保存时选择：{input.decision
        ? `${input.decision.candidateId === 'receipt' ? '回单' : '手填'} · ${input.decision.revision}`
        : '尚未选择'}</p>}
    </section>}

    <ElementSection title="账款与事实候选" kicker="逐项保留引用、页码和引文" elements={factElements}
      input={input} interactive={interactive} disabled={disabled} onCandidate={onCandidate} />
    <ElementSection title="律师名册与本案授权" kicker="名册身份不能代替本案授权" elements={rosterElements}
      input={input} interactive={interactive} disabled={disabled} onCandidate={onCandidate} />

    <section className="rehearsal-rule-check">
      <div className="rehearsal-block-heading"><div><small>来源、名册与规则逐项核对</small><h3>待核对问题及受影响栏目</h3></div>
        <b>{review.issues.length ? `${review.issues.length} 项` : '全部通过'}</b></div>
      {review.issues.length ? review.issues.map((issue, index) => <article key={`${issue.code}-${issue.rowId}-${index}`}>
        <div><code>{issue.code}</code><b>{issue.message}</b></div>
        <small>要素 {issue.rowId}　·　槽位 {issue.slots.length ? issue.slots.join('、') : '未指定'}</small>
      </article>) : <p className="rehearsal-pass">固定虚拟来源、名册、授权与规则核对均未发现阻断问题。</p>}
    </section>

    <RuleTotals review={review} />
  </div>;
}

function ElementSection({ title, kicker, elements, input, interactive, disabled, onCandidate }: {
  title: string;
  kicker: string;
  elements: RehearsalElement[];
  input: RehearsalInput;
  interactive?: boolean;
  disabled?: boolean;
  onCandidate?: (candidate: RehearsalDecision['candidateId']) => void;
}) {
  if (!elements.length) return <section className="rehearsal-elements">
    <div className="rehearsal-block-heading"><div><small>{kicker}</small><h3>{title}</h3></div><b>无可用项</b></div>
    <p className="rehearsal-empty">该场景没有返回此类候选；结合上方问题与槽位核对。</p>
  </section>;
  return <section className="rehearsal-elements">
    <div className="rehearsal-block-heading"><div><small>{kicker}</small><h3>{title}</h3></div><b>{elements.length} 个要素</b></div>
    {elements.map(element => <article key={element.rowId}>
      <div className="rehearsal-element-heading"><div><small>{element.rowId}</small><h4>{element.label}</h4></div>
        <span>槽位 {element.slots.length ? element.slots.join('、') : '未指定'}</span></div>
      <div className="rehearsal-candidates">{element.candidates.map(candidate => {
        const candidateId = candidate.id === 'receipt' || candidate.id === 'manual' ? candidate.id : undefined;
        const selected = element.selected === candidate.id;
        const requested = candidateId !== undefined && input.decision?.candidateId === candidateId;
        const staleDecision = requested && !selected;
        const selectable = Boolean(interactive && candidateId && element.rowId === 'payment-2' &&
          (input.scenario === 'conflict' || input.scenario === 'changed'));
        return <label key={`${candidate.id}-${candidate.revision}`} className={
          selected ? candidate.verified ? 'selected' : 'pending-selection' : staleDecision ? 'stale-decision' : ''
        }>
          {selectable && <input type="radio" name={`decision-${element.rowId}`} checked={input.decision?.candidateId === candidateId}
            disabled={disabled} onChange={() => candidateId && onCandidate?.(candidateId)} />}
          <span className="rehearsal-candidate-main">
            <span><b>{candidate.value}</b><em>{candidate.revision}</em><em>{originLabels[candidate.origin]}</em>
              <em className={candidate.verified ? 'verified' : 'unverified'}>{candidate.verified ? '已核验' : '未核验'}</em></span>
            {selected && <strong className={candidate.verified ? 'rehearsal-adopted' : 'rehearsal-pending'}>
              {candidate.verified ? '已采用' : '已选，待核验'}
            </strong>}
            {staleDecision && <strong className="rehearsal-stale">旧决定未采用</strong>}
            <small>来源：{candidate.source || '未附来源'}　·　{candidate.page === undefined ? '未标页码' : `第 ${candidate.page} 页`}</small>
            <q>{candidate.quote || '未附引文'}</q>
          </span>
        </label>;
      })}</div>
    </article>)}
  </section>;
}

function RuleTotals({ review }: { review: RehearsalReview }) {
  const preview = review.preview;
  const calculation = preview.calculation;
  return <section className="rehearsal-totals">
    <div className="rehearsal-block-heading"><div><small>来源决定与第五轮规则共同核算</small><h3>核对及合计</h3></div>
      <b>{formatLendingRuleFen(preview.totalFen)}</b></div>
    <div className="rehearsal-metrics">
      <dl><dt>剩余本金</dt><dd>{formatLendingRuleFen(calculation?.principalFen ?? null)}</dd></dl>
      <dl><dt>暂计利息</dt><dd>{formatLendingRuleFen(calculation?.interestFen ?? null)}</dd></dl>
      <dl><dt>标的总额</dt><dd>{formatLendingRuleFen(preview.totalFen)}</dd></dl>
    </div>
    {preview.items.length > 0 && <table><thead><tr><th>处理</th><th>项目</th><th>金额</th><th>理由</th></tr></thead>
      <tbody>{preview.items.map((item, index) => <tr key={`${item.label}-${index}`}>
        <td>{item.included ? '计入' : '排除'}</td><td>{item.label}</td><td>{formatLendingRuleFen(item.amountFen)}</td><td>{item.reason}</td>
      </tr>)}</tbody></table>}
    {preview.claims.length > 0 ? <details><summary>查看核对后的虚拟诉请</summary>
      <ol>{preview.claims.map((claim, index) => <li key={index}>{claim}</li>)}</ol><p>{preview.summary}</p>
    </details> : <p className="rehearsal-empty">受阻时不形成诉请正文或合计总述。</p>}
  </section>;
}

function RecordDetail({ record, writing, downloading, onDownload, onReplay }: {
  record: RehearsalRecord;
  writing?: 'save' | 'replay';
  downloading: boolean;
  onDownload: () => void;
  onReplay: () => void;
}) {
  const replayable = canReplayRehearsal(record);
  return <article className="rehearsal-record-detail">
    <div className="rehearsal-record-title">
      <div><span className={`rehearsal-status ${record.status}`}>{rehearsalStatusLabel(record.status)}</span>
        <h3>{rehearsalScenarioLabel(record.input.scenario)} · {createdLabel(record.created)}</h3></div>
      <code>{record.id}</code>
    </div>
    <dl className="rehearsal-record-meta">
      <dt>父版本</dt><dd>{record.parent || '首次保存'}</dd>
      <dt>暂计日</dt><dd>{record.input.rules.cutoff}</dd>
      <dt>候选选择</dt><dd>{record.input.decision ? `${record.input.decision.candidateId === 'receipt' ? '回单' : '手填'} · ${record.input.decision.revision}` : '尚未选择'}</dd>
      <dt>结果指纹</dt><dd>{record.result ? `${record.result.visibleSha256.slice(0, 16)}…` : '无可用原稿'}</dd>
    </dl>
    <details className="rehearsal-versions"><summary>查看固定版本包</summary><dl>
      {Object.entries(record.versions).map(([name, version]) => <div key={name}><dt>{name}</dt><dd>{version}</dd></div>)}
    </dl></details>
    <div className="rehearsal-record-actions">
      {replayable && <button disabled={Boolean(writing) || downloading} onClick={onDownload}><Download />{downloading ? '下载中…' : '下载该历史原稿'}</button>}
      <button className="selected" disabled={!replayable || Boolean(writing)} onClick={onReplay}>
        <RefreshCw />{writing === 'replay' ? '正在按原版重放…' : '按原版本重放并新建记录'}
      </button>
    </div>
    <p className="rehearsal-replay-note">重放只提交历史 ID，服务端读取原输入和固定版本后重新核对；不会把下方旧预览当成新结果。</p>
    {!replayable && <p className="rehearsal-alert">该记录没有完整虚拟原稿，只能查看，不能下载或重放。</p>}
    <RehearsalSnapshot record={record} />
    <details className="rehearsal-saved-review"><summary>查看保存时的只读核对详情</summary>
      <ReviewPanel review={record.review} input={record.input} />
    </details>
  </article>;
}
