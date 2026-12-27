export const otherCase = /原审|一审|二审|另案|他案|前案|原案|关联案|其他案/;

// 只在当前栏的相邻注记内找案别。分句可先写“注、全称”等说明，再声明所指案件。
function caseAfterSlot(after: string, label: string): boolean | undefined {
  const text = after.replace(/\s/g, '').replace(/^[）)]+/, '');
  const grouped = /^[（(]/.test(text);
  let begin = grouped ? 1 : 0, depth = 0;
  for (let end = begin; end <= text.length; end++) {
    const ch = text[end];
    // 注中带自己的槽位，限定属于该槽位，不能倒推给前一栏。
    if (ch === '【') return;
    if (ch === '（' || ch === '(') depth++;
    const closing = ch === '）' || ch === ')';
    if (depth) {
      if (closing) depth--;
      continue;
    }
    if (ch && !closing && !/[；;。，,／/]/.test(ch) && (grouped || !/[及与和、]/.test(ch))) continue;
    const note = text.slice(begin, end).replace(/[（()）]/g, '');
    // 无括号时只认紧随字段的判断句，不能把下一个分句视为后注。
    if (!grouped && !/^(?:本栏|此处|该栏|所填|该|此)?(?:案号|法院全称|法院)?(?:即|为|是|系|属于)/.test(note)) return;
    const fields = note.match(/案号|法院/g);
    if (fields && !fields.some(field => label.startsWith(field))) return;
    // “所填案号系另案”等主语没有固定长度；“本案原审法院”仍有审级限制。
    const foreign = otherCase.exec(note);
    if (foreign && !/(?:非|不是|不属|不属于)$/.test(note.slice(0, foreign.index))) return false;
    if (/(?:非|不是|不属|不属于)(?:本案|当前案)/.test(note)) return false;
    if (/(?:^|[：:即为是系属指]|属于)(?:本案|当前案)/.test(note)) return true;
    if (!grouped) return;
    if (closing) {
      if (!/[（(]/.test(text[end + 1])) return;
      end++;
    }
    begin = end + 1;
  }
}

/** 只识别槽位所属的明确语境。同一行可以分别有本案和另案字段。 */
export function currentCaseSlot(before: string, after: string, label: string) {
  const suffix = caseAfterSlot(after, label);
  if (suffix !== undefined) return suffix;

  // “另案（…）”只限定新组，“原审案号：（【案号】）”的限定则属于外组。
  const prefix = before.replace(/\s/g, '').replace(/【[^【】]*】/g, '【】');
  // 两栏中间的裸限定（如“【案号】（原审）法院：…”）归属不明，两栏均待核。
  const between = /【】[（(]([^（）()]*)[）)](?:法院全称|法院|案号)[：:]?$/.exec(prefix);
  if (between && otherCase.exec(between[1])?.[0] === between[1]) return false;
  const scopes: { outer: boolean; suffix: boolean; hasSlot: boolean }[] = [];
  let current = true, afterSlot = false, outer = true;
  for (const part of prefix.split(/([（()）；;。，,／/]|【】)/)) {
    if (!part) continue;
    if (part === '（' || part === '(') {
      scopes.push({ outer, suffix: afterSlot, hasSlot: false });
    } else if (part === '）' || part === ')') {
      const group = scopes.pop();
      if (group?.hasSlot) {
        const parent = scopes.at(-1);
        if (parent) parent.hasSlot = true;
        current = parent ? group.outer : true;
      } else if (group?.suffix) {
        // 连续的无槽括注仍属于前栏。离开注记时恢复原作用域。
        current = outer = group.outer;
        afterSlot = true;
        continue;
      }
      // 无槽的栏名说明（如“（原审）法院”）仍限定紧随其后的字段。
    } else if (part === '【】') {
      const group = scopes.at(-1);
      if (group) group.hasSlot = true;
    } else if (/[；;。，,／/]/.test(part)) {
      if (!scopes.length) current = true;
    } else {
      const previous = current;
      const clauses = part.split(/本案|当前案/);
      if (clauses.length > 1) current = true;
      const qualifier = otherCase.exec(clauses.at(-1)!)?.[0];
      if (qualifier) current = false;
      if (/(本案|当前案)$/.test(part) || (qualifier && part.endsWith(qualifier))) {
        outer = previous;
        afterSlot = false;
        continue;
      }
    }
    outer = current;
    afterSlot = part === '【】' || (afterSlot && (part === '）' || part === ')'));
  }
  return current;
}

/** 候选与手填值可能连带后注。从末尾按组回看，跳过案号的年份及机构名内部的括号。 */
export function caseValueConflict(value: string, label: string) {
  const text = value.trimEnd().replace(/[。，,；;]+$/, '').trimEnd();
  let depth = 0, end = text.length;
  for (let i = end - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === '）' || ch === ')') depth++;
    else if (!depth) {
      if (!/\s/.test(ch)) break;
    } else if ((ch === '（' || ch === '(') && --depth === 0) {
      if (caseAfterSlot(text.slice(i, end), label) === false) return true;
      end = i;
    }
  }
  return false;
}
