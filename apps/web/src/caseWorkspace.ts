export const CASE_WORKSPACE_TABS = [
  { id: 'assistant', label: '办案' },
  { id: 'fact-chronology', label: '事实梳理' },
  { id: 'todos', label: '待办事项' },
  { id: 'logs', label: '办案日志' },
  { id: 'info', label: '案情资料' }
] as const;

export type CaseWorkspaceTab = (typeof CASE_WORKSPACE_TABS)[number]['id'];
export type LegacyCaseWorkspaceTab = CaseWorkspaceTab | 'deadlines' | 'todos-logs';
export const DEFAULT_CASE_TAB: CaseWorkspaceTab = 'assistant';
export const DEADLINE_DRAG_MIME = 'application/x-litigation-deadline-id';

export interface TabPanelLayout {
  showTree: boolean;
  showPreview: boolean;
}

/** Default 3-pane visibility per tab (V5 mode-aware shell). */
export const DEFAULT_TAB_PANEL_LAYOUT: Record<CaseWorkspaceTab, TabPanelLayout> = {
  assistant: { showTree: true, showPreview: true },
  'fact-chronology': { showTree: true, showPreview: false },
  todos: { showTree: true, showPreview: false },
  logs: { showTree: false, showPreview: true },
  info: { showTree: true, showPreview: false }
};

export function normalizeCaseWorkspaceTab(tab?: LegacyCaseWorkspaceTab): CaseWorkspaceTab {
  if (tab === 'deadlines' || tab === 'todos-logs' || tab === 'todos') return 'todos';
  if (tab === 'logs') return 'logs';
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
