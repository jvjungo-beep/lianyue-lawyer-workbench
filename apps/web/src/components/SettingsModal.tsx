import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Loader2, X } from 'lucide-react';
import {
  DEEPSEEK_MODEL_PRESETS,
  DEEPSEEK_OFFICIAL_BASE_URL,
  DEFAULT_DEEPSEEK_CONTEXT_WINDOW,
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_DEEPSEEK_REASONING_EFFORT,
  LAW_FIRM_MODEL_PRESETS,
  getDeepSeekModelPreset,
  getLawFirmModelPreset,
  isLawFirmModelProvider,
  type CourtIntakeSettings,
  type DeepSeekReasoningEffort,
  type ModelProviderKind,
  type QwenReasoningEffort,
  type RuntimeSettingsPublic
} from '@litigation/shared';
import { api } from '../api';
import { FolderPickerDialog } from './FolderPickerDialog';
import { LawyerRosterPanel } from './LawyerRosterPanel';
import { CaseDismissalPanel } from './CaseDismissalPanel';
import { ContractReviewCleanupCard } from './ContractReviewCleanupCard';
import { CrossMachineSyncCard } from './CrossMachineSyncCard';
import { WechatAssistantCard } from './WechatAssistantCard';
import { WorkAuthorSettings } from './WorkAuthorSettings';
import { TeamTodoSettings } from './TeamTodoSettings';
import { TeamCollabSettings } from './TeamCollabSettings';

type SettingsSection = 'models' | 'runtime' | 'retainer' | 'author' | 'dismissals' | 'teamTodos' | 'teamCollab';

