import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessageRecord } from '@litigation/shared';
import { api } from '../api';
import { phaseLabel, type FrozenCard } from '../caseCommandController';
import { createFrozenWriter, loadCards } from '../frozenDraft';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import { matchesTask, notifyTaskChange, useTaskRun } from '../useTaskRun';
import { commandDraftOwnerKey } from '../commandDraft';

export function useCopilotDraft(options: {
  caseId: string; threadId: string; originTab: 'todos' | 'logs'; visible: boolean;
  focusTaskId?: string; messages: ChatMessageRecord[]; messagesVisible: boolean; blocked: boolean;
  authorId?: string; onTerminal: () => void; open?: () => void; onNotify: (message: string) => void;
}) {
  const { caseId, threadId, originTab, onNotify } = options;
  const target = { caseId, threadId, originTab };
  const key = draftSubjectKey({ ...target, channel: 'todos_logs' });
  const aiDraft = useProtectedDraft({ kind: originTab + '-ai', subjectKey: key, editorId: originTab, initialPayload: { text: '' } });
  const input = typeof aiDraft.payload.text === 'string' ? aiDraft.payload.text : '';
  const setInput = (text: string) => aiDraft.update({ text });
  const run = useTaskRun(options);
  const [cards, setCards] = useState<FrozenCard[]>([]);
  const [busy, setBusy] = useState(false);
  const [lookup, setLookup] = useState('');
  const seq = useRef(0);
  const lock = useRef(false);
  useEffect(() => {
    const token = ++seq.current;
    lock.current = false;
    setBusy(false);
    setCards([]);
    setLookup('');
    if (options.visible) void loadCards(target).then(items => {
      if (seq.current === token) setCards(items);
    }).catch(() => { if (seq.current === token) setLookup('无法核实上次提交，请检查任务记录'); });
    return () => { seq.current++; };
  }, [key, options.visible]);

  const blocked = busy || options.blocked || !aiDraft.loaded || run.submitting || run.isStreaming;
  const handleSend = async () => {
    if (blocked || lock.current || !input.trim()) return;
    lock.current = true;
    setBusy(true);
    options.open?.();
    const token = seq.current;
    const owner = commandDraftOwnerKey();
    const valid = () => token === seq.current && owner === commandDraftOwnerKey();
    const operationId = 'ai:' + crypto.randomUUID();
    const revision = aiDraft.getState().localRevision;
    const card: FrozenCard = {
      ...target, operationId, text: input.trim(), rawInput: input, draftVersion: revision,
      draftId: aiDraft.state.draftId, phase: 'submitting', kind: 'assistant', referencedDocIds: []
    };
    const write = createFrozenWriter(card);
    let sent = false;
    let accepted = false;
    try {
      aiDraft.setOperationId(operationId);
      const saved = await aiDraft.flush();
      if (!valid() || saved.dirty || saved.memoryOnly) throw new Error('草稿未保存，尚未提交');
      await write();
      if (!valid()) { await write({ phase: 'frozen' }); return; }
      sent = true;
      const result = await run.send({ operationId, message: card.text, draftId: saved.draftId, draftRevision: revision,
        defaultAuthorId: options.authorId || null }, taskId => {
        accepted = true;
        void write({ phase: 'accepted', taskId }).catch(() => { if (valid()) setLookup('接单状态待核实'); });
        void aiDraft.submitted(revision).catch(() => { if (valid()) setLookup('已接单，原稿版本待核实'); });
      });
      if (result.outcome !== 'done') throw new Error(result.outcome === 'cancelled' ? '任务已停止' : '连接已断，进度待核实');
      await write({ phase: 'done' });
    } catch (error) {
      const phase = !sent || (error as {unsubmitted?: boolean}).unsubmitted ? 'frozen' : accepted ? 'accepted' : 'pending_verification';
      const failed = { ...card, phase, error: error instanceof Error ? error.message : '结果待核实' } as FrozenCard;
      if (valid()) setCards(old => [failed, ...old.filter(c => c.operationId !== operationId)]);
      if (sent) await write({ phase, error: failed.error }).catch(() => { if (valid()) setLookup('失败卡仅当前窗口可见'); });
    } finally {
      if (valid()) { lock.current = false; setBusy(false); }
    }
  };
  const verify = async (card: FrozenCard) => {
    const token = seq.current;
    try {
      const { task } = await api.getTaskByOperation(card.operationId);
      if (token !== seq.current) return;
      if (!task || task.operationId !== card.operationId || task.caseId !== caseId || (task.channel && !matchesTask(task, target))) {
        setLookup('接单结果待核实，未重复发送');
        return;
      }
      setLookup('原任务状态 ' + task.status + ' · ' + task.id);
      notifyTaskChange();
      if (task.status === 'done') options.onTerminal();
    } catch { if (token === seq.current) setLookup('原任务暂不可用，未重复发送'); }
  };
  const insert = (text: string) => {
    if (aiDraft.loaded) setInput(input ? input + '\n' + text : text);
  };
  const recovery = <>
    {(busy && !run.isStreaming || run.submitting) && <div role="status" className="p-2 text-xs">正在提交，尚未接单</div>}
    {lookup && <div role="status" className="p-2 text-xs">{lookup}</div>}
    {cards.filter(c => !run.tasks.some(t => t.operationId === c.operationId && t.status === 'done')).map(card => (
      <div key={card.operationId} className="space-x-2 border-b bg-amber-50 p-2 text-xs">
        <span>{phaseLabel(card.phase, true)} {card.error} · {card.rawInput.slice(0, 90)}</span>
        <button onClick={() => void navigator.clipboard.writeText(card.rawInput).catch(() => onNotify('请手工复制'))}>复制</button>
        <button onClick={() => void verify(card)}>核实结果</button>
        <button disabled={!aiDraft.loaded} onClick={() => insert(card.rawInput)}>继续编辑</button>
      </div>
    ))}
  </>;
  return { ...run, aiDraft, blocked, input, setInput, insert, handleSend, recovery,
    handleStop: () => run.stop().catch(() => onNotify('停止未被确认，继续核实任务进度')) };
}
