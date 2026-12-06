import type { CaseBusinessCategory } from '@litigation/shared';

/**
 * 律师业务分类硬规则：合同审查/合同审核/合同审阅/协议审查属于日常法律顾问服务，
 * 即使模型误判为专项非诉，也必须归入常年顾问，不得计入非诉专项。
 */
const CONTRACT_REVIEW_TEXT_PATTERN =
  /(?:合同|协议)[^，,。；;、\s]{0,8}(?:审查|审核|审阅|修订|修改)|(?:审查|审核|审阅|修订)[^，,。；;、\s]{0,8}(?:合同|协议)|修改(?:合同|协议)|审合同/;

export function isContractReviewMatter(texts: readonly string[]): boolean {
  return CONTRACT_REVIEW_TEXT_PATTERN.test(texts.filter(Boolean).join('\n'));
}

export function applyBusinessCategoryRules(
  category: CaseBusinessCategory,
  texts: readonly string[]
): CaseBusinessCategory {
  if (category === 'non_litigation' && isContractReviewMatter(texts)) return 'retainer';
  return category;
}

/**
 * 合同审查/修改事项不得作为独立案件：
 * - 已进入诉讼/仲裁/执行的合同纠纷仍按案件处理；
 * - 目录整体是常年法律顾问/顾问项目容器时保留（它才是应跟进的案件）；
 * - 其余"XX合同审查/审核/审阅/修订/修改"目录一律不作为独立案件登记。
 */
const CONTRACT_DISPUTE_PATTERN =
  /(诉讼|仲裁|纠纷|执行|起诉|应诉|判决|裁定|调解|案号|民初|民终|执保|执恢|刑初|行初)/;
const BROAD_RETAINER_CONTAINER_PATTERN =
  /(常年法律顾问|常年顾问|法律顾问服务|常法服务|常顾事务|年度常顾|常顾服务|常顾项目|顾问项目)/;

export function isStandaloneContractReviewMatter(texts: readonly string[]): boolean {
  const text = texts.filter(Boolean).join('\n');
  if (!isContractReviewMatter([text])) return false;
  if (CONTRACT_DISPUTE_PATTERN.test(text)) return false;
  if (BROAD_RETAINER_CONTAINER_PATTERN.test(text)) return false;
  return true;
}
