import type { Item } from './api/templateCenter';
import { fieldsFor } from './templateCenter';
import { caseValueConflict } from './templateCaseScope';
import { isPartyNameLabel, nameFieldConflict } from './templateEvidence';
import { isDraftingDirty } from './drafting';
export type Content = { values: string[]; parties: Record<string, string[]> };
export type BatchDoc = Content & { item: Item; lines: string[]; checked: boolean };

export function isBatchDraftingDirty(docs: BatchDoc[]): boolean {
  return isDraftingDirty({
    values: docs.flatMap((doc) => doc.values),
    parties: Object.assign({}, ...docs.map((doc) => doc.parties)),
    versions: docs.filter((doc) => doc.checked),
  });
}


/** Generate independently so one template failure retains both its real cause and other successful files. */
export async function generateBatchFiles(
  docs: BatchDoc[],
  word: (doc: BatchDoc) => Promise<File>,
): Promise<(File | string)[]> {
  const output: (File | string)[] = [];
  for (const doc of docs) {
    try {
      output.push(await word(doc));
    } catch (error) {
      output.push('生成失败：' + (error instanceof Error ? error.message : '请检查此模板后重试'));
    }
  }
  return output;
}

export function batchDoc(item: Item, lines: string[], current: Parameters<typeof fieldsFor>[1]): BatchDoc {
  return { item, lines, values: fieldsFor(lines, current).map((f) => f.value), parties: {}, checked: false };
}
function entries(doc: BatchDoc, fields = fieldsFor(doc.lines)) {
  return fields.flatMap(({ row, label, role, reuseKey, reuseNote }, index) => {
    const line = doc.lines[row],
      whole = doc.parties[row];
    if (whole && fields.findIndex((f) => f.row === row) !== index) return [];
    const inferredName = !!role && label === role + '姓名';
    const identity = !!role && (!!whole || inferredName || isPartyNameLabel(label));
    const money =
      /金额|数额|价款|本金|欠款|标的额/.test(label) ||
      (/【[^】]*】\s*元/.test(line) && fields.filter((f) => f.row === row).length === 1);
    const title = identity ? role + ' · 主体' : money ? '金额对照' : label;
    if (!identity && !money && !/案号|法院/.test(label)) return [];
    const value = (whole ? whole.join('、') : doc.values[index]).trim();
    const conflict = !whole && nameFieldConflict(fields, index, value);
    const foreign = !!reuseKey && caseValueConflict(value, label);
    // 空白占位按角色参加人数核对，仍不扩大批量分享的标签范围。
    const key = whole || inferredName || money || conflict || foreign ? '' : reuseKey;
    return [
      {
        index,
        title,
        key,
        value,
        reuseNote: foreign ? '填写内容有其他案件或审级限定，保留原文，不跨文书复用。' : reuseNote,
        conflict,
        identity,
        label: money ? label : role,
      },
    ];
  });
}
export function share(docs: BatchDoc[], source: number) {
  const from = entries(docs[source]);
  return docs.map((doc, i) => {
    if (i === source) return doc;
    const fields = fieldsFor(doc.lines),
      target = entries(doc, fields),
      values = [...doc.values];
    let changed = false;
    for (const f of target) {
      if (!f.key || f.value || target.filter((t) => t.key === f.key).length !== 1) continue;
      const match = from.filter((t) => t.key === f.key);
      if (match.length !== 1 || !match[0].value) continue;
      if (nameFieldConflict(fields, f.index, match[0].value)) continue;
      values[f.index] = match[0].value;
      changed = true;
    }
    return changed ? { ...doc, values, checked: false } : doc;
  });
}
export function compareDocs(docs: BatchDoc[]) {
  const all = docs.flatMap((d, i) => entries(d).map((e) => ({ ...e, doc: i })));
  const rows = Array.from(new Set(all.map((e) => e.title))).map((title) => {
    const items = all.filter((e) => e.title === title);
    return { title, items, warning: new Set(items.map((x) => x.value).filter(Boolean)).size > 1 };
  });
  const switched = all.filter(
    (e) =>
      e.identity &&
      e.value &&
      all.some((t) => t.identity && t.value === e.value && t.title !== e.title && t.doc !== e.doc),
  );
  if (switched.length) rows.unshift({ title: '角色变化', items: switched, warning: true });
  return rows;
}
