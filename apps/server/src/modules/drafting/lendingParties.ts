import { z } from 'zod';

const value = z.string().trim().min(1).regex(/^[^\u0000-\u001f]+$/);
const person = z.object({
  name: value,
  sex: z.enum(['男', '女']),
  birthDate: value,
  ethnicity: value,
  address: value,
  residence: value,
  idType: value,
  idNumber: value,
}).strict();

const partySchema = z.object({
  plaintiffs: z.array(person).min(1),
  borrowers: z.array(person).min(1),
  guarantors: z.array(person.extend({ role: z.enum(['一般保证人', '连带责任保证人']).optional() })),
  // null 明确表示无委托，缺失不能视作无委托。
  agent: z.object({ name: value, firm: value, phone: value, authority: z.enum(['一般授权', '特别授权']) }).strict().nullable(),
  // 第二轮参考稿在诉请与保证合同栏区分被告身份，姓名栏仅填姓名。
  showDefendantRoles: z.boolean().optional(),
}).strict();

export type LendingParties = z.infer<typeof partySchema>;
type Person = z.infer<typeof person>;

function sample(name: string, sex: Person['sex'], birthDate: string, idNumber: string, address: string, residence = address): Person {
  return { name, sex, birthDate, idNumber, address, residence, ethnicity: '汉族', idType: '居民身份证' };
}

// 仅离线试填使用。所有号码及地址均为虚拟数据。
export const round2Parties: LendingParties = {
  plaintiffs: [sample('林甲', '男', '1986年4月8日', '000000198604080010', 'A市B区青禾路8号')],
  borrowers: [sample('陈乙', '男', '1989年7月9日', '000000198907090030', 'A市C区望月路6号')],
  guarantors: [{ ...sample('赵丙', '女', '1991年8月2日', '000000199108020020', 'A市C区新荷路5号'), role: '连带责任保证人' }],
  agent: { name: '周丁', firm: 'A市示例律师事务所', phone: '010-00000000', authority: '特别授权' },
  showDefendantRoles: false,
};

export const round4Parties: LendingParties = {
  plaintiffs: [
    sample('沈甲', '女', '1983年1月5日', '000000198301050020', 'A市B区虚拟路1号'),
    sample('阿依古丽·星河·云杉·海棠·示例乙', '女', '1985年6月3日', '000000198506030040',
      'A市B区示例街道虚拟社区云杉大道东段一百二十八号海棠花园北区三期第十二栋第二单元一千零一室',
      'A市B区星河街道示例新区星河大道南段一百八十六号云杉花园东区第二期第六栋第三单元二千零二室'),
  ],
  borrowers: [
    sample('顾丙', '男', '1987年7月2日', '000000198707020010', 'A市C区虚拟路3号'),
    sample('魏丁', '女', '1988年8月3日', '000000198808030020', 'A市C区虚拟路4号'),
  ],
  guarantors: [{ ...sample('方戊', '男', '1982年9月1日', '000000198209010010', 'A市C区虚拟路5号'), role: '连带责任保证人' }],
  agent: null,
};

function personLines(p: Person, role?: string, contact = '') {
  return [
    `姓名：${p.name}${role ? '（' + role + '）' : ''}`,
    p.sex === '男' ? '性别：男☑　女□' : '性别：男□　女☑',
    `出生日期：${p.birthDate}　　　民族：${p.ethnicity}`,
    `工作单位：　　　　职务：　　　　联系电话：${contact}`,
    `住所地（户籍所在地）：${p.address}`,
    `经常居住地：${p.residence}`,
    `证件类型：${p.idType}`,
    `证件号码：${p.idNumber}`,
  ];
}

function agentLines(agent: LendingParties['agent']) {
  if (!agent) return ['有□', '姓名：', '单位：　　　　职务：　　　　联系电话：', '代理权限：一般授权□　特别授权□', '无☑'];
  return [
    '有☑', `姓名：${agent.name}`, `单位：${agent.firm}　职务：律师　联系电话：${agent.phone}`,
    agent.authority === '特别授权' ? '代理权限：一般授权□　特别授权☑ 具体详见授权委托书' : '代理权限：一般授权☑　特别授权□',
    '无□',
  ];
}

/** 仅对上游已核对指纹的六表原件复制自然人空行。所有坐标均从 1 开始，文字由上游统一转义、排版。 */
export function buildLendingParties(xml: string, parties: LendingParties): { xml: string; cells: Record<string, string[]> } {
  const parsed = partySchema.safeParse(parties);
  if (!parsed.success) throw new TypeError('试填当事人或代理人信息不完整');
  const { plaintiffs, borrowers, guarantors, agent, showDefendantRoles = true } = parsed.data;
  const cells: Record<string, string[]> = {};
  plaintiffs.forEach((p, i) => { cells[`1.${3 + i}.2`] = personLines(p, undefined, agent?.phone); });
  cells['2.1.2'] = agentLines(agent);
  const borrowerRole = borrowers.length > 1 ? '共同借款人' : '借款人';
  borrowers.forEach((p, i) => { cells[`2.${2 + i}.2`] = personLines(p, showDefendantRoles ? borrowerRole : undefined); });
  guarantors.forEach((p, i) => {
    cells[`2.${2 + borrowers.length + i}.2`] = personLines(p, showDefendantRoles ? (p.role ?? '保证人') : undefined);
  });

  let table = 0;
  const expanded = xml.replace(/<w:tbl\b.*?<\/w:tbl>/gs, block => {
    if (++table > 2) return block;
    const rows = block.match(/<w:tr\b.*?<\/w:tr>/gs) ?? [];
    const row = rows[table === 1 ? 2 : 1];
    const label = table === 1 ? '原告（自然人）' : '被告（自然人）';
    const text = (s: string) => s.replace(/<[^>]*>|\s/g, '');
    if (rows.length !== 4 || row.match(/<w:tc\b/g)?.length !== 2 || !text(row).startsWith(label + '姓名：性别：') ||
        (table === 2 && !text(rows[0]).startsWith('委托诉讼代理人有□姓名：单位：'))) {
      throw new Error('候选模板当事人栏不符');
    }
    return block.replace(row, () => row.repeat(table === 1 ? plaintiffs.length : borrowers.length + guarantors.length));
  });
  if (table !== 6) throw new Error('候选模板表格数量不符');
  return { xml: expanded, cells };
}
