import { parseCaseNumber } from './caseNumber.js';

// 手续只接受完整案号。长文取号与代字兼容性仍由原解析器负责。
export function usableRetainerCaseNo(value: string): string {
  const text = value.trim();
  if (!text || text.length > 80 || /[\r\n\0]/.test(text)) return '';
  const { raw, year, courtCode, caseType, serial } = parseCaseNumber(text);
  if (!year || !courtCode || !caseType || !serial ||
      /占位|暂缺|暂未|暂无|待填|待补|待核|待确认|待定|待查|未定|未填|未核|未明|未知|另案|本案|原审|案号/.test(raw)) return '';
  const body = courtCode + caseType + serial;
  const whole = raw.replace(/号$/, '');
  return whole === year + body || whole === '(' + year + ')' + body ? text : '';
}

// 只用于占位核验，不改动姓名、代理阶段的展示和出件原文。
function factLabel(value: string): string {
  return value.replace(/[\s()（）[\]〔〕【】「」『』"'“”‘’。．.!！?？:：]/g, '');
}

export function validRetainerStage(value: string, version: 'legacy' | '342' = 'legacy'): boolean {
  const stages = value.split(version === '342' ? /[、，,；;\/]/ : /[、，,；;]/);
  // 自由文本中的换行、全角斜线等仍可能分隔出占位词，只核验，不改变版本各自的出件分段。
  return stages.every((item) => item.trim().split(/[\r\n／/|]+/).every((part) => {
    // 标签和后缀仅供核验时剥离，不能让“代理阶段：待填”变成有效事实。
    const stage = factLabel(part).replace(/^(?:代理)?阶段/, '').replace(/(?:阶段)+$/, '');
    return !!stage && !stage.includes('______') && !/^(待填|待补充|待核实|待定|暂缺|占位)$/.test(stage);
  }));
}

// 只在成对括注之外断行。逗号可能是公司名的一部分，单独检查，不据此更改档案人数。
export function splitRetainerNames(value: string, separator = /[、;；\r\n]/): string[] {
  const pairs: Record<string, string> = { '(': ')', '（': '）', '[': ']', '【': '】', '〔': '〕' };
  const stack: string[] = [];
  const names: string[] = [];
  let name = '';
  for (const char of value) {
    if (pairs[char]) stack.push(pairs[char]);
    else if (char === stack.at(-1)) stack.pop();
    if (separator.test(char) && (!stack.length || /[\r\n]/.test(char))) {
      if (name.trim()) names.push(name.trim());
      name = '';
    } else name += char;
  }
  // 不配对时不能把后面所有姓名都藏进括注。
  if (stack.length) return value.split(separator).map((item) => item.trim()).filter(Boolean);
  if (name.trim()) names.push(name.trim());
  return names;
}

const allSeparators = /[、，,；;/／\\|\r\n]/;
const organizationEnd = /(?:公司|集团|企业|商行|中心|事务所|合伙|银行|分行|支行|协会|医院|学校|厂|社|\b(?:ltd|inc|llc|corp|limited|plc)\.?)(?:\s*(?:（[^（）]+）|\([^()]+\)))?$/i;

export function invalidRetainerName(name: string, type?: unknown): boolean {
  if (!name.trim() || name.includes('______')) return true;
  const parts = splitRetainerNames(name, allSeparators);
  const labels = parts.map(factLabel);
  if (!labels.length || labels.some((item) => !item || /^(?:待填|待补充|待核实|暂缺|占位|待定|对方当事人|对方)$/.test(item))) return true;
  if (!allSeparators.test(name)) return false;
  if (/[\r\n]/.test(name) || type === 'individual') return true;
  if (allSeparators.test(name.trim()[0]) || allSeparators.test(name.trim().slice(-1))) return true;
  if (parts.length === 1) return false;
  // 明确的英文、中文组织名称保留逗号。多家单位或身份不明时要求逐行确认。
  return splitRetainerNames(name, /[、；;\\|\r\n]/).length > 1 ||
    !organizationEnd.test(parts.at(-1)!) || parts.slice(0, -1).some((item) => organizationEnd.test(item));
}

/** 选案和选择输出目录时取得的身份，默认目录未建立时绑定到已有祖先。 */
export interface RetainerTargetSnapshot {
  expectedDirectory: string;
  expectedTarget: string;
  targetDir: string;
}

type Profile = import('./types.js').CaseProfile;

export type RetainerProfile = Pick<Profile,
  'businessCategory' | 'stage' | 'causeOfAction' | 'caseNumber' | 'court' | 'attorney' | 'ourParties' | 'opponentParties'>;

export function retainerProfileSnapshot(profile: RetainerProfile): RetainerProfile {
  const { businessCategory, stage, causeOfAction, caseNumber, court, attorney, ourParties, opponentParties } = profile;
  return { businessCategory, stage, causeOfAction, caseNumber, court, attorney: attorney ?? '', ourParties, opponentParties };
}

export interface RetainerChecks {
  expectedDirectory?: string;
  expectedTarget?: string;
  expectedProfile?: Partial<Profile>;
}
