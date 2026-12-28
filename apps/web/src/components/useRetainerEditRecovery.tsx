import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { api, ApiError } from '../api';

type Registered = { document: CaseDocument; pages: DocumentPage[] };
type Pending = { receipt: string; complete: (result: Registered) => void };

export function useRetainerEditRecovery(
  doc: CaseDocument | null | undefined,
  onBackgroundSave?: (refresh: (current: CaseDocument) => CaseDocument) => void
) {
  const scope = useMemo(() => Symbol(), [doc?.caseId, doc?.id, doc?.relPath, doc?.sha256, doc?.updatedAt]);
  const active = useRef<symbol | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useLayoutEffect(() => {
    active.current = scope;
    setPending(null);
    setBusy(false);
    setNotice('');
    return () => { active.current = null; };
  }, [scope]);

  function offer(error: unknown, complete: Pending['complete']) {
    if (!(error instanceof ApiError) || error.status !== 500 || error.code !== 'RETAINER_EDIT_INDEX_FAILED') return false;
    const receipt = error.details.retainerEditReceipt;
    if (active.current === scope && typeof receipt === 'string' && receipt) setPending({ receipt, complete });
    return true;
  }

  async function retry() {
    if (!pending || !doc || busy || active.current !== scope) return;
    if (!window.confirm(`已核对本案「${doc.fileName}」的磁盘编辑稿，确认重新登记？只更新这份文件的索引和页，当前草稿中的后续编辑不会一同保存。`)) return;
    setBusy(true);
    setNotice('');
    try {
      const result = await api.retryRetainerEditIndex(doc, pending.receipt);
      const saved = result.document;
      if (saved.caseId !== doc.caseId || saved.id !== doc.id || saved.relPath !== doc.relPath) throw new Error();
      if (active.current !== scope) {
        onBackgroundSave?.(current => current.caseId === doc.caseId && current.id === doc.id &&
          current.relPath === doc.relPath && current.sha256 === doc.sha256 && current.updatedAt === doc.updatedAt ? saved : current);
        return;
      }
      setPending(null);
      pending.complete(result);
    } catch (error) {
      if (active.current !== scope) return;
      if (error instanceof ApiError && error.status === 409) {
        setPending(null);
        setNotice(error.message);
      } else {
        setNotice('未确认登记成功。请保留草稿，核对磁盘文件和本机存储后再试。');
      }
    } finally {
      if (active.current === scope) setBusy(false);
    }
  }

  const control = (pending || notice) && (
    <div className="shrink-0 px-3 py-2 text-xs text-amber-900" role="status">
      {notice || '请先核对磁盘编辑稿。回执仅在本次编辑中有效，15 分钟后或服务重启后失效。'}
      {pending && <button type="button" className="ml-2 rounded border px-2 py-1" disabled={busy} onClick={retry}>
        {busy ? '正在登记…' : '核对后重新登记'}
      </button>}
    </div>
  );
  return { offer, control, blocked: !!pending || !!notice };
}
