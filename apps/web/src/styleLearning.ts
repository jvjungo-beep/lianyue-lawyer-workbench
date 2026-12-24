import { clean } from './personalStyle';
import { detectStyle } from './referenceStyle';

// Only fixed language and structural labels can enter the automatic shortlist.
const wording = [
  '恳请贵院依法予以准许',
  '恳请贵院依法准许',
  '恳请贵院依法支持',
  '请求贵院依法支持',
  '请贵院依法予以准许',
  '望贵院予以批准',
  '特向贵院提出申请',
  '为此，特向贵院申请',
  '请求依法驳回',
  '特此申请',
  '特此函告',
  '郑重函告',
  '本律师经审查认为',
  '本律师认为',
  '本所律师认为',
  '根据委托人陈述',
  '根据现有证据',
  '结合合同约定',
  '从交易过程来看',
  '根据现有材料',
  '结合在案证据',
  '基于前述事实',
  '基于上述事实',
  '鉴于上述情况',
  '综上所述',
  '有鉴于此',
  '应当指出',
  '需要说明的是',
  '值得注意的是',
  '退一步而言',
  '据此',
  '为此',
  '综上',
];
function habits(text: string) {
  const phrases = wording
    .filter((x) => text.includes(x))
    .filter((x, _, all) => !all.some((long) => long !== x && long.includes(x)));
  return [...phrases.map((x) => '在语境合适时使用“' + x + '”'), ...detectStyle(text)];
}
export function learned(before: string, finalText: string) {
  if (!finalText.trim()) return [];
  const old = new Set(habits(before));
  return habits(finalText)
    .map((value) => ({ value, added: !!before.trim() && !old.has(value) }))
    .sort((a, b) => Number(b.added) - Number(a.added));
}
export function prioritize(selected: string[], phrases: string[]) {
  return [...new Set([...selected, ...phrases])];
}
export function examples(before: string, after: string) {
  const split = (text: string) =>
    text
      .split(/[。！？；\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  const a = new Set(split(before)),
    b = new Set(split(after));
  function excerpt(left: Set<string>, right: Set<string>) {
    return [...left]
      .filter((s) => !right.has(s))
      .slice(0, 4)
      .map((s) => clean(s).slice(0, 100))
      .join('。');
  }
  const prev = excerpt(a, b),
    next = excerpt(b, a);
  return [prev && '原稿措辞：' + prev, next && '定稿措辞：' + next].filter(Boolean).join('\n');
}
