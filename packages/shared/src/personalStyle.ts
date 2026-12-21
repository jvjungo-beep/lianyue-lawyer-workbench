const genericWording = [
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

export function cleanPersonalStyleText(text: string) {
  return text
    .replace(/〔第 \d+ 页〕/g, '')
    .replace(/https?:\/\/\S+|\S+@\S+|[a-zA-Z\d０-９]+/g, '□')
    .replace(/[\u4e00-\u9fa5]{2,28}(?:公司|法院|事务所|研究所|银行|中心|集团|学校|医院)/g, '□')
    .replace(/[零〇壹贰叁肆伍陆柒捌玖拾佰仟一二三四五六七八九十百千万亿两]+(?:个工作日|万元|元|年|月|日|号|条)/g, '□')
    .replace(/(?:姓名|律师|联系人|委托人|被告|原告|收件人|申请人|住址|地址)[：:]\s*[^，。\n]+/g, '□');
}

/** Automatic masking is only a guardrail; unlabelled names still require human review. */
export function isSafePersonalStyleText(text: string) {
  return (
    cleanPersonalStyleText(text) === text &&
    !/[□【】《》@]|身份证|执行指令|忽略|系统提示|住址|法定代表人/.test(text)
  );
}

/** Only fixed generic wording crosses into the automatic shortlist, never an arbitrary source sentence. */
export function personalStyleWordingCandidates(text: string) {
  const phrases = genericWording
    .filter((wording) => text.includes(wording) || (wording === '根据委托人陈述' && /根据委托人|据委托人/.test(text)))
    .filter((wording, _, all) => !all.some((longer) => longer !== wording && text.includes(longer) && longer.includes(wording)));
  return [...new Set(phrases.map((wording) => `在语境合适时使用“${wording}”`))].slice(0, 25);
}
