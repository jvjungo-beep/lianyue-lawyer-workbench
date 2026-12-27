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

export function validRetainerStage(value: string, version: 'legacy' | '342' = 'legacy'): boolean {
  const stages = value.split(version === '342' ? /[、，,；;\/]+/ : /[、，,；;]+/);
  return stages.every((item) => {
    const stage = item.replace(/\s+/g, '').replace(/(?:阶段)+$/, '');
    return stage && !stage.includes('______') &&
      !/(?:^|[／/|])(?:待填|待补充|待核实|待定|暂缺|占位)(?:阶段)*(?:$|[／/|])/.test(stage);
  });
}
