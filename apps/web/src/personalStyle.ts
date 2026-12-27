import { detectStyle, styleAnalysisText } from './referenceStyle';
import {
  cleanPersonalStyleText,
  isSafePersonalStyleText as sharedIsSafePersonalStyleText,
  personalStyleWordingCandidates,
} from '@litigation/shared';
export type Sample = { topic: string; phrases: string[]; fingerprint: string };
export type Profile = { enabled: boolean; phrases: string[]; samples: Sample[] };
export type StylePreview = { version: number; profile: Profile };

/** 下拉框与可恢复画像只认同一次成功读取。清空后即使读取失败，也能直接重选该版本。 */
export async function loadStylePreview(
  version: number,
  read: (version: number) => Promise<{ profile: Profile }>,
  view: (preview?: StylePreview) => void,
) {
  view(undefined);
  if (version) view({ version, profile: (await read(version)).profile });
}

export const empty = (): Profile => ({ enabled: true, phrases: [], samples: [] });
export function category(s: string) {
  if (/撤回反诉/.test(s)) return '撤回反诉';
  if (/撤诉|撤回起诉/.test(s)) return '撤诉';
  if (/律师函/.test(s)) return '律师函';
  if (/保全/.test(s))
    return /诉前|仲裁前/.test(s) ? '诉前保全' : /解除|复议|续保|变更/.test(s) ? '其他保全' : '保全';
  return s.match(/答辩状|起诉状|代理词|上诉状|调查令|情况说明|延期审理/)?.[0] || '未分类';
}
const topics = [
  '催款',
  '支付',
  '欠款',
  '货款',
  '履行',
  '交付',
  '合同',
  '解除',
  '违约',
  '侵权',
  '和解',
  '撤诉',
  '保全',
  '担保',
  '执行',
  '租赁',
  '买卖',
  '借款',
  '劳动',
];
export function topic(text: string) {
  return (
    topics
      .filter((w) => text.includes(w))
      .slice(0, 6)
      .join('、') || '通用'
  );
}
export const clean = cleanPersonalStyleText;
export const isSafePersonalStyleText = sharedIsSafePersonalStyleText;
export function safePersonalStyleCandidates(values: string[]) {
  return [...new Set(values.filter((value) => sharedIsSafePersonalStyleText(value)))];
}
export function isPersonalStyleDirty({
  text = '',
  savedText = '',
  sampleCount = 0,
  candidateCount = 0,
  enabled = true,
  savedEnabled = true,
  learningDirty = false,
}: {
  text?: string;
  savedText?: string;
  sampleCount?: number;
  candidateCount?: number;
  enabled?: boolean;
  savedEnabled?: boolean;
  learningDirty?: boolean;
}): boolean {
  return text !== savedText || sampleCount > 0 || candidateCount > 0 || enabled !== savedEnabled || learningDirty;
}

export function features(text: string) {
  const wording = personalStyleWordingCandidates(styleAnalysisText(text));
  return [...new Set([...detectStyle(text), ...wording.slice(0, 15)])].slice(0, 25);
}
export function ranked(profile: Profile, context: string) {
  const keys = topics.filter((x) => context.includes(x));
  const score = (s: Sample) => keys.filter((w) => s.topic.includes(w)).length;
  return [...profile.samples].reverse().sort((a, b) => score(b) - score(a));
}
export function buildStyle(p: Profile, context: string) {
  if (!p.enabled) return [];
  return [
    ...new Set([
      ...ranked(p, context)
        .slice(0, 2)
        .flatMap((s) => s.phrases.filter((x) => p.phrases.includes(x)).slice(0, 3)),
      ...p.phrases,
    ]),
  ]
    .slice(0, 12)
    .map((x) => '个人偏好｜' + x);
}
