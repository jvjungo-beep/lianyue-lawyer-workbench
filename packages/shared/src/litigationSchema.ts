export interface FolderNodeSpec {
  id: string;
  name: string;
  description: string;
  children: Array<{
    id: string;
    name: string;
    description: string;
  }>;
}

export type LitigationTemplateKey = 'civil_first' | 'civil_appeal' | 'labor' | 'construction';

export interface LitigationTemplate {
  key: LitigationTemplateKey;
  label: string;
  description: string;
  folders: FolderNodeSpec[];
}

export const STANDARD_LITIGATION_FOLDERS: FolderNodeSpec[] = [
  {
    id: '01_基础信息与代理手续',
    name: '01_基础信息与代理手续',
    description: '委托代理手续、当事人主体资格与案件基础信息',
    children: [
      { id: '01_基础信息与代理手续/01_委托合同与授权委托书', name: '01_委托合同与授权委托书', description: '委托代理合同、授权委托书、律所公函' },
      { id: '01_基础信息与代理手续/02_当事人主体资格', name: '02_当事人主体资格', description: '营业执照、法定代表人身份证明、身份证、工商内档' }
    ]
  },
  {
    id: '02_我方提交材料',
    name: '02_我方提交材料',
    description: '我方起草并提交给法院的诉状、证据、代理意见及程序申请',
    children: [
      { id: '02_我方提交材料/01_诉状与核心文书', name: '01_诉状与核心文书', description: '民事起诉状、反诉状、答辩状、上诉状、变更诉讼请求申请书' },
      { id: '02_我方提交材料/02_我方证据材料', name: '02_我方证据材料', description: '合同协议、转账/银行回单、微信聊天记录、函件、验收/结算单等我方举证材料' },
      { id: '02_我方提交材料/03_代理词与质证意见', name: '03_代理词与质证意见', description: '庭审代理词、质证意见、庭后补充代理意见' },
      { id: '02_我方提交材料/04_程序性申请', name: '04_程序性申请', description: '财产保全申请、调查令申请、鉴定申请、延期举证申请' }
    ]
  },
  {
    id: '03_对方提交材料',
    name: '03_对方提交材料',
    description: '对方当事人提交的答辩/诉状、证据材料及代理质证意见',
    children: [
      { id: '03_对方提交材料/01_对方诉状与答辩意见', name: '01_对方诉状与答辩意见', description: '对方起诉状、民事答辩状、反诉状、上诉状' },
      { id: '03_对方提交材料/02_对方证据材料', name: '02_对方证据材料', description: '对方提交的证据目录及全部证据材料' },
      { id: '03_对方提交材料/03_对方代理词与质证意见', name: '03_对方代理词与质证意见', description: '对方质证意见、代理词、书面说明' }
    ]
  },
  {
    id: '04_法院程序文件',
    name: '04_法院程序文件',
    description: '法院出具的立案通知、传票、庭审笔录、裁判文书及送达缴费凭证',
    children: [
      { id: '04_法院程序文件/01_立案与传票通知', name: '01_立案与传票通知', description: '受理案件通知书、应诉通知书、举证通知书、开庭传票、合议庭告知书' },
      { id: '04_法院程序文件/02_庭审笔录与谈话笔录', name: '02_庭审笔录与谈话笔录', description: '庭前会议笔录、证据交换笔录、开庭笔录、谈话笔录' },
      { id: '04_法院程序文件/03_裁定书与判决书', name: '03_裁定书与判决书', description: '保全裁定书、管辖权异议裁定、民事判决书、调解书' },
      { id: '04_法院程序文件/04_送达回证与缴费凭证', name: '04_送达回证与缴费凭证', description: '诉讼费缴费通知与票据、送达回证、退费凭证' }
    ]
  },
  {
    id: '05_办案工作底稿',
    name: '05_办案工作底稿',
    description: '律师内部整理与 AI 辅助产出的办案底稿、清单、时间线和庭审准备材料',
    children: [
      { id: '05_办案工作底稿/01_证据目录与清单', name: '01_证据目录与清单', description: '我方/对方证据目录、举证清单 Word 底稿' },
      { id: '05_办案工作底稿/02_案情时间线与事实表', name: '02_案情时间线与事实表', description: '大事记、金额核对表、履约节点对比表' },
      { id: '05_办案工作底稿/03_争议焦点与类案检索', name: '03_争议焦点与庭审准备', description: '争议焦点归纳、庭审准备、发问提纲与案件分析底稿；既有路径保持不变以兼容旧案卷' }
    ]
  },
  {
    id: '06_待确认收件箱',
    name: '06_待确认收件箱',
    description: '低置信度、主体不明或扫描模糊的待人工复核材料暂存区',
    children: [
      { id: '06_待确认收件箱/待人工复核归档', name: '待人工复核归档', description: '需律师确认归属目录或补充主体信息的材料' }
    ]
  }
];

export const LITIGATION_TEMPLATES: Record<LitigationTemplateKey, LitigationTemplate> = {
  civil_first: {
    key: 'civil_first',
    label: '民商事一审（标准）',
    description: '覆盖绝大多数合同纠纷、侵权、借贷、公司纠纷一审卷宗',
    folders: STANDARD_LITIGATION_FOLDERS
  },
  construction: {
    key: 'construction',
    label: '建设工程施工合同',
    description: '在标准结构基础上增强工程签证、竣工验收与结算对账归档指引',
    folders: STANDARD_LITIGATION_FOLDERS
  },
  labor: {
    key: 'labor',
    label: '劳动争议仲裁/诉讼',
    description: '适用仲裁申请书、劳动合同、考勤工资流水与仲裁裁决书归档',
    folders: STANDARD_LITIGATION_FOLDERS
  },
  civil_appeal: {
    key: 'civil_appeal',
    label: '民商事二审 / 再审',
    description: '适用一审判决卷宗、上诉状、新证据与二审程序文件管理',
    folders: STANDARD_LITIGATION_FOLDERS
  }
};

export const INBOX_FOLDER_PATH = '06_待确认收件箱/待人工复核归档';

export function getAllValidFolderPaths(templateKey: LitigationTemplateKey = 'civil_first'): Array<{ path: string; label: string; description: string }> {
  const tpl = LITIGATION_TEMPLATES[templateKey] || LITIGATION_TEMPLATES.civil_first;
  const list: Array<{ path: string; label: string; description: string }> = [];
  for (const l1 of tpl.folders) {
    for (const l2 of l1.children) {
      list.push({
        path: l2.id,
        label: `${l1.name} / ${l2.name}`,
        description: l2.description
      });
    }
  }
  return list;
}
