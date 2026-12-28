// Only fixed writing instructions can cross the reference / case boundary.
const patterns: [RegExp, string][] = [
  [/[一二三四五六七八九十]、.{1,24}[\s\S]*[二三四五六七八九十]、/, '用中文序号分节，配简短小标题'],
  [/[（(][一二三四五六七八九十][）)]/, '次级论点用括号中文序号'],
  [/(?:^|\s)1[、.．][\s\S]*2[、.．]/, '事实按阿拉伯数字分条列明'],
  [/基本事实[\s\S]*法律分析[\s\S]*函告事项/, '按基本事实、法律分析、函告事项三段展开'],
  [/委托人陈述[\s\S]*法律后果/, '区分委托人陈述与律师的责任分析'],
  [/请求事项[\s\S]*事实[和与]理由/, '请求事项在前，事实和理由在后'],
  [/(?:\d{4}年\d{1,2}月[\s\S]*){2}/, '依时间顺序叙述，以日期引出事件'],
  [/首先[\s\S]*其次/, '用“首先、其次”递进论证'],
  [/根据委托人|据委托人/, '涉及转述时注明委托人陈述或材料来源'],
  [/本律师认为/, '以“本律师认为”引出分析'],
  [/本律师经审查认为/, '律师意见使用审慎、明确的第一人称表述'],
  [/综上所述|综上，/, '段末以“综上”归纳理由'],
  [/为妥善解决|友好协商|合作关系/, '措辞温和，先说明解决争议的目的'],
  [/郑重函告|严正|务必/, '措辞严肃、直接，避免情绪化'],
  [/特此函告/, '函件可用“特此函告”简短收束'],
  [/恳请|望贵院/, '结尾使用克制的请求语气'],
];
const rhythm = ['多用短句，每句突出一项事实', '采用复句衔接条件、依据和结论', '长短句交替，保持论述紧凑'];
const safe = new Set([...patterns.map(([, s]) => s), ...rhythm]);
const excerptNotice = '仅展示前段，须核对原件';
const excerptMarker = '\n〔' + excerptNotice + '〕';

export function styleExcerptNotice(text: string, position: number) {
  return text.endsWith(excerptMarker) ? '第' + position + '份' + excerptNotice + '。后段未参与分析。' : '';
}

export function styleAnalysisText(text: string) {
  return text.endsWith(excerptMarker) ? text.slice(0, -excerptMarker.length) : text;
}

export function detectStyle(text: string) {
  const clean = styleAnalysisText(text).replace(/〔第 \d+ 页〕/g, '').trim();
  if (clean.length < 20) return [];
  const tags = patterns.filter(([re]) => re.test(clean)).map(([, s]) => s);
  const sentences = clean
    .split(/[。！？]/)
    .map((x) => x.replace(/\s/g, '').length)
    .filter((n) => n > 3);
  if (sentences.length >= 3) {
    const average = sentences.reduce((a, b) => a + b, 0) / sentences.length;
    tags.push(rhythm[average < 28 ? 0 : average > 60 ? 1 : 2]);
  }
  return tags;
}
export function styleInstruction(mode: string, instruction: string, tags: string[]) {
  const selected = tags.filter((tag) => safe.has(tag));
  if (!['compose', 'grounds', 'rewrite'].includes(mode) || !selected.length) return instruction;
  const result = [
    instruction,
    '仅在符合当前文书、所选段落及律师要求的前提下参考以下写法：' +
      selected.join('；') +
      '。不得改变本案事实、主体、金额、期限、请求、授权范围或模板结构。不得新增法条或声称已经核实。',
  ].join('\n');
  if (result.length > 2000) throw Error('修改意见较长，请缩短意见或减少参考项。');
  return result;
}

export type ReferenceStyleState = { options: string[]; selected: string[] };
export type ReferenceStyleAction =
  | { type: 'upload/started' }
  | { type: 'upload/settled'; succeeded: number; options: string[] }
  | { type: 'upload/failed' }
  | { type: 'selection/changed'; selected: string[] }
  | { type: 'cleared' };

/** Any successful file commits the batch (including partial success); zero successes preserve the old library. */
export function referenceStyleReducer(
  state: ReferenceStyleState,
  action: ReferenceStyleAction,
): ReferenceStyleState {
  switch (action.type) {
    case 'upload/settled':
      if (action.succeeded <= 0) return state;
      return { options: [...new Set(action.options)], selected: [] };
    case 'selection/changed':
      return {
        ...state,
        selected: [...new Set(action.selected.filter((tag) => state.options.includes(tag)))],
      };
    case 'cleared':
      return { options: [], selected: [] };
    case 'upload/started':
    case 'upload/failed':
      return state;
  }
}