interface SettingsModalProps {
  open: boolean;
  settings: (RuntimeSettingsPublic & Partial<CourtIntakeSettings>) | null;
  onClose: () => void;
  onUpdated: (settings: RuntimeSettingsPublic & CourtIntakeSettings) => void;
  onOpenTasks?: () => void;
  onTeamTodosChanged?: () => void;
  /** 从团队待办空态进入时直达对应菜单；缺省保持原有模型设置首页。 */
  requestedSection?: 'teamTodos';
  onNotify: (message: string) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, settings, onClose, onUpdated, onOpenTasks, onTeamTodosChanged, requestedSection, onNotify }) => {
  const [section, setSection] = useState<SettingsSection>('models');
  const [saving, setSaving] = useState(false);
  const [chatProvider, setChatProvider] = useState<ModelProviderKind>('deepseek');
  const [chatModel, setChatModel] = useState('');
  const [chatBaseUrl, setChatBaseUrl] = useState('');
  const [chatContextWindow, setChatContextWindow] = useState('262144');
  const [qwenReasoningEffort, setQwenReasoningEffort] = useState<QwenReasoningEffort>('off');
  const [deepseekReasoningEffort, setDeepseekReasoningEffort] = useState<DeepSeekReasoningEffort>(DEFAULT_DEEPSEEK_REASONING_EFFORT);
  const [chatKey, setChatKey] = useState('');
  const [visionProvider, setVisionProvider] = useState<ModelProviderKind>('deepseek');
  const [visionModel, setVisionModel] = useState('');
  const [visionBaseUrl, setVisionBaseUrl] = useState('');
  const [visionKey, setVisionKey] = useState('');
  const [lawFirmKey, setLawFirmKey] = useState('');
  const [allowCloud, setAllowCloud] = useState(true);
  const [mineruKey, setMineruKey] = useState('');
  const [unarchivedFolder, setUnarchivedFolder] = useState('');
  const [stagingPickerOpen, setStagingPickerOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMessage, setTestMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const wasOpenRef = useRef(false);
  const prevRequestedSectionRef = useRef<SettingsModalProps['requestedSection']>(requestedSection);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const justOpened = !wasOpenRef.current;
    const requestedChanged = prevRequestedSectionRef.current !== requestedSection;
    if (!justOpened && !requestedChanged) return;
    wasOpenRef.current = true;
    prevRequestedSectionRef.current = requestedSection;
    setSection(requestedSection || 'models');
    setChatProvider(settings?.chatProvider || 'law-firm-extranet');
    setChatModel(settings?.chatModel || 'hy4.1-flash');
    setChatBaseUrl(settings?.chatBaseUrl || 'https://47.107.140.75:9443/v1');
    setChatContextWindow(String(settings?.chatContextWindow || 262144));
    setQwenReasoningEffort(settings?.qwenReasoningEffort || 'off');
    setDeepseekReasoningEffort(settings?.deepseekReasoningEffort || DEFAULT_DEEPSEEK_REASONING_EFFORT);
    setVisionProvider(settings?.visionProvider || 'law-firm-extranet');
    setVisionModel(settings?.visionModel || 'hy4.1-flash');
    setVisionBaseUrl(settings?.visionBaseUrl || 'https://47.107.140.75:9443/v1');
    setAllowCloud(settings?.allowCloudModels ?? true);
    setUnarchivedFolder(settings?.unarchivedFolderPath || '');
    setChatKey('');
    setVisionKey('');
    setLawFirmKey('');
    setMineruKey('');
    setTestMessage(null);
  }, [open, settings, requestedSection]);

  if (!open) return null;

  const selectChatProvider = (provider: ModelProviderKind) => {
    setChatProvider(provider);
    const preset = getLawFirmModelPreset(provider);
    if (preset) {
      setChatModel(preset.model);
      setChatBaseUrl(preset.openAIBaseUrl);
      setChatContextWindow(String(preset.contextWindowTokens));
      return;
    }
    if (provider === 'deepseek') {
      const keepDeepSeek = settings?.chatProvider === 'deepseek';
      setChatModel(keepDeepSeek && settings?.chatModel ? settings.chatModel : DEFAULT_DEEPSEEK_MODEL);
      setChatBaseUrl(keepDeepSeek && settings?.chatBaseUrl ? settings.chatBaseUrl : DEEPSEEK_OFFICIAL_BASE_URL);
      setChatContextWindow(String(keepDeepSeek && settings?.chatContextWindow ? settings.chatContextWindow : DEFAULT_DEEPSEEK_CONTEXT_WINDOW));
      return;
    }
    if (isLawFirmModelProvider(chatProvider) || LAW_FIRM_MODEL_PRESETS.some((p) => p.openAIBaseUrl === chatBaseUrl)) {
      setChatModel(settings?.chatProvider === 'openai-compatible' ? settings.chatModel : '');
      setChatBaseUrl(settings?.chatProvider === 'openai-compatible' ? settings.chatBaseUrl : '');
    }
  };

  const selectVisionProvider = (provider: ModelProviderKind) => {
    setVisionProvider(provider);
    const preset = getLawFirmModelPreset(provider);
    if (preset) {
      setVisionModel(preset.model);
      setVisionBaseUrl(preset.openAIBaseUrl);
      return;
    }
    if (provider === 'deepseek') {
      setVisionModel(settings?.visionProvider === 'deepseek' && settings.visionModel ? settings.visionModel : DEFAULT_DEEPSEEK_MODEL);
      setVisionBaseUrl(settings?.visionProvider === 'deepseek' && settings.visionBaseUrl ? settings.visionBaseUrl : DEEPSEEK_OFFICIAL_BASE_URL);
      return;
    }
    if (isLawFirmModelProvider(visionProvider) || LAW_FIRM_MODEL_PRESETS.some((p) => p.openAIBaseUrl === visionBaseUrl)) {
      setVisionModel(settings?.visionProvider === 'openai-compatible' ? settings.visionModel : '');
      setVisionBaseUrl(settings?.visionProvider === 'openai-compatible' ? settings.visionBaseUrl : '');
    }
  };

  const selectDeepSeekModel = (value: string) => {
    if (value === '__custom__') {
      setChatModel('');
      return;
    }
    setChatModel(value);
    const preset = getDeepSeekModelPreset(value);
    if (preset) setChatContextWindow(String(preset.contextWindowTokens));
  };

  const save = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSaving(true);
    try {
      const updated = await api.updateSettings({
        chatProvider,
        chatModel,
        chatBaseUrl,
        chatContextWindow: Math.floor(Number(chatContextWindow)) || undefined,
        qwenReasoningEffort,
        deepseekReasoningEffort,
        chatApiKey: chatKey || undefined,
        visionProvider,
        visionModel,
        visionBaseUrl,
        visionApiKey: visionKey || undefined,
        lawFirmApiKey: lawFirmKey || undefined,
        allowCloudModels: allowCloud,
        mineruApiKey: mineruKey || undefined,
        unarchivedFolderPath: unarchivedFolder.trim()
      });
      onUpdated(updated);
      const savedLawFirmKey = lawFirmKey.trim();
      setChatKey('');
      setVisionKey('');
      setLawFirmKey('');
      setMineruKey('');
      if (savedLawFirmKey.length >= 32) {
        try {
          const existingCollab = await api.getCollabConfig();
          const bound = await api.saveCollabConfig({
            baseUrl: existingCollab.baseUrl || 'https://47.107.140.75:10443',
            workspaceId: existingCollab.workspaceId || 'lianyue-pilot',
            token: savedLawFirmKey
          });
          onNotify(`设置已保存；已用同一 Key 自动绑定云端协作身份：${bound.member.displayName}（${bound.member.role}）`);
        } catch (collabErr) {
          onNotify(`模型与 OCR 设置已保存；云端协作未自动绑定（${collabErr instanceof Error ? collabErr.message : String(collabErr)}）`);
        }
      } else {
        onNotify('设置已保存；后续任务将使用新的模型与隐私策略');
      }
    } catch (err) {
      onNotify(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const testMineru = async () => {
    setTesting(true);
    setTestMessage(null);
    try {
      if (mineruKey.trim()) {
        const updated = await api.updateSettings({ mineruApiKey: mineruKey.trim() });
        onUpdated(updated);
        setMineruKey('');
      }
      const result = await api.testMineru();
      setTestMessage({ ok: result.ok, text: result.message });
    } catch (err) {
      setTestMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  const menu = [
    { key: 'author', label: '我的署名', hint: '工作日志登记身份' },
    { key: 'teamTodos', label: '团队待办', hint: '目录、记录人与微信绑定' },
    { key: 'teamCollab', label: '云端协作', hint: '阿里云地址与个人 Key' },
    { key: 'models', label: '模型与密钥', hint: 'API Key、模型与隐私' },
    { key: 'retainer', label: '委托手续档案', hint: '律师名册与常用信息' },
    { key: 'dismissals', label: '已排除目录', hint: '移出平台的目录与恢复' },
    { key: 'runtime', label: '本机环境', hint: '存储、微信助理与后台记录' }
  ] as const;
  const chatUsesDeepSeek = chatProvider === 'deepseek';
  const showLawFirmSettings = isLawFirmModelProvider(chatProvider) || isLawFirmModelProvider(visionProvider);
  const showChatKeyInput = !isLawFirmModelProvider(chatProvider);
  const primaryKeyConfigured = isLawFirmModelProvider(chatProvider)
    ? Boolean(settings?.hasLawFirmKey)
    : Boolean(settings?.hasChatKey);
  const selectedDeepSeekPreset = getDeepSeekModelPreset(chatModel);
  const isCustomDeepSeekModel = chatUsesDeepSeek && !selectedDeepSeekPreset;

  const resetOcrToInherited = async () => {
    setSaving(true);
    try {
      const updated = await api.updateSettings({ mineruApiKey: '' });
      onUpdated(updated);
      setMineruKey('');
      onNotify('已恢复自动沿用大模型 API Key');
    } catch (err) {
      onNotify(`重置失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl h-[82vh] rounded-xl bg-white border border-slate-200 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between shrink-0">
          <div><h3 className="text-sm font-semibold text-slate-900">工作台设置</h3><p className="text-[11px] text-slate-500 mt-0.5">模型与隐私作为设置页的独立二级菜单</p></div>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex-1 flex min-h-0">
          <aside className="w-48 shrink-0 border-r border-slate-200 bg-stone-50 p-2 space-y-1">
            {menu.map((item) => (
              <button key={item.key} type="button" onClick={() => setSection(item.key)} aria-current={section === item.key ? 'page' : undefined} className={`w-full rounded-lg border px-3 py-2.5 text-left cursor-pointer ${section === item.key ? 'border-[#e7c9d2] bg-[#f9edf0] text-[#9f1e3a]' : 'border-transparent text-slate-600 hover:bg-slate-100'}`}>
                <div className="text-xs font-medium">{item.label}</div>
                <div className={`mt-0.5 text-[10px] ${section === item.key ? 'text-[#a45b6d]' : 'text-slate-400'}`}>{item.hint}</div>
              </button>
            ))}
          </aside>
          <div className="flex-1 overflow-y-auto thin-scroll p-5 text-xs space-y-4">
            {section === 'models' && (
              <>
                <section className="rounded-xl border-2 border-[#e3bac4] bg-[#fdf5f7] p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#b42343] text-white">
                        <KeyRound className="h-4 w-4" />
                      </span>
                      <div>
                        <h4 className="font-semibold text-[#17243a]">第一步：填写 API Key</h4>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          {chatUsesDeepSeek
                            ? '填入 DeepSeek 官方 API Key 即可使用，默认调用官方接口 https://api.deepseek.com；Key 只保存在本机私有设置。'
                            : showLawFirmSettings
                              ? '填好后自动同时用于千问文本、图片视觉、扫描件 OCR 与阿里云协作日志鉴权，无需多处重复填写。'
                              : '填好大模型 Key 后，视觉模型与扫描件 OCR 默认自动沿用此 Key；如需单独指定可再覆盖。'}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        primaryKeyConfigured
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {primaryKeyConfigured ? '已配置' : '待填写'}
                    </span>
                  </div>

                  {showChatKeyInput && (
                    <label className="block">
                      <span className="font-medium text-slate-800">{chatUsesDeepSeek ? 'DeepSeek API Key' : '大模型 API Key（本地模型可留空）'}</span>
                      <input
                        type="password"
                        value={chatKey}
                        onChange={(e) => setChatKey(e.target.value)}
                        placeholder={
                          chatUsesDeepSeek
                            ? (settings?.hasChatKey ? '已保存大模型 Key（若此前用于其他模型请填新 DeepSeek Key 覆盖）' : '请粘贴 DeepSeek 官方 API Key（sk-...）')
                            : (settings?.hasChatKey ? '已保存（默认同步沿用于视觉与扫描件 OCR），输入新值覆盖' : '请在此粘贴你的大模型 API Key')
                        }
                        autoComplete="off"
                        className="mt-1.5 w-full rounded-md border border-[#d7b4be] bg-white px-3 py-2.5 font-mono text-xs text-slate-900 focus:border-[#b42343] focus:outline-none"
                      />
                      {chatUsesDeepSeek && (
                        <span className="mt-1 block text-[11px] leading-5 text-slate-500">仅用于 DeepSeek 文本模型；未单独配置 OCR Key 时，视觉与扫描件 OCR 默认沿用此 Key。</span>
                      )}
                    </label>
                  )}
                  {showLawFirmSettings && (
                    <label className="block">
                      <span className="font-medium text-slate-800">{isLawFirmModelProvider(chatProvider) ? '大模型 / 视觉 / OCR 统一 API Key' : '律所模型 / OCR 统一 API Key'}</span>
                      <input
                        type="password"
                        value={lawFirmKey}
                        onChange={(e) => setLawFirmKey(e.target.value)}
                        placeholder={
                          settings?.hasLawFirmKey
                            ? '已保存（同步用于千问文本、图片识别与 OCR），输入新值覆盖'
                            : '请在此粘贴你的个人 API Key'
                        }
                        autoComplete="off"
                        className="mt-1.5 w-full rounded-md border border-[#d7b4be] bg-white px-3 py-2.5 font-mono text-xs text-slate-900 focus:border-[#b42343] focus:outline-none"
                      />
                    </label>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>
                      当前扫描件 OCR 密钥状态：
                      {settings?.hasSeparateMineruKey
                        ? '已单独配置 OCR Key（优先级高于大模型 Key）'
                        : settings?.hasMineruKey
                          ? '自动沿用上方大模型 Key'
                          : '待填写（填写上方 Key 即自动生效）'}
                    </span>
                  </div>
                </section>

                <section className="rounded-lg border border-slate-200 p-4 space-y-3">
                  <div><h4 className="font-semibold text-slate-900">文本与推理模型</h4><p className="text-[11px] text-slate-500 mt-1">用于案卷分析、归档分类和工具调用。所有提供商统一由 DeepSeek Harness 内核调度；上下文窗口用于内核按真实容量自动压缩早期对话。</p></div>
                  <div className="grid grid-cols-2 gap-3">
                    <label>提供商<select value={chatProvider} onChange={(e) => selectChatProvider(e.target.value as ModelProviderKind)} className="mt-1 w-full p-2 rounded border border-slate-200 bg-white"><option value="deepseek">DeepSeek（官方 API）</option><option value="openai-compatible">OpenAI 兼容／本地模型</option>{LAW_FIRM_MODEL_PRESETS.map((preset) => <option key={preset.provider} value={preset.provider}>{preset.label}</option>)}</select></label>
                    {chatUsesDeepSeek ? (
                      <label>DeepSeek 模型<select aria-label="DeepSeek 模型" value={selectedDeepSeekPreset ? chatModel : '__custom__'} onChange={(e) => selectDeepSeekModel(e.target.value)} className="mt-1 w-full p-2 rounded border border-slate-200 bg-white font-mono">{DEEPSEEK_MODEL_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}（{preset.id}）</option>)}<option value="__custom__">自定义模型…</option></select></label>
                    ) : (
                      <label>模型名称<input value={chatModel} onChange={(e) => setChatModel(e.target.value)} className="mt-1 w-full p-2 rounded border border-slate-200 font-mono" /></label>
                    )}
                    {isCustomDeepSeekModel && (
                      <label className="col-span-2">自定义模型 ID<input value={chatModel} onChange={(e) => setChatModel(e.target.value)} placeholder="例如 deepseek-flash" className="mt-1 w-full p-2 rounded border border-slate-200 font-mono" /></label>
                    )}
                    <label>上下文窗口（tokens）<input value={chatContextWindow} onChange={(e) => setChatContextWindow(e.target.value)} inputMode="numeric" placeholder={chatUsesDeepSeek ? '1000000' : '262144'} className="mt-1 w-full p-2 rounded border border-slate-200 font-mono" /></label>
                    <label>{chatUsesDeepSeek ? '接口地址（默认官方 API）' : 'OpenAI 接口地址'}<input value={chatBaseUrl} onChange={(e) => setChatBaseUrl(e.target.value)} placeholder={chatUsesDeepSeek ? DEEPSEEK_OFFICIAL_BASE_URL : 'http://127.0.0.1:11434/v1'} className="mt-1 w-full p-2 rounded border border-slate-200 font-mono" /></label>
                  </div>
                  {chatUsesDeepSeek && (
                    <p className="text-[11px] leading-5 text-slate-500">
                      默认调用 DeepSeek 官方 API（<span className="font-mono">{DEEPSEEK_OFFICIAL_BASE_URL}</span>）；可选 <span className="font-mono">deepseek-flash</span>（默认，快速）或 <span className="font-mono">deepseek-v4-pro</span>（旗舰），上下文 1,000,000 tokens。仅使用官方接口时地址无需修改。
                    </p>
                  )}
                </section>
                {chatUsesDeepSeek && (
                  <section className="rounded-lg border border-slate-200 bg-stone-50 p-4 space-y-3">
                    <div><h4 className="font-semibold text-slate-900">DeepSeek 思考等级</h4><p className="text-[11px] leading-5 text-slate-500 mt-1">DeepSeek 官方模型支持关闭、低、高、最高四档思考强度；同时作用于直连调用与 dsh 办案内核、工作流和微信主 Agent。切换后后续任务自动使用新档位。</p></div>
                    <label className="block rounded-md border border-slate-200 bg-white p-3">
                      <span className="font-medium text-slate-800">思考等级</span>
                      <select aria-label="DeepSeek 思考档位" value={deepseekReasoningEffort} onChange={(e) => setDeepseekReasoningEffort(e.target.value as DeepSeekReasoningEffort)} className="mt-1.5 w-full rounded border border-slate-200 bg-white p-2 text-xs">
                        <option value="off">关闭思考（默认，响应更快）</option>
                        <option value="low">低（轻量思考）</option>
                        <option value="high">高（DeepSeek 官方默认强度）</option>
                        <option value="max">最高（深度思考，较慢）</option>
                      </select>
                      <span className="mt-1.5 block text-[11px] leading-5 text-slate-500">请求时映射为 DeepSeek 官方 <span className="font-mono">reasoning_effort</span>：关闭= none，低= low，高= high，最高= max。复杂案卷推理或文书撰写建议选择「高」或「最高」。</span>
                    </label>
                  </section>
                )}
                <section className="rounded-lg border border-slate-200 p-4 space-y-3">
                  <div><h4 className="font-semibold text-slate-900">视觉识别模型</h4><p className="text-[11px] text-slate-500 mt-1">用于扫描 PDF 前两页快速归档、微信截图和图片材料。图片以实际内容发送。</p></div>
                  <div className="grid grid-cols-2 gap-3">
                    <label>提供商<select value={visionProvider} onChange={(e) => selectVisionProvider(e.target.value as ModelProviderKind)} className="mt-1 w-full p-2 rounded border border-slate-200 bg-white"><option value="deepseek">DeepSeek 视觉</option><option value="openai-compatible">本地／千问兼容视觉</option>{LAW_FIRM_MODEL_PRESETS.map((preset) => <option key={preset.provider} value={preset.provider}>{preset.label}</option>)}</select></label>
                    <label>模型名称<input value={visionModel} onChange={(e) => setVisionModel(e.target.value)} placeholder="填写实际视觉模型 ID" className="mt-1 w-full p-2 rounded border border-slate-200 font-mono" /></label>
                    <label className="col-span-2">OpenAI 接口地址<input value={visionBaseUrl} onChange={(e) => setVisionBaseUrl(e.target.value)} placeholder="本地视觉地址或千问兼容接口" className="mt-1 w-full p-2 rounded border border-slate-200 font-mono" /></label>
                    {!isLawFirmModelProvider(visionProvider) && <label className="col-span-2">单独视觉 API Key（可选，留空自动沿用上方大模型 Key）<input type="password" value={visionKey} onChange={(e) => setVisionKey(e.target.value)} placeholder={settings?.hasVisionKey ? '已就绪（留空沿用大模型 Key），输入新值覆盖' : '留空将沿用上方大模型 Key'} className="mt-1 w-full p-2 rounded border border-slate-200 font-mono" /></label>}
                  </div>
                </section>
                {showLawFirmSettings && (
                  <section className="rounded-lg border border-slate-200 bg-stone-50 p-4 space-y-3">
                    <div><h4 className="font-semibold text-slate-900">律所模型思考与接口</h4><p className="text-[11px] leading-5 text-slate-500 mt-1">上下文 262144 tokens，最大输出 16384 tokens。思考开关同时作用于直连、视觉识别及 dsh 网页办案、工作流和微信主 Agent；不同人员请勿共享 Key。</p></div>
                    <label className="block rounded-md border border-slate-200 bg-white p-3">
                      <span className="font-medium text-slate-800">思考档位</span>
                      <select aria-label="模型思考档位" value={qwenReasoningEffort} onChange={(e) => setQwenReasoningEffort(e.target.value as QwenReasoningEffort)} className="mt-1.5 w-full rounded border border-slate-200 bg-white p-2 text-xs">
                        <option value="off">关闭思考（HY4.1 flash 默认，推荐）</option>
                        <option value="low">低（日常事务）</option>
                        <option value="medium">中（多步核对）</option>
                        <option value="high">高（深度思考，较慢）</option>
                      </select>
                      <span className="mt-1.5 block text-[11px] leading-5 text-slate-500">HY4.1 flash 默认关闭思考（no_think），响应更快；复杂任务可临时切到高档开启深度思考。切换后，后续 dsh 任务自动使用新档位。</span>
                    </label>
                    <div className="space-y-2 text-[11px] text-slate-600">
                      {LAW_FIRM_MODEL_PRESETS.map((preset) => (
                        <div key={preset.provider} className="rounded border border-slate-200 bg-white p-2.5 space-y-1">
                          <div className="font-medium text-slate-800">{preset.label} · <span className="font-mono">{preset.model}</span></div>
                          <div className="font-mono break-all">OpenAI：{preset.openAIBaseUrl}</div>
                          <div className="font-mono break-all">Anthropic SDK：{preset.anthropicBaseUrl}</div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                <label className="rounded-lg border border-amber-200 bg-amber-50 p-4 flex items-start gap-3 cursor-pointer">
                  <input type="checkbox" checked={allowCloud} onChange={(e) => setAllowCloud(e.target.checked)} className="mt-0.5 accent-[#b42343]" />
                  <span><span className="font-semibold text-slate-900">允许云端模型与远程 OCR</span><span className="block text-[11px] text-slate-600 mt-1">关闭后，云端文本、视觉和远程 OCR 调用都会被服务端阻止。请同时把文本和视觉接口切换为本地或内网地址。</span></span>
                </label>

                <details className="rounded-lg border border-slate-200 bg-stone-50 p-4 text-xs">
                  <summary className="cursor-pointer font-semibold text-slate-800">
                    高级：独立扫描件 OCR 配置（PRO 4000 当前模型，默认自动沿用大模型 Key）
                  </summary>
                  <div className="mt-3 space-y-3">
                    <p className="text-[11px] text-slate-600">仅用于需要全文高精度 OCR 时（收件归档默认已用视觉模型识读扫描件前两页）。</p>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px]">
                      <span className={settings?.hasMineruKey ? 'text-emerald-800 font-medium' : 'text-amber-800'}>
                        {settings?.hasSeparateMineruKey
                          ? '当前使用独立 OCR Key（不随大模型 Key 变动）'
                          : settings?.hasMineruKey
                            ? '当前自动沿用大模型 API Key（无需单独填写）'
                            : '尚未填写 Key：请先在上方填写大模型 Key，或在此单独填写'}
                      </span>
                      {settings?.hasSeparateMineruKey && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void resetOcrToInherited()}
                          className="text-blue-700 hover:underline cursor-pointer"
                        >
                          恢复沿用大模型 Key
                        </button>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 break-all">{settings?.mineruMcpUrl}</div>
                    <label className="block">
                      单独配置 OCR Key（可选，留空自动沿用大模型 Key）
                      <input
                        type="password"
                        value={mineruKey}
                        onChange={(e) => setMineruKey(e.target.value)}
                        placeholder={settings?.hasSeparateMineruKey ? '已单独配置，输入新值覆盖' : '留空将自动沿用大模型 API Key'}
                        className="mt-1 w-full p-2 rounded border border-slate-200 bg-white font-mono"
                      />
                    </label>
                    <div className="flex items-center gap-3">
                      <button type="button" disabled={testing} onClick={() => void testMineru()} className="px-3 py-2 rounded border border-slate-300 bg-white font-medium flex items-center gap-1.5 cursor-pointer">{testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}测试连通性</button>
                      {testMessage && <span className={`flex items-center gap-1 text-[11px] ${testMessage.ok ? 'text-emerald-700' : 'text-rose-700'}`}>{testMessage.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}{testMessage.text}</span>}
                    </div>
                  </div>
                </details>
              </>
            )}

            {section === 'author' && (
              <WorkAuthorSettings onNotify={onNotify} />
            )}

            {section === 'teamTodos' && (
              <TeamTodoSettings onNotify={onNotify} onChanged={onTeamTodosChanged} />
            )}

            {section === 'retainer' && (
              <LawyerRosterPanel onNotify={onNotify} />
            )}

            {section === 'dismissals' && (
              <CaseDismissalPanel onNotify={onNotify} />
            )}

            {section === 'teamCollab' && (
              <TeamCollabSettings onNotify={onNotify} />
            )}

            {section === 'runtime' && (
              <>
                <WechatAssistantCard onNotify={onNotify} />
                <CrossMachineSyncCard onNotify={onNotify} />
                <ContractReviewCleanupCard onNotify={onNotify} />
                <section className="rounded-lg border border-slate-200 bg-stone-50 p-4 space-y-3 text-[11px] text-slate-600">
                  <h4 className="font-semibold text-slate-900 text-xs">本机存储与办公组件</h4>
                  <div>案卷存储：<span className="font-mono text-slate-800">{settings?.caseStorageRoot}</span></div>
                  <div>
                    <label className="block font-medium text-slate-700" htmlFor="unarchived-folder">暂未归档暂存目录</label>
                    <div className="mt-1.5 flex gap-2">
                      <input
                        id="unarchived-folder"
                        value={unarchivedFolder}
                        onChange={(event) => setUnarchivedFolder(event.target.value)}
                        placeholder={settings?.unarchivedFolderPath || '留空使用默认：案卷根目录/.intake_staging/暂未归档'}
                        className="field-control min-w-0 flex-1 px-2.5 py-1.5 font-mono text-[11px]"
                      />
                      <button type="button" onClick={() => setStagingPickerOpen(true)} className="btn-secondary shrink-0 px-3 text-xs cursor-pointer">选择目录</button>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-5 text-slate-400">
                      法院短信下载的文书在确认归档前暂存在这里。留空使用默认隐藏目录；该目录会自动排除在案件扫描之外。
                    </p>
                  </div>
                  <div>WPS Office：{settings?.hasWpsOffice ? '已就绪' : '未检测到'}</div>
                  <div>LibreOffice：{settings?.hasLibreOffice ? '已就绪，可建立 Word 固定版式页码' : '未检测到；Word 将使用结构定位'}</div>
                </section>
                {onOpenTasks && (
                  <section className="rounded-lg border border-slate-200 p-4 flex items-center justify-between gap-3">
                    <div>
                      <h4 className="font-semibold text-slate-900">后台 AI 运行记录</h4>
                      <p className="text-[11px] text-slate-500 mt-0.5">查看历史 AI 对话与解析任务的模型、耗时及结果摘要。</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTasks();
                      }}
                      className="btn-secondary shrink-0 px-3 py-1.5 text-xs cursor-pointer"
                    >
                      查看任务记录
                    </button>
                  </section>
                )}
              </>
            )}
          </div>
        </div>
        <div className="px-4 py-3 bg-stone-50 border-t border-slate-100 flex justify-end gap-2 shrink-0">
          <button type="button" onClick={onClose} className="px-4 py-1.5 rounded border border-slate-200 bg-white cursor-pointer">关闭</button>
          {(section === 'models' || section === 'runtime') && (
            <button type="button" onClick={() => void save()} disabled={saving} className="brand-primary px-4 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50">{saving ? '保存中…' : '保存设置'}</button>
          )}
        </div>
      </div>
      <FolderPickerDialog
        open={stagingPickerOpen}
        mode="single"
        initialPath={unarchivedFolder || settings?.unarchivedFolderPath || settings?.caseStorageRoot || ''}
        title="选择或新建「暂未归档」暂存目录"
        subtitle="法院文书在确认归档前暂存于此；该目录会自动排除在案件扫描之外"
        footerHint="当前显示的文件夹将作为法院文书暂存目录"
        onClose={() => setStagingPickerOpen(false)}
        onConfirm={(paths) => {
          if (paths[0]) setUnarchivedFolder(paths[0]);
          setStagingPickerOpen(false);
        }}
      />
    </div>
  );
};
