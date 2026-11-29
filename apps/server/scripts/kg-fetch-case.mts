/** 只读提取金助理案件真实数据（联调测试用，无任何写入） */
import { chromium } from 'playwright-core';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const context = browser.contexts()[0];
const page = context!.pages().find((p) => p.url().includes('kinglex.cn'))!;

const post = (apiPath: string, body: unknown) => page.evaluate(async ({ apiPath, body }) => {
  const resp = await fetch(apiPath, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ct = resp.headers.get('content-type') || '';
  if (!ct.includes('application/json')) return { code: -1, raw: (await resp.text()).slice(0, 150) };
  return resp.json();
}, { apiPath, body }) as Promise<{ code: number; data?: unknown; msg?: string }>;

// 1) 综合查询按名称检索
const list = await post('/v3/api/comprehensive/getCaseList', {
  caseName: [ '合成脱敏检索样本'], moneyType: 1, dateType: 1,
  startTime: '2000-01-01 00:00:00', endTime: '2035-12-31 23:59:59',
  pageQueryDto: { currentPage: 1, size: 20 }
});
if (list.code !== 0) { console.error('检索失败:', JSON.stringify(list)); process.exit(1); }
const records = (list.data as { records: Array<Record<string, unknown>> }).records || [];
console.error(`命中 ${records.length} 条`);
const target = records.find((item) => item.caseName === '合成脱敏检索样本') as Record<string, unknown> | undefined;
if (!target) throw new Error('未找到名称完全匹配的合成脱敏检索样本');
console.error('目标案件:', JSON.stringify({ caseId: target.caseId, caseName: target.caseName, caseStatus: target.caseStatus, contractNo: target.contractNo, approvalTime: target.approvalTime, contractMoney: target.contractMoney ?? (target as {expectMoney?:unknown}).expectMoney, 主办: (target as {undertakerHostkeEmpName?:unknown}).undertakerHostkeEmpName ?? (target as Record<string, unknown>).undertakerHostkeEmpName }));

// 2) 案件详情（委托方/对方/法院/审级）
const detail = await post('/v3/api/caseInfo/caseInfoIndex', { caseId: target.caseId });
if (detail.code !== 0) { console.error('详情失败:', JSON.stringify(detail)); process.exit(1); }
const dto = (detail.data as { caseInfoDto: Record<string, unknown> }).caseInfoDto;
const pick = {
  caseName: dto.caseName,
  caseBrief: dto.caseBrief,
  caseBigType: dto.caseBigType,
  caseSmallType: dto.caseSmallType,
  clients: ((dto.caseClientList as Array<Record<string, unknown>>) || []).map((c) => ({ name: c.clientName, type: c.clientType })),
  opponents: ((dto.caseOppList as Array<Record<string, unknown>>) || []).map((o) => ({ name: o.clientName })),
  proxyTrial: dto.proxyTrial,
  court: dto.allCaseAcceptCrop || dto.currentCaseAcceptCrop,
  team: dto.teamName,
  members: ((dto.memberList as Array<Record<string, unknown>>) || dto.memberInfos as Array<Record<string, unknown>>) || [],
  contractMoney: dto.contractMoney,
  expectMoney: dto.expectMoney,
  subjectMoney: dto.subjectMoney,
  trialLevels: dto.caseTrialLevelList
};
console.error('详情:', JSON.stringify(pick, null, 2));
fs: if (false) {}
await browser.close().catch(() => {});
