import { api } from './api';
import { freezeCommand, type FrozenCard } from './caseCommandController';
import { commandDraftOwnerKey } from './commandDraft';
import { draftSubjectKey } from './privateDrafts';
import type { TaskTarget } from './useTaskRun';

export const cardEvent = 'litigation:frozen-change';
const subject = ({ caseId, threadId, originTab }: TaskTarget, operationId: string) =>
  draftSubjectKey({ caseId, threadId, originTab, operationId });

export async function loadCards(target: TaskTarget) {
  const owner = commandDraftOwnerKey();
  const { items } = await api.listPrivateDrafts('command-frozen');
  const selected = items.filter(item => {
    try {
      const key = Object.fromEntries(JSON.parse(item.subjectKey));
      return key.operationId && item.subjectKey === subject(target, key.operationId);
    } catch { return false; }
  });
  const cards = await Promise.all(selected.map(async item => {
    if (owner !== commandDraftOwnerKey()) return;
    const { draft } = await api.getPrivateDraft(item.draftId);
    const card = draft.payload as FrozenCard;
    if (draft.kind !== 'command-frozen' || item.subjectKey !== draft.subjectKey ||
        card.caseId !== target.caseId || card.threadId !== target.threadId || card.originTab !== target.originTab ||
        draft.operationId !== card.operationId || subject(card, card.operationId) !== item.subjectKey ||
        !Array.isArray(card.referencedDocIds) || typeof card.text !== 'string' || typeof card.rawInput !== 'string' ||
        card.phase === 'done' || draft.state === 'submitted' || draft.state === 'discarded') return;
    return freezeCommand(card);
  }));
  return owner === commandDraftOwnerKey() ? cards.filter((card): card is FrozenCard => Boolean(card)) : [];
}

export function createFrozenWriter(initial: FrozenCard, resumeExisting = false) {
  const owner = commandDraftOwnerKey();
  const draftId = 'frozen-' + initial.operationId;
  const editorId = crypto.randomUUID();
  const subjectKey = subject(initial, initial.operationId);
  let version = 0;
  let resumed = !resumeExisting;
  let card = freezeCommand(initial);
  let queue = Promise.resolve();
  return (patch: Partial<FrozenCard> = {}) => {
    const write = queue.then(async () => {
      if (owner !== commandDraftOwnerKey()) throw new Error('署名已切换，原指令未继续');
      if (!resumed) {
        const { draft } = await api.getPrivateDraft(draftId);
        if (draft.kind !== 'command-frozen' || draft.subjectKey !== subjectKey || draft.operationId !== initial.operationId || draft.version < 1) {
          throw new Error('原冻结卡归属或版本不匹配，未重试');
        }
        version = draft.version;
        resumed = true;
      }
      const next = freezeCommand({ ...card, ...patch });
      const { draft } = await api.putPrivateDraft(draftId, {
        kind: 'command-frozen', subjectKey, editorId, expectedVersion: version, payload: next,
        operationId: initial.operationId, state: 'editing'
      });
      if (draft.draftId !== draftId || draft.subjectKey !== subjectKey || draft.version <= version ||
          draft.operationId !== initial.operationId || draft.payload.phase !== next.phase) throw new Error('冻结原文回执不匹配');
      version = draft.version;
      card = next;
      if (owner === commandDraftOwnerKey()) window.dispatchEvent(new CustomEvent(cardEvent, { detail: card }));
    });
    queue = write.catch(() => {});
    return write;
  };
}
