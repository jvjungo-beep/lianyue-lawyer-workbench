const otherCase = /原审|一审|二审|另案|他案|前案|原案|关联案|其他案/;
const noteSeparator = /[，,、；;。．.／/]/;
export const caseWord = '(?:本案|当前案|' + otherCase.source + ')';
const scopeTokens = new RegExp(caseWord, 'g');
// 分隔后“（原审）法院：”是下一栏的开头，“（案号系另案）”仍是前栏说明。
const fieldName = '(?:案号|法院全称|法院)';
const nextField = new RegExp('^[（(]' + caseWord + fieldName + '?[）)][^，,。；;：:【】（）()]*[：:【]');
const namedField = new RegExp('^' + caseWord + '?' + fieldName + '[：:](.+)$');
const assertion = /(?:本栏|此处|该栏|所填|该|此)?(?:案号|法院全称|法院)?(?:即为|即是|即指|即|为|是|系|属于)/;
const startsAssertion = new RegExp('^' + assertion.source);
// 值内没有占位符指明分界。只从紧接案别的判断句起读，不按“另案”字样截断名称。
const embeddedAssertion = new RegExp(assertion.source + '(?=[：:]?(?:非|不是|不属|不属于)?' + caseWord + ')');

// 逐个读取完整案别，避免在“当前案”内再命中“前案”。后接原审等限定仍须核对。
function noteScope(note: string): boolean | undefined {
  let current: true | undefined;
  for (const token of note.matchAll(scopeTokens)) {
    const before = note.slice(0, token.index);
    const negated = /(?:非|不是|不属|不属于)$/.test(before);
    if (token[0] === '本案' || token[0] === '当前案') {
      if (negated) return false;
      if (!before || /[：:即为是系属指]$/.test(before)) current = true;
    } else if (!negated) return false;
  }
  return current;
}

// 只在当前栏的相邻注记内找案别。分句可先写“注、全称”等说明，再声明所指案件。
function caseAfterSlot(after: string, label: string): boolean | undefined {
  const text = after.replace(/\s/g, '').replace(/^[）)]+/, '');
  let begin = 0, depth = 0;
  while (noteSeparator.test(text[begin])) begin++;
  let separated = begin > 0;
  let grouped = /[（(]/.test(text[begin]);
  if (grouped) begin++;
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
    // “……，（原审）法院：”已另起一栏，不能让其前缀反过来改变上一栏的归属。
    if (separated && closing && nextField.test(text.slice(begin - 1))) return;
    // 无括号时只认紧随字段的判断句，不能把下一个分句视为后注。
    if (!grouped && !startsAssertion.test(note)) return;
    // 材料里的实填栏没有占位，区分“法院：某院”和“案号：系另案”。
    const value = namedField.exec(note)?.[1];
    if (value && !startsAssertion.test(value) && noteScope(value) === undefined) return;
    // 提及其他栏的说明（如“法院收件”）只跳过本句，后续仍可能明确限定当前栏。
    const fields = note.match(/案号|法院/g);
    if (!fields || fields.some(field => label.startsWith(field))) {
      const scope = noteScope(note);
      if (scope !== undefined) return scope;
    }
    if (!grouped) return;
    if (closing) {
      // 说明、抄件等括注之间可有标点，后续仍须是括注或明确判断句。
      separated = noteSeparator.test(text[end + 1]);
      while (noteSeparator.test(text[end + 1])) end++;
      grouped = /[（(]/.test(text[end + 1]);
      if (grouped) end++;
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
  const toSlot = prefix + '【';
  let current = true, afterSlot = false, outer = true, offset = 0;
  for (const part of prefix.split(/([（()）；;。，,／/]|【】)/)) {
    if (!part) continue;
    offset += part.length;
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
      // 后注之间有标点仍须恢复前栏的外层作用域，以免污染紧随其后的独立栏。
      if (afterSlot && !nextField.test(toSlot.slice(offset))) {
        outer = current;
        continue;
      }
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

/** 候选与手填值可能连带后注。按外层括注和分句切分，只对匹配副本忽略空白。 */
export function caseValueConflict(value: string, label: string) {
  const text = value.replace(/\s/g, '');
  let depth = 0, begin = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    const opening = ch === '（' || ch === '(';
    if (depth) {
      if (opening) depth++;
      if (ch === '）' || ch === ')') depth--;
      if (!depth) {
        const next = text[i + 1];
        // 排除案号年份与机构名中段的括号。结束、标点或另一条注记才是边界。
        const boundary = !next || noteSeparator.test(next) || /[（(]/.test(next) || startsAssertion.test(text.slice(i + 1));
        if (boundary && caseAfterSlot(text.slice(begin, i + 1), label) === false) return true;
        begin = i + 1;
      }
      continue;
    }
    if (ch && !opening && !noteSeparator.test(ch)) continue;
    const clause = text.slice(begin, i);
    const marker = embeddedAssertion.exec(clause);
    if (marker && caseAfterSlot(clause.slice(marker.index), label) === false) return true;
    begin = opening ? i : i + 1;
    if (opening) depth++;
  }
  return false;
}
