import { RETAINER_DOCUMENT_KINDS } from './types.js';

export const RETAINER_AGENT_TOOL_NAME = 'generate_retainer_docx';
export const RETAINER_AGENT_TOOL_DESCRIPTION =
  '按用户确认的事实为当前案件生成指定的委托手续 Word。只要指定文书就传 documentKinds，只有用户要求整套才省略。成功后逐份以 Markdown 链接交付返回的 downloadUrl，并说明 pendingItems。';

export const RETAINER_AGENT_TOOL_PARAMETERS = {
  type: 'object' as const,
  required: ['caseType', 'lawyerNames', 'plaintiff'],
  properties: {
    caseType: { type: 'string', enum: ['civil', 'criminal', 'legal_counsel'], description: '民事、刑事、常年法律顾问' },
    documentKinds: {
      type: 'array', minItems: 1, items: { type: 'string', enum: [...RETAINER_DOCUMENT_KINDS] },
      description: '输出种类。civil_authorization 为个人授权书，civil_authorization_org 为组织授权书，meeting_letter 为会见信。'
    },
    lawyerNames: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string' }, description: '用户确认的 1–2 名律师姓名，按名册精确匹配' },
    plaintiff: { type: 'string', description: '签约委托方名称；常法填组织名称' },
    partyType: { type: 'string', enum: ['individual', 'organization'], description: '民事必填，个人或组织' },
    defendant: { type: 'string', description: '民事对方当事人；刑事犯罪嫌疑人或被告人' },
    cause: { type: 'string', description: '民事必填，真实案由' },
    crime: { type: 'string', description: '刑事必填，具体罪名' },
    stage: { type: 'string', description: '民事和刑事必填，具体代理阶段' },
    feeType: { type: 'string', enum: ['fixed', 'semi-risk'], description: '固定或半风险；刑事、常法仅固定' },
    feeAmount: { type: 'string', description: '固定金额，元' },
    upfrontFee: { type: 'string', description: '民事半风险前期金额，元' },
    riskRate: { type: 'string', description: '民事半风险后期比例，例如 5%' },
    court: { type: 'string', description: '办案机关全称，用于民事所函抬头；省略时使用案件资料已登记的机关' },
    legalRep: { type: 'string', description: '民事组织法定代表人姓名' },
    legalRepPosition: { type: 'string', description: '民事组织法定代表人职务' },
    detention: { type: 'string', description: '刑事监管场所，用于会见信' },
    clientIdNo: { type: 'string', description: '刑事委托人证件号码' },
    clientPhone: { type: 'string', description: '刑事委托人电话' },
    clientRelationship: { type: 'string', description: '刑事委托人与被告人关系；同一人时明确填本人' },
    counselStartDate: { type: 'string', description: '常法服务开始日' },
    counselEndDate: { type: 'string', description: '常法服务结束日' },
    counselTerm: { type: 'string', description: '常法约定服务期限文字' }
  }
};
