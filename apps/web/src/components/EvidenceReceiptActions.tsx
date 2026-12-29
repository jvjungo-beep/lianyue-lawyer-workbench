import React, { useEffect, useRef, useState } from 'react';
import type { CaseDocument } from '@litigation/shared';
import { api } from '../api';
import { commandDraftOwnerKey } from '../commandDraft';
import { retryEvidenceList, verifyEvidenceReceipt, type EvidenceReceipt, type EvidenceRequestBody } from '../commandReceipt';
import { useWorkAuthor } from '../workAuthor';

export interface EvidenceReceiptCard {
  ownerKey: string;
  caseId: string;
  operationId: string;
  requestBody?: EvidenceRequestBody;
  receipt?: EvidenceReceipt;
  refreshState?: 'failed' | 'ready';
}

interface Props {
  card: EvidenceReceiptCard;
  activeCaseId: string;
  onReceipt: (receipt: EvidenceReceipt) => void | Promise<void>;
  onDocuments: (documents: CaseDocument[]) => void;
  onOpen: (documentId: string) => void | Promise<void>;
}

/** 只消费冻结的原卡，不读取当前选材、重跑分流或在挂载时自动提交。 */
export function EvidenceReceiptActions(props: Props) {
  const owner = useWorkAuthor()?.id || 'unattributed';
  const { card, activeCaseId } = props;
  if (card.caseId !== activeCaseId || card.ownerKey !== owner) return null;
  return <Actions key={JSON.stringify([owner, card.caseId, card.operationId, card.requestBody])} {...props} owner={owner} />;
}

function Actions({ card, onReceipt, onDocuments, onOpen, owner }: Props & { owner: string }) {
  const { caseId, operationId } = card;
  const [result, setResult] = useState<EvidenceReceipt>();
  const [checked, setChecked] = useState<ReturnType<typeof verifyEvidenceReceipt>>();
  const [notice, setNotice] = useState(card.refreshState === 'failed' ? '文件列表刷新失败' : '');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const active = () => mounted.current && commandDraftOwnerKey() === owner;
  const receipt = result || card.receipt;
  const lookup = { kind: 'evidence-list' as const, caseId, operationId, requestBody: card.requestBody };
  const valid = !!receipt && receipt.caseId === caseId && !!receipt.documentId && !!receipt.relPath;
  const unavailable = checked?.artifactState && checked.artifactState !== 'available';

  async function run(action: 'verify' | 'retry' | 'refresh' | 'open') {
    if (!active() || pending.current || !operationId) return;
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      if (action === 'refresh') {
        const { documents } = await api.listDocuments(caseId);
        if (active()) { onDocuments(documents); setNotice('文件列表已刷新'); }
      } else if (action === 'open') {
        if (valid && !unavailable) await onOpen(receipt.documentId);
      } else {
        if (receipt || (action === 'retry' && !checked?.canRetry)) return;
        setChecked(undefined);
        const response = action === 'verify' ? await api.getEvidenceListOperation(caseId, operationId)
          : await retryEvidenceList(lookup, checked!, api.generateEvidenceList);
        if (!active()) return;
        const verified = verifyEvidenceReceipt(lookup, response);
        setChecked(verified);
        if (verified.state === 'committed' && response.receipt?.caseId === caseId) {
          setResult(response.receipt);
          try { await onReceipt(response.receipt); }
          catch { if (active()) setNotice('回执保存失败，请保留本卡'); }
        } else if (!verified.canRetry) setNotice('请核对原位置，暂不重复生成');
      }
    } catch {
      if (active()) setNotice(action === 'refresh' ? '文件列表刷新失败'
        : action === 'open' ? '暂时无法打开，请重新定位' : '结果待核实，未自动重发');
    } finally {
      pending.current = false;
      if (active()) setBusy(false);
    }
  }

  if (!operationId?.trim() || (receipt && !valid)) return <p role="status">无法核实原操作，请人工查看原文件</p>;
  return <section aria-label="证据清单回执" className="space-y-2 text-xs">
    <p role="status" className="break-all">
      {valid ? '证据清单已生成 · ' + receipt.relPath.split('/').pop() : checked?.canRetry ? '已核实原请求未执行' : '结果待核实'}
      {unavailable && ' · 原文件缺失、已变化或无法核实'}
      {notice && ' · ' + notice}
    </p>
    <div className="flex flex-wrap gap-2">
      {valid ? <>
        <button type="button" className="btn-secondary" disabled={busy || !!unavailable} onClick={() => void run('open')}>查看原文件</button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run('refresh')}>刷新文件列表</button>
      </> : <>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run('verify')}>核实结果</button>
        {checked?.canRetry && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run('retry')}>按原请求重试</button>}
      </>}
    </div>
  </section>;
}
