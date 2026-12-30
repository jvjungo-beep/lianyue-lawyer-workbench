import {TemplateCenter} from './drafting/TemplateCenter';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  FilePenLine,
  FolderPlus,
  Inbox,
  PanelRightClose,
  PanelRightOpen,
  Settings,
  Sparkles,
  X
} from 'lucide-react';
import {
  LITIGATION_TEMPLATES,
  type CaseProfile,
  type CaseSummary,
  type TaskRunRecord,
  type LitigationTemplateKey,
  type PartyPosition,
  type RuntimeSettingsPublic
} from '@litigation/shared';
import { api } from '../api';
import { matchesCaseSearch } from '../caseListFilters';
import { getMainCaseListEligibleCases } from '../mainCaseList';
import { SettingsModal } from './SettingsModal';
import { AgentApprovalCenter } from './AgentApprovalCenter';
import { TaskStatusMenu } from './TaskStatusMenu';
import type { WorkbenchTaskStore } from '../taskStore';

interface TopBarProps {
  viewMode: 'today' | 'overview' | 'case' | 'tasks' | 'contract' | 'case-fact';
  cases: CaseSummary[];
  currentCase: CaseProfile | null;
  settings: RuntimeSettingsPublic | null;
  showPreview: boolean;
  createModalSignal: number;
  openSettingsSignal?: number;
  requestedSettingsSection?: 'teamTodos';
  onTeamTodosChanged?: () => void;
  onSettingsClosed?: () => void;
  onCasesChanged?: () => unknown | Promise<unknown>;
  onGoOverview: () => void;
  onOpenGlobalIntake: () => void;
  onSelectCase: (caseId: string) => void;
  onCaseCreated: (caseId: string) => void;
  onSettingsUpdated: (settings: RuntimeSettingsPublic) => void;
  onOpenTasks?: () => void;
  taskStore?: WorkbenchTaskStore;
  onOpenTask?: (task: TaskRunRecord) => Promise<void>;
  onOpenContractReview?: () => void;
  onTogglePreview: () => void;
  hidePreviewToggle?: boolean;
  onNotify: (msg: string) => void;
}

const POSITION_LABELS: Record<PartyPosition, string> = {
  plaintiff: '我方原告',
  defendant: '我方被告',
  third_party: '我方第三人',
  appellant: '我方上诉人',
  appellee: '我方被上诉人'
};

