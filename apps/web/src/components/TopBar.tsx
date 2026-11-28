import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  FolderPlus,
  Inbox,
  PanelRightClose,
  PanelRightOpen,
  Scale,
  Settings,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Loader2,
  X
} from 'lucide-react';
import {
  LITIGATION_TEMPLATES,
  type CaseProfile,
  type CaseSummary,
  type LitigationTemplateKey,
  type PartyPosition,
  type RuntimeSettingsPublic
} from '@litigation/shared';
import { api } from '../api';
import { SettingsModal } from './SettingsModal';

interface TopBarProps {
  viewMode: 'today' | 'overview' | 'case' | 'tasks';
  cases: CaseSummary[];
  currentCase: CaseProfile | null;
  settings: RuntimeSettingsPublic | null;
  showPreview: boolean;
  createModalSignal: number;
  openSettingsSignal?: number;
  onGoOverview: () => void;
  onOpenGlobalIntake: () => void;
  onSelectCase: (caseId: string) => void;
  onCaseCreated: (caseId: string) => void;
  onProfileUpdated: (profile: CaseProfile) => void;
  onSettingsUpdated: (settings: RuntimeSettingsPublic) => void;
  onTogglePreview: () => void;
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
  onGoOverview,
  onOpenGlobalIntake,
  onSelectCase,
  onCaseCreated,
  onProfileUpdated,
  onSettingsUpdated,
  onTogglePreview,
  onNotify
}) => {
  const [caseMenuOpen, setCaseMenuOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);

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

  // Profile edit form state
  const [editProfile, setEditProfile] = useState<CaseProfile | null>(null);
  const [ourText, setOurText] = useState('');
  const [oppText, setOppText] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // Settings edit state
  const [dsKey, setDsKey] = useState('');
  const [dsModel, setDsModel] = useState(settings?.deepseekModel || 'deepseek-flash');
  const [mineruKey, setMineruKey] = useState('');
  const [mineruTier, setMineruTier] = useState(settings?.mineruTier || 'standard');
  const [agentEngine, setAgentEngine] = useState<'dsh' | 'direct'>(settings?.agentEngine || 'dsh');
  const [testingMineru, setTestingMineru] = useState(false);
  const [mineruTestMsg, setMineruTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const openProfileModal = () => {
    if (!currentCase) return;
    setEditProfile({ ...currentCase });
    setOurText(
      currentCase.ourParties
        .map((p) => (p.aliases.length ? `${p.name} (${p.aliases.join('、')})` : p.name))
        .join('\n')
    );
    setOppText(
      currentCase.opponentParties
        .map((p) => (p.aliases.length ? `${p.name} (${p.aliases.join('、')})` : p.name))
        .join('\n')
    );
    setProfileModalOpen(true);
  };

  const openSettingsModal = () => {
    setDsKey('');
    setMineruKey('');
    setDsModel(settings?.deepseekModel || 'deepseek-flash');
    setMineruTier(settings?.mineruTier || 'standard');
    setAgentEngine(settings?.agentEngine || 'dsh');
    setMineruTestMsg(null);
    setSettingsModalOpen(true);
  };

  const parsePartyLines = (raw: string) =>
    raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const m = line.match(/^(.+?)[（(](.+)[）)]$/);
        if (m) {
          return {
            name: m[1].trim(),
            aliases: m[2]
              .split(/[,，、;；]/)
              .map((s) => s.trim())
              .filter(Boolean)
          };
        }
        return { name: line, aliases: [] };
      });

  const handleCreateCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const res = await api.createCase({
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
      });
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
      onNotify(`已新建案件并在外置硬盘初始化 6 大标准诉讼目录`);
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

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editProfile) return;
    setSavingProfile(true);
    try {
      const res = await api.updateCaseProfile(editProfile.caseId, {
        caseName: editProfile.caseName,
        caseNumber: editProfile.caseNumber,
        court: editProfile.court,
        causeOfAction: editProfile.causeOfAction,
        stage: editProfile.stage,
        attorney: editProfile.attorney || '',
        ourPosition: editProfile.ourPosition,
        autoArchiveThreshold: editProfile.autoArchiveThreshold,
        ourParties: parsePartyLines(ourText),
        opponentParties: parsePartyLines(oppText),
        notes: editProfile.notes
      });
      onProfileUpdated(res.profile);
      setProfileModalOpen(false);
      onNotify('案件画像已更新并同步至 01_基础信息与代理手续/case_profile.json');
    } catch (err) {
      onNotify(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const updated = await api.updateSettings({
        deepseekApiKey: dsKey || undefined,
        deepseekModel: dsModel,
        mineruApiKey: mineruKey || undefined,
        mineruTier,
        agentEngine
      });
      onSettingsUpdated(updated);
      setDsKey('');
      setMineruKey('');
      onNotify('配置已保存并生效');
    } catch (err) {
      onNotify(`保存设置失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleTestMineru = async () => {
    setTestingMineru(true);
    setMineruTestMsg(null);
    try {
      if (mineruKey.trim()) {
        const updated = await api.updateSettings({ mineruApiKey: mineruKey.trim() });
        onSettingsUpdated(updated);
        setMineruKey('');
      }
      const res = await api.testMineru();
      setMineruTestMsg({ ok: res.ok, text: res.message });
    } catch (err) {
      setMineruTestMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingMineru(false);
    }
  };

  return (
    <>
      <header className="app-topbar h-16 shrink-0 border-b border-[#e3e6eb] bg-white px-5 flex items-center justify-between gap-5 z-20">
        <div className="flex items-center gap-5 min-w-0 relative">
          <button
            onClick={onGoOverview}
            title="返回案件总览"
            className="flex shrink-0 cursor-pointer items-center gap-2.5 text-left"
          >
            <img
              src="/assets/images/lianyue-mark.png"
              alt=""
              aria-hidden="true"
              className="h-8 w-10 shrink-0 object-contain"
            />
            <span className="text-[15px] font-semibold tracking-[0.02em] text-[#17243a]">连越专属律师工作台</span>
          </button>

          {viewMode === 'case' && <div className="hidden xl:block h-5 w-px bg-slate-200" />}

          {viewMode === 'case' && (
            <div className="flex min-w-0 items-center gap-2">
              <button
                onClick={onGoOverview}
                className="topbar-glass flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs cursor-pointer"
                title="返回全部诉讼案件总览页"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span className="hidden md:inline">全部案件</span>
              </button>
              <span className="text-slate-300">/</span>
              <button
                onClick={() => setCaseMenuOpen((o) => !o)}
                className="case-switcher flex min-w-0 max-w-[330px] items-center gap-2 rounded-md border border-transparent px-2 py-2 cursor-pointer"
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
                <div className="max-h-72 overflow-y-auto thin-scroll border-y border-slate-100 py-1">
                  {cases.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => {
                        onSelectCase(c.id);
                        setCaseMenuOpen(false);
                      }}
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
                  {cases.length === 0 && (
                    <div className="px-4 py-8 text-center text-xs text-slate-400">暂无案卷，请新建或导入示例</div>
                  )}
                </div>
                <div className="flex items-center gap-2 px-3 pt-2">
                  <button
                    onClick={() => {
                      setCaseMenuOpen(false);
                      setCreateModalOpen(true);
                    }}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[#13233e] px-3 py-2 text-xs font-medium text-white hover:bg-[#1b3052] cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    新建诉讼案件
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

        <div className="flex shrink-0 items-center gap-2">
          {viewMode === 'case' && currentCase && (
            <button
              onClick={openProfileModal}
              className="topbar-glass hidden lg:flex h-9 items-center gap-1.5 rounded-md px-3 text-xs text-slate-200 cursor-pointer"
            >
              <Scale className="w-3.5 h-3.5" />
              <span>案件画像</span>
            </button>
          )}

          <button
            onClick={openSettingsModal}
            className="topbar-glass flex h-9 items-center gap-2 rounded-md px-3 text-xs text-slate-200 cursor-pointer"
            title="模型、隐私、OCR 与运行设置"
          >
            <span className={`status-dot ${settings?.hasMineruKey ? 'bg-emerald-400' : 'bg-amber-300'}`} />
            <span className="hidden md:inline">设置</span>
            <Settings className="w-3.5 h-3.5 text-slate-400" />
          </button>

          {viewMode === 'case' && (
            <button
              onClick={onTogglePreview}
              className="topbar-glass flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs text-slate-200 cursor-pointer"
              title={showPreview ? '收起预览' : '展开预览'}
            >
              {showPreview ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
              <span className="hidden 2xl:inline">{showPreview ? '收起预览' : '展开预览'}</span>
            </button>
          )}

          <button
            onClick={onOpenGlobalIntake}
            className="brand-primary flex h-10 items-center gap-2 rounded-md px-3.5 text-xs font-medium text-white cursor-pointer"
            title="拖入传票或证据，自动按案号与当事人关联案件"
          >
            <Inbox className="w-4 h-4" />
            <span>收材料</span>
          </button>
        </div>
      </header>

      {/* 新建诉讼案件弹窗 */}
      {createModalOpen && (
        <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateCase}
            className="w-full max-w-lg modal-panel overflow-hidden rounded-xl bg-white"
          >
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">新建诉讼案件（自动初始化本地 6 大标准目录）</h3>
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
                  className="w-full px-3 py-1.5 rounded-md border border-slate-200 focus:outline-none focus:border-slate-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">案号（可选）</label>
                  <input
                    value={newCaseNum}
                    onChange={(e) => setNewCaseNum(e.target.value)}
                    placeholder="（2026）沪0104民初..."
                    className="w-full px-3 py-1.5 rounded-md border border-slate-200 focus:outline-none focus:border-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">管辖法院</label>
                  <input
                    value={newCourt}
                    onChange={(e) => setNewCourt(e.target.value)}
                    placeholder="上海市徐汇区人民法院"
                    className="w-full px-3 py-1.5 rounded-md border border-slate-200 focus:outline-none focus:border-slate-900"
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
                className="px-4 py-1.5 text-xs font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {creating ? '创建中...' : '创建并初始化目录'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 案件画像编辑弹窗 */}
      {profileModalOpen && editProfile && (
        <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProfile}
            className="w-full max-w-xl modal-panel overflow-hidden rounded-xl bg-white"
          >
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-[#17243a]"><Scale className="h-4 w-4 text-[#a61e3c]" />案件画像（case_profile.json · 自动归档核心依据）</h3>
              <button type="button" onClick={() => setProfileModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs max-h-[75vh] overflow-y-auto thin-scroll">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">案件名称</label>
                  <input
                    value={editProfile.caseName}
                    onChange={(e) => setEditProfile({ ...editProfile, caseName: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">案号</label>
                  <input
                    value={editProfile.caseNumber}
                    onChange={(e) => setEditProfile({ ...editProfile, caseNumber: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">承办人（人工确认，多人用顿号分隔）</label>
                  <input
                    value={editProfile.attorney || ''}
                    onChange={(e) => setEditProfile({ ...editProfile, attorney: e.target.value })}
                    placeholder="未指定承办人"
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">管辖法院</label>
                  <input
                    value={editProfile.court}
                    onChange={(e) => setEditProfile({ ...editProfile, court: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">我方诉讼地位 / 审级</label>
                  <div className="flex gap-2">
                    <select
                      value={editProfile.ourPosition}
                      onChange={(e) => setEditProfile({ ...editProfile, ourPosition: e.target.value as PartyPosition })}
                      className="flex-1 px-2 py-1.5 rounded-md border border-slate-200 bg-white"
                    >
                      <option value="plaintiff">原告</option>
                      <option value="defendant">被告</option>
                      <option value="appellant">上诉人</option>
                      <option value="appellee">被上诉人</option>
                      <option value="third_party">第三人</option>
                    </select>
                    <input
                      value={editProfile.stage}
                      onChange={(e) => setEditProfile({ ...editProfile, stage: e.target.value })}
                      className="w-24 px-2 py-1.5 rounded-md border border-slate-200"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">我方当事人（每行一位，括号写别名）</label>
                  <textarea
                    rows={3}
                    value={ourText}
                    onChange={(e) => setOurText(e.target.value)}
                    placeholder="上海华兴建设工程有限公司 (华兴建工、张经理)"
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">对方当事人（每行一位，括号写别名）</label>
                  <textarea
                    rows={3}
                    value={oppText}
                    onChange={(e) => setOppText(e.target.value)}
                    placeholder="铭远置业发展有限公司 (铭远置业、李总)"
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 font-mono text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="flex items-center justify-between font-medium text-slate-700 mb-1">
                  <span>自动归档置信度阈值（低于此值进入 06_待确认收件箱）</span>
                  <span className="font-mono text-slate-900">{Math.round((editProfile.autoArchiveThreshold ?? 0.85) * 100)}%</span>
                </label>
                <input
                  type="range"
                  min={0.5}
                  max={0.98}
                  step={0.01}
                  value={editProfile.autoArchiveThreshold ?? 0.85}
                  onChange={(e) => setEditProfile({ ...editProfile, autoArchiveThreshold: Number(e.target.value) })}
                  className="w-full accent-slate-900"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">案情核心备注</label>
                <textarea
                  rows={2}
                  value={editProfile.notes || ''}
                  onChange={(e) => setEditProfile({ ...editProfile, notes: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-200"
                />
              </div>
            </div>
            <div className="px-4 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
              <button type="button" onClick={() => setProfileModalOpen(false)} className="px-3 py-1.5 text-xs rounded-md border border-slate-200 bg-white cursor-pointer">
                取消
              </button>
              <button type="submit" disabled={savingProfile} className="px-4 py-1.5 text-xs font-medium rounded-md bg-slate-900 text-white cursor-pointer">
                {savingProfile ? '保存中...' : '保存并同步磁盘'}
              </button>
            </div>
          </form>
        </div>
      )}

      <SettingsModal
        open={settingsModalOpen}
        settings={settings}
        onClose={() => setSettingsModalOpen(false)}
        onUpdated={onSettingsUpdated}
        onNotify={onNotify}
      />

    </>
  );
};
