export const CASE_WORKSPACE_TABS = [
  { id: 'assistant', label: '办案' },
  { id: 'fact-chronology', label: '事实梳理' },
  { id: 'todos-logs', label: '待办与日志' },
  { id: 'info', label: '案件资料' }
] as const;

export type CaseWorkspaceTab = (typeof CASE_WORKSPACE_TABS)[number]['id'];
export type LegacyCaseWorkspaceTab = CaseWorkspaceTab | 'deadlines' | 'logs';
export const DEFAULT_CASE_TAB: CaseWorkspaceTab = 'assistant';
export const DEADLINE_DRAG_MIME = 'application/x-litigation-deadline-id';

export function normalizeCaseWorkspaceTab(tab?: LegacyCaseWorkspaceTab): CaseWorkspaceTab {
  if (tab === 'deadlines' || tab === 'logs' || tab === 'todos-logs') return 'todos-logs';
  if (tab === 'info') return 'info';
  if (tab === 'fact-chronology') return 'fact-chronology';
  return 'assistant';
}

export const CASE_QUICK_COMMANDS = [
  {
    id: 'case-qa',
    label: '问本案材料',
    prompt: '梳理本案已有材料，列出需要我处理的事项，并给出对应原件位置'
  },
  {
    id: 'doc-deep-read',
    label: '读当前材料',
    prompt: '精读当前预览的材料，提取关键内容、日期、金额、形式瑕疵和需要我处理的事项',
    requireDoc: true
  },
  {
    id: 'deadline',
    label: '记节点 / 开庭',
    prompt: '下周三上午九点开庭，请生成节点候选'
  },
  {
    id: 'evidence-list',
    label: '生成证据目录',
    prompt: '整理我方现有证据并生成证据目录'
  }
] as const;