export const TopBar: React.FC<TopBarProps> = ({
  viewMode,
  cases,
  currentCase,
  settings,
  showPreview,
  createModalSignal,
  openSettingsSignal,
  requestedSettingsSection,
  onTeamTodosChanged,
  onSettingsClosed,
  onCasesChanged,
  onGoOverview,
  onOpenGlobalIntake,
  onSelectCase,
  onCaseCreated,
  onSettingsUpdated,
  onOpenTasks,
  taskStore, onOpenTask,
  onOpenContractReview,
  onTogglePreview,
  hidePreviewToggle = false,
  onNotify
}) => {
  const [caseMenuOpen, setCaseMenuOpen] = useState(false);
  const [caseQuery, setCaseQuery] = useState('');
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const switchableCases = useMemo(
    () => getMainCaseListEligibleCases(cases).filter((item) => matchesCaseSearch(item, caseQuery)),
    [cases, caseQuery]
  );
  const switchCase = (caseId: string) => {
    setCaseMenuOpen(false);
    if (currentCase?.caseId !== caseId) onSelectCase(caseId);
  };

  useEffect(() => {
    if (createModalSignal > 0) setCreateModalOpen(true);
  }, [createModalSignal]);

  useEffect(() => {
    if (openSettingsSignal && openSettingsSignal > 0) {
      setSettingsModalOpen(true);
    }
  }, [openSettingsSignal]);

  // Create Case form state
  const [newName, setNewName] = useState('');
  const [newCaseNum, setNewCaseNum] = useState('');
  const [newCourt, setNewCourt] = useState('');
  const [newCause, setNewCause] = useState('');
  const [newPos, setNewPos] = useState<PartyPosition>('plaintiff');
  const [newTemplate, setNewTemplate] = useState<LitigationTemplateKey>('civil_first');
  const [newOurName, setNewOurName] = useState('');
  const [newOurAlias, setNewOurAlias] = useState('');
  const [newOppName, setNewOppName] = useState('');
  const [newOppAlias, setNewOppAlias] = useState('');
  const [creating, setCreating] = useState(false);

  const openSettingsModal = () => {
    setSettingsModalOpen(true);
  };

  const createAttempt = useRef<{ key: string; operationId: string } | null>(null);
  const handleCreateCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const payload = {
        caseName: newName.trim(),
        caseNumber: newCaseNum.trim(),
        court: newCourt.trim(),
        causeOfAction: newCause.trim(),
        ourPosition: newPos,
        templateKey: newTemplate,
        ourParties: newOurName.trim()
          ? [
              {
                name: newOurName.trim(),
                aliases: newOurAlias
                  .split(/[,，、]/)
                  .map((s) => s.trim())
                  .filter(Boolean)
              }
            ]
          : [],
        opponentParties: newOppName.trim()
          ? [
              {
                name: newOppName.trim(),
                aliases: newOppAlias
                  .split(/[,，、]/)
                  .map((s) => s.trim())
                  .filter(Boolean)
              }
            ]
          : []
      };
      const key = JSON.stringify(payload);
      if (createAttempt.current?.key !== key) createAttempt.current = { key, operationId: crypto.randomUUID() };
      const res = await api.createCase({ ...payload, operationId: createAttempt.current.operationId });
      createAttempt.current = null;
      setCreateModalOpen(false);
      setNewName('');
      setNewCaseNum('');
      setNewCourt('');
      setNewCause('');
      setNewOurName('');
      setNewOurAlias('');
      setNewOppName('');
      setNewOppAlias('');
      onCaseCreated(res.profile.caseId);
      onNotify(`已新建案件并初始化标准办案目录`);
    } catch (err) {
      onNotify(`创建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const handleCreateDemo = async () => {
    setCaseMenuOpen(false);
    try {
      const res = await api.createDemoCase();
      onCaseCreated(res.profile.caseId);
      onNotify('已生成示例建工案卷，可直接体验溯源问答、证据目录与拖拽归档');
    } catch (err) {
      onNotify(`创建示例失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const [letterOpen,setLetterOpen]=useState(false);
  return (
    <>
      <header className="app-topbar h-13 shrink-0 border-b border-[#e3e6eb] bg-white px-5 flex items-center justify-between gap-3 z-20">
        <div className="flex items-center gap-3 min-w-0 relative">
          <button
            onClick={onGoOverview}
            title="返回案件总览"
            className="flex h-8 shrink-0 cursor-pointer items-center gap-2 text-left"
          >
            <img
              src="/assets/images/lianyue-mark.png"
              alt=""
              aria-hidden="true"
              className="h-7 w-9 shrink-0 object-contain"
            />
            <span className="whitespace-nowrap text-[14.5px] font-semibold tracking-[0.02em] text-[#17243a]">连越专属律师工作台</span>
          </button>

          <div className="h-4 w-px shrink-0 bg-slate-200" />
          <nav className="flex shrink-0 items-center gap-1" aria-label="主导航">
            <button
              type="button"
              onClick={onGoOverview}
              className={`h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 text-xs font-medium cursor-pointer ${
                viewMode === 'today' || viewMode === 'overview'
                  ? 'bg-[#f1f5f9] font-semibold text-[#17243a]'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              工作台
            </button>
            {onOpenTasks && (
              <button
                type="button"
                onClick={onOpenTasks}
                className={`h-8 shrink-0 whitespace-nowrap rounded-md px-2.5 text-xs font-medium cursor-pointer ${
                  viewMode === 'tasks'
                    ? 'bg-[#f1f5f9] font-semibold text-[#17243a]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                任务记录
              </button>
            )}
          </nav>
          {taskStore && onOpenTasks && <TaskStatusMenu store={taskStore} cases={cases} onOpenTasks={onOpenTasks} onOpenTask={onOpenTask}
            onOpenApprovals={focusApprovalId => window.dispatchEvent(new CustomEvent('litigation:open-approvals', { detail: { focusApprovalId } }))} />}

          {viewMode === 'case' && <div className="hidden xl:block h-4 w-px bg-slate-200" />}

          {viewMode === 'case' && (
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                onClick={onGoOverview}
                className="topbar-glass flex h-8 items-center gap-1 rounded-md px-2 text-xs cursor-pointer"
                title="返回全部诉讼案件总览页"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span className="hidden md:inline">全部案件</span>
              </button>
              <span className="text-slate-300">/</span>
              <button
                onClick={() => { setCaseQuery(''); setCaseMenuOpen((o) => !o); }}
                aria-expanded={caseMenuOpen}
                className="case-switcher flex h-8 min-w-0 max-w-[330px] items-center gap-2 rounded-md border border-transparent px-2 cursor-pointer"
              >
                <span className="case-name truncate text-[13px] font-medium">
                  {currentCase ? currentCase.caseName : '选择或新建诉讼案件'}
                </span>
                {currentCase && (
                  <span className="hidden 2xl:inline-flex shrink-0 rounded-sm border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-500">
                    {currentCase.stage} · {POSITION_LABELS[currentCase.ourPosition] || '我方'}
                  </span>
                )}
                <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-400" />
              </button>
            </div>
          )}

          {caseMenuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setCaseMenuOpen(false)} />
              <div className="absolute left-0 top-[54px] w-[380px] overflow-hidden rounded-lg border border-slate-200 bg-white py-2 text-slate-900 shadow-[0_18px_45px_rgba(8,20,40,0.16)] z-40">
                <div className="flex items-center justify-between px-4 pb-2 pt-1 text-[11px]">
                  <span className="font-medium tracking-[0.12em] text-slate-400">快速切换案件</span>
                  <button
                    onClick={() => {
                      setCaseMenuOpen(false);
                      onGoOverview();
                    }}
                    className="font-medium text-[#a61e3c] hover:underline cursor-pointer"
                  >
                    查看全部
                  </button>
                </div>
                <div className="px-3 pb-2">
                  <input
                    autoFocus
                    aria-label="快速搜索案件"
                    placeholder="输入案件名称、案号或法院"
                    value={caseQuery}
                    onChange={(event) => setCaseQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === 'Escape') setCaseMenuOpen(false);
                      if (event.key === 'Enter' && switchableCases.length === 1) switchCase(switchableCases[0].id);
                    }}
                    className="field-control w-full px-2.5 py-2 text-xs"
                  />
                </div>
                <div className="max-h-72 overflow-y-auto thin-scroll border-y border-slate-100 py-1">
                  {switchableCases.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => switchCase(c.id)}
                      className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50 cursor-pointer ${
                        currentCase?.caseId === c.id ? 'bg-[#f2f5fa]' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-slate-900">{c.name}</div>
                        <div className="mt-1 truncate text-[11px] text-slate-500">
                          {c.caseNumber || '未立案号'} · {c.fileCount} 份材料
                        </div>
                      </div>
                      {c.inboxCount > 0 && (
                        <span className="shrink-0 rounded-sm bg-[#fff3df] px-2 py-1 text-[10px] font-medium text-[#9a5a12]">
                          {c.inboxCount} 待核
                        </span>
                      )}
                    </button>
                  ))}
                  {switchableCases.length === 0 && (
                    <div className="px-4 py-8 text-center text-xs text-slate-400">{caseQuery.trim() ? '没有匹配案件，请换关键词' : '暂无案卷，请新建或导入示例'}</div>
                  )}
                </div>
                <div className="flex items-center gap-2 px-3 pt-2">
                  <button
                    onClick={() => {
                      setCaseMenuOpen(false);
                      setCreateModalOpen(true);
                    }}
                    className="brand-primary flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    快速建案
                  </button>
                  {import.meta.env.DEV && (
                    <button
                      onClick={handleCreateDemo}
                      className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[#b42343]" />
                      示例案卷
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onOpenContractReview && (
            <button
              type="button"
              onClick={onOpenContractReview}
              className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs cursor-pointer ${
                viewMode === 'contract'
                  ? 'border-[#a61e3c]/30 bg-rose-50 font-medium text-[#9f1e3a]'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
              title="合同审查独立板块（临时项目，不自动建案）"
            >
              <FilePenLine className="h-4 w-4" />
              <span className="hidden lg:inline">合同审查</span>
            </button>
          )}
          <AgentApprovalCenter activeCaseId={currentCase?.caseId} />
          <button
            onClick={openSettingsModal}
            className="topbar-glass flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs cursor-pointer"
            title="模型、隐私与本机运行设置"
          >
            <span className={`status-dot ${settings?.hasChatKey || settings?.hasLawFirmKey ? 'bg-emerald-600' : 'bg-amber-500'}`} />
            <span className="hidden md:inline">设置</span>
            <Settings className="w-3.5 h-3.5 text-slate-400" />
          </button>

          {viewMode === 'case' && !hidePreviewToggle && (
            <button
              onClick={onTogglePreview}
              className="topbar-glass flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs cursor-pointer"
              title={showPreview ? '收起预览' : '展开预览'}
            >
              {showPreview ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
              <span className="hidden 2xl:inline">{showPreview ? '收起预览' : '展开预览'}</span>
            </button>
          )}

          <button
            onClick={() => setLetterOpen(true)} className="topbar-glass h-8 shrink-0 whitespace-nowrap rounded-md px-3 text-xs font-medium cursor-pointer">文书起草</button>
          <button
            onClick={onOpenGlobalIntake}
            className="brand-primary flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3.5 text-xs font-medium text-white cursor-pointer"
            title="拖入传票或证据，自动按案号与当事人关联案件"
          >
            <Inbox className="w-4 h-4" />
            <span>收材料</span>
          </button>
        </div>
      </header>
      {letterOpen && <TemplateCenter current={viewMode==="case"?currentCase:null} close={()=>setLetterOpen(false)} />}

      {/* 新建诉讼案件弹窗 */}
      {createModalOpen && (
        <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateCase}
            className="w-full max-w-lg modal-panel overflow-hidden rounded-xl bg-white"
          >
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">快速建案</h3>
                <p className="mt-1 text-xs text-slate-500">先登记基本资料，委托手续可在案件资料中办理。</p>
              </div>
              <button type="button" onClick={() => setCreateModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">案件名称 *</label>
                <input
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="例：张三诉李四民间借贷纠纷"
                  className="w-full px-3 py-1.5 rounded-md border border-slate-200 focus:outline-none focus:border-[#b42343]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">案号（可选）</label>
                  <input
                    value={newCaseNum}
                    onChange={(e) => setNewCaseNum(e.target.value)}
                    placeholder="（2026）沪0104民初..."
                    className="w-full px-3 py-1.5 rounded-md border border-slate-200 focus:outline-none focus:border-[#b42343]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">管辖法院</label>
                  <input
                    value={newCourt}
                    onChange={(e) => setNewCourt(e.target.value)}
                    placeholder="上海市徐汇区人民法院"
                    className="w-full px-3 py-1.5 rounded-md border border-slate-200 focus:outline-none focus:border-[#b42343]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">我方地位</label>
                  <select
                    value={newPos}
                    onChange={(e) => setNewPos(e.target.value as PartyPosition)}
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 bg-white"
                  >
                    <option value="plaintiff">原告</option>
                    <option value="defendant">被告</option>
                    <option value="appellant">上诉人</option>
                    <option value="appellee">被上诉人</option>
                    <option value="third_party">第三人</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">目录模板</label>
                  <select
                    value={newTemplate}
                    onChange={(e) => setNewTemplate(e.target.value as LitigationTemplateKey)}
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 bg-white"
                  >
                    {Object.values(LITIGATION_TEMPLATES).map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">案由</label>
                  <input
                    value={newCause}
                    onChange={(e) => setNewCause(e.target.value)}
                    placeholder="合同纠纷"
                    className="w-full px-3 py-1.5 rounded-md border border-slate-200"
                  />
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-2.5">
                <div className="font-medium text-slate-700">当事人主体映射（用于提高自动归档“我方 / 对方”准确率）</div>
                <div className="grid grid-cols-2 gap-2.5">
                  <input
                    value={newOurName}
                    onChange={(e) => setNewOurName(e.target.value)}
                    placeholder="我方当事人全称"
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white"
                  />
                  <input
                    value={newOurAlias}
                    onChange={(e) => setNewOurAlias(e.target.value)}
                    placeholder="我方简称/联系人（逗号隔开）"
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white"
                  />
                  <input
                    value={newOppName}
                    onChange={(e) => setNewOppName(e.target.value)}
                    placeholder="对方当事人全称"
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white"
                  />
                  <input
                    value={newOppAlias}
                    onChange={(e) => setNewOppAlias(e.target.value)}
                    placeholder="对方简称/联系人（逗号隔开）"
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white"
                  />
                </div>
              </div>
            </div>
            <div className="px-4 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateModalOpen(false)}
                className="px-3 py-1.5 text-xs rounded-md border border-slate-200 bg-white text-slate-700 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-4 py-1.5 text-xs font-medium rounded-md brand-primary text-white disabled:opacity-50 cursor-pointer"
              >
                {creating ? '创建中...' : '创建并初始化目录'}
              </button>
            </div>
          </form>
        </div>
      )}

      <SettingsModal
        open={settingsModalOpen}
        settings={settings}
        requestedSection={requestedSettingsSection}
        onClose={() => {
          setSettingsModalOpen(false);
          onSettingsClosed?.();
        }}
        onUpdated={onSettingsUpdated}
        onOpenTasks={onOpenTasks}
        onTeamTodosChanged={onTeamTodosChanged}
        onNotify={onNotify}
        onCasesChanged={onCasesChanged}
      />

    </>
  );
};
