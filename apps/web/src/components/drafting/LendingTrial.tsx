import { useState } from 'react';
import { ArrowLeft, Download } from 'lucide-react';
import { templateCenter } from '../../api';
import { trialAmounts } from '../../lendingTrial';
import './lendingTrial.css';

const yuan = (n: number) => n.toLocaleString('zh-CN') + ' 元';

export function LendingTrial({ close }: { close: () => void }) {
  const [second, setSecond] = useState('80000');
  const [paid, setPaid] = useState('50000');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const values = trialAmounts(second, paid);
  async function download() {
    if (!values || pending) return;
    setPending(true);
    setError('');
    try {
      const file = await templateCenter.lendingTrial(values.secondPayment, values.repaid);
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = '虚拟试填-民间借贷起诉状-' + values.balance + '元.docx';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      setError(e instanceof Error ? e.message : '试填失败，请检查候选模板。');
    } finally {
      setPending(false);
    }
  }

  return <>
    <header>
      <button disabled={pending} onClick={close}><ArrowLeft />返回文书起草</button>
      <b>民间借贷纠纷 · 要素式起诉状</b>
      <small>本机试填　·　虚拟数据　·　不得提交</small>
    </header>
    <main className="lending-trial">
      <section>
        <h2>模拟借款与还款</h2>
        <p>第二轮样例，借期内及逾期均无息。仅用于验证候选模板，不读取当前案件，不保存输入。</p>
        <dl><dt>首笔放款</dt><dd>120,000 元</dd></dl>
        <label>第二笔放款（元）
          <input disabled={pending} inputMode="numeric" value={second}
            onChange={e => { setSecond(e.target.value); setError(''); }} />
          <small>1 至 80,000，约定借款额随两笔放款合计调整</small>
        </label>
        <label>已还本金（元）
          <input disabled={pending} inputMode="numeric" value={paid}
            onChange={e => { setPaid(e.target.value); setError(''); }} />
          <small>1 至 120,000，均填整数</small>
        </label>
        <button disabled={pending} onClick={() => { setSecond('80000'); setPaid('50000'); setError(''); }}>恢复样例金额</button>
      </section>
      <section>
        <h2>诉讼请求总述</h2>
        {values ? <>
          <p>截至 2026 年 3 月 10 日，放款 {yuan(values.principal)}，已还 {yuan(values.repaid)}。</p>
          <ol>
            <li>判令被告陈乙向原告林甲偿还借款本金人民币 {yuan(values.balance)}。</li>
            <li>判令被告赵丙对被告陈乙的上述 {yuan(values.balance)} 本金债务承担连带清偿责任。</li>
            <li>判令被告陈乙、赵丙承担本案诉讼费用。</li>
          </ol>
          <dl aria-live="polite"><dt>标的总额</dt><dd>{yuan(values.balance)}</dd></dl>
          <p>保证责任限于同一笔未还本金，诉讼费用未计入总额。</p>
        </> : <p role="alert">请按左侧范围输入两项正整数金额。</p>}
        {error && <p role="alert">{error}</p>}
        <button className="selected" disabled={pending || !values} onClick={download}>
          <Download />{pending ? '正在生成…' : '下载虚拟样张 Word'}
        </button>
      </section>
    </main>
  </>;
}
