import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CaseDocument,
  CaseProfile,
  CaseSummary,
  ChatMessageRecord,
  RuntimeSettingsPublic,
  IncrementalScanStatus,
  SkillInfo
} from '@litigation/shared';
import { api, type LedgerStatus } from './api';
import { LedgerOnboarding } from './components/LedgerOnboarding';
import { TopBar } from './components/TopBar';
import { FolderTree } from './components/FolderTree';
import { ChatWorkspace } from './components/ChatWorkspace';
import { PreviewPane } from './components/PreviewPane';
import { GlobalIntakeModal } from './components/GlobalIntakeModal';
import { LocalScanModal } from './components/LocalScanModal';
import { TodayDashboard } from './components/TodayDashboard';
import { CaseIntakeWizard } from './components/CaseIntakeWizard';
import { TaskCenter } from './components/TaskCenter';
import { DeadlinesPanel } from './components/DeadlinesPanel';
import { CaseInfoPanel } from './components/CaseInfoPanel';
import { CaseLogPanel } from './components/CaseLogPanel';
import { CaseCommandBar } from './components/CaseCommandBar';
import { CaseNameHeader } from './components/CaseNameHeader';
import {
  resolveDroppedFileRefs,
  sameExternalRef,
  formatExternalRefs,
  type ExternalFileRef
} from './externalFileRefs';

export const App: React.FC = () => {
  const [viewMode, setViewMode] = useState<'today' | 'overview' | 'case' | 'tasks'>('today');
  const [caseTab, setCaseTab] = useState<'assistant' | 'deadlines' | 'info' | 'logs'>('info');
  const [focusDeadlineId, setFocusDeadlineId] = useState<string>();
  const [deadlineCommandRequest, setDeadlineCommandRequest] = useState<{ text: string; nonce: number }>();
  const [settings, setSettings] = useState<RuntimeSettingsPublic | null>(null);
  const [ledgerStatus, setLedgerStatus] = useState<LedgerStatus | null>(null);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [currentCaseId, setCurrentCaseId] = useState<string | null>(null);
  const [currentProfile, setCurrentProfile] = useState<CaseProfile | null>(null);
  const [currentRootPath, setCurrentRootPath] = useState<string>('');
  const [documents, setDocuments] = useState<CaseDocument[]>([]);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [activeSkillId, setActiveSkillId] = useState<string>('case-qa');

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState<number>(1);
  const [highlightToken, setHighlightToken] = useState<number>(0);
  const [showPreview, setShowPreview] = useState<boolean>(false);
  const [modifiedDocId, setModifiedDocId] = useState<string | null>(null);

  const [createModalSignal, setCreateModalSignal] = useState(0);
  const [intakeWizardOpen, setIntakeWizardOpen] = useState(false);
  const [intakeCaseId, setIntakeCaseId] = useState<string | null>(null);
  const [intakeWizardSession, setIntakeWizardSession] = useState(0);
  const [settingsModalSignal, setSettingsModalSignal] = useState(0);
  const [localScanOpen, setLocalScanOpen] = useState(false);
  const [localScanMode, setLocalScanMode] = useState<'manual' | 'incremental'>('manual');
  const [incrementalStatus, setIncrementalStatus] = useState<IncrementalScanStatus | null>(null);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [intakePreset, setIntakePreset] = useState<{
    mode: 'auto' | 'manual';
    manualCaseId?: string;
    initialFiles?: File[];
  }>({ mode: 'auto' });

  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadStatusText, setUploadStatusText] = useState<string>('');
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [streamingText, setStreamingText] = useState<string>('');
  const [streamingStatus, setStreamingStatus] = useState<string>('');
  const [streamingTools, setStreamingTools] = useState<Array<{ name: string; status: string; summary?: string }>>([]);
  const [toast, setToast] = useState<string | null>(null);

  // Files dropped into the dialog are references only: they never touch the
  // case folder, the parser or the ledger until the lawyer sends a command.
  const [externalRefs, setExternalRefs] = useState<ExternalFileRef[]>([]);
  const externalRefsRef = useRef<ExternalFileRef[]>([]);
  const setExternalRefsSynced = (next: ExternalFileRef[]) => {
    externalRefsRef.current = next;
    setExternalRefs(next);
  };
  const addExternalRefs = (files: File[], transfer: DataTransfer) => {
    const incoming = resolveDroppedFileRefs(files, transfer);
    if (!incoming.length) return;
    const merged = [
      ...externalRefsRef.current,
      ...incoming.filter((ref) => !externalRefsRef.current.some((existing) => sameExternalRef(existing, ref)))
    ];
    setExternalRefsSynced(merged);
    notify(`已引用 ${incoming.length} 个外部文件（未加入案卷、未解析）`);
  };
  const removeExternalRef = (id: string) => {
    setExternalRefsSynced(externalRefsRef.current.filter((ref) => ref.id !== id));
  };

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3400);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshCasesList = useCallback(async () => {
    const res = await api.listCases();
    setCases(res.cases);
    return res.cases;
  }, []);

  const loadCaseDetail = useCallback(
    async (
      caseId: string,
      options?: { deadlineId?: string; focusDocId?: string; focusInbox?: boolean; tab?: 'assistant' | 'deadlines' | 'info' | 'logs' }
    ) => {
      const [detail, chat] = await Promise.all([api.getCase(caseId), api.listMessages(caseId)]);
      setDeadlineCommandRequest(undefined);
      setFocusDeadlineId(options?.deadlineId);
      setCurrentCaseId(caseId);
      setCurrentProfile(detail.profile);
      setCurrentRootPath(detail.rootPath);
      setDocuments(detail.documents);
      setMessages(chat.messages);
      setModifiedDocId(null);
      setViewMode('case');
      setCaseTab(options?.tab || (options?.focusDocId || options?.focusInbox ? 'assistant' : 'info'));
      const inboxDoc = options?.focusInbox
        ? detail.documents.find((doc) => doc.folderPath.startsWith('06_') || doc.needsReview)
        : undefined;
      if (inboxDoc) {
        setSelectedDocId(inboxDoc.id);
      } else if (options?.focusDocId && detail.documents.some((d) => d.id === options.focusDocId)) {
        setSelectedDocId(options.focusDocId);
      } else {
        setSelectedDocId((prev) =>
          detail.documents.some((d) => d.id === prev) ? prev : detail.documents[0]?.id || null
        );
      }
      setPreviewPage(1);
      setShowPreview(Boolean(inboxDoc || (options?.focusDocId && detail.documents.some((doc) => doc.id === options.focusDocId))));
    },
    []
  );

  useEffect(() => {
    if (viewMode !== 'case' || !currentCaseId) return;
    const timer = window.setTimeout(() => {
      const section = document.getElementById(`case-${caseTab}`);
      if (section instanceof HTMLDetailsElement) section.open = true;
      section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [caseTab, currentCaseId, viewMode]);

  // Initial load: land on Overview page (so user sees all cases & global intake immediately)
  useEffect(() => {
    Promise.all([api.getSettings(), api.listSkills(), refreshCasesList(), api.getLedgerStatus()])
      .then(([s, sk, , ledger]) => {
        setSettings(s);
        setSkills(sk.skills);
        setLedgerStatus(ledger);
      })
      .catch((err) => notify(`初始化加载失败：${err instanceof Error ? err.message : String(err)}`));
  }, [refreshCasesList, notify]);

  // Poll lightweight scan metadata only; no directory traversal or model calls from the browser.
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const status = await api.getIncrementalScanStatus();
        if (active) setIncrementalStatus(status);
      } catch { /* server may be restarting; retain the last known status */ }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  // Subscribe to real-time SSE events for the active case
  useEffect(() => {
    if (!currentCaseId || viewMode !== 'case') return;
    const es = new EventSource(`/api/cases/${encodeURIComponent(currentCaseId)}/events`);
    es.addEventListener('case_update', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          type: string;
          docId?: string;
          message?: string;
          fileName?: string;
        };
        if (data.type === 'parse_progress' && data.message) {
          setUploadStatusText(`${data.fileName || ''}：${data.message}`);
        } else if (data.type === 'file_modified_externally' && data.docId) {
          setModifiedDocId(data.docId);
          notify(`检测到本地外部修改：${data.fileName}`);
        } else if (['doc_moved', 'doc_deleted', 'doc_created', 'batch_uploaded'].includes(data.type)) {
          api.listDocuments(currentCaseId).then((r) => setDocuments(r.documents)).catch(() => {});
          refreshCasesList().catch(() => {});
        }
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [currentCaseId, viewMode, refreshCasesList, notify]);

  const selectedDoc = useMemo(
    () => documents.find((d) => d.id === selectedDocId) || null,
    [documents, selectedDocId]
  );

  const handleUploadFiles = async (
    files: File[],
    opts: { autoApply: boolean; forceMineru: boolean; targetFolderPath?: string }
  ) => {
    if (!currentCaseId) return;
    setUploading(true);
    setUploadStatusText(
      opts.targetFolderPath
        ? `正在将 ${files.length} 份材料直接解析存入「${opts.targetFolderPath}」...`
        : `正在接入 ${files.length} 份材料并进行解析与归档...`
    );
    try {
      const res = await api.uploadFiles(currentCaseId, files, opts);
      const [docsRes, msgRes] = await Promise.all([
        api.listDocuments(currentCaseId),
        api.listMessages(currentCaseId),
        refreshCasesList()
      ]);
      setDocuments(docsRes.documents);
      setMessages(msgRes.messages);
      if (res.proposals[0]?.docId) {
        setSelectedDocId(res.proposals[0].docId);
        setPreviewPage(1);
        setShowPreview(true);
      }
      notify(
        opts.targetFolderPath
          ? `已将 ${res.proposals.length} 份材料直接归档至指定目录`
          : `完成 ${res.proposals.length} 份材料解析与归档`
      );
    } catch (err) {
      notify(`上传解析失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploading(false);
      setUploadStatusText('');
    }
  };

  const handleConfirmProposal = async (
    messageId: string,
    docId: string,
    targetFolderPath: string,
    newFileName: string
  ) => {
    if (!currentCaseId) return;
    try {
      await api.confirmArchiveProposal(currentCaseId, {
        messageId,
        docId,
        targetFolderPath,
        newFileName
      });
      const [docsRes, msgRes] = await Promise.all([
        api.listDocuments(currentCaseId),
        api.listMessages(currentCaseId),
        refreshCasesList()
      ]);
      setDocuments(docsRes.documents);
      setMessages(msgRes.messages);
      notify('已归档并同步写入本地案件目录');
    } catch (err) {
      notify(`归档确认失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRevertBatch = async (batchId: string, messageId: string) => {
    if (!currentCaseId) return;
    try {
      const res = await api.revertArchiveBatch(currentCaseId, batchId, messageId);
      const [docsRes, msgRes] = await Promise.all([
        api.listDocuments(currentCaseId),
        api.listMessages(currentCaseId),
        refreshCasesList()
      ]);
      setDocuments(docsRes.documents);
      setMessages(msgRes.messages);
      notify(`已撤销 ${res.revertedCount} 份材料的自动归档并退回待确认收件箱`);
    } catch (err) {
      notify(`撤销失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Full rollback of an ingest batch: move the copied files to the on-disk
  // trash, drop the ledger rows and mark the confirmation card as removed.
  const handleRemoveIngestedDocuments = async (docIds: string[], messageId: string) => {
    if (!currentCaseId || docIds.length === 0) return;
    try {
      await api.dismissIngestedDocuments(currentCaseId, { docIds, messageId });
      const [docsRes, msgRes] = await Promise.all([
        api.listDocuments(currentCaseId),
        api.listMessages(currentCaseId),
        refreshCasesList()
      ]);
      setDocuments(docsRes.documents);
      setMessages(msgRes.messages);
      if (selectedDocId && docIds.includes(selectedDocId)) {
        setSelectedDocId(null);
        setShowPreview(false);
      }
      notify(`已撤销 ${docIds.length} 份材料的收录，文件已移入本机回收站（可恢复）`);
    } catch (err) {
      notify(`撤销收录失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSendChat = async (text: string, referencedDocIds: string[], skillOverride?: string) => {
    if (!currentCaseId) return;
    const externalReferences = formatExternalRefs(externalRefsRef.current);
    setExternalRefsSynced([]);
      if (referencedDocIds.length && /(?:生成|导出|编制|制作|整理).*证据(?:目录|清单)/.test(text) && !/审查|核对|分析/.test(text)) {
        try {
          const result = await api.generateEvidenceList(currentCaseId, referencedDocIds);
          setDocuments((await api.listDocuments(currentCaseId)).documents);
          handleJumpCitation(result.document.id, 1);
          notify('已用所选材料生成证据目录并在右侧预览打开');
        } catch (err) { notify(String(err)); }
        return;
      }
    const effectiveSkillId = skillOverride || activeSkillId;
    const optimisticUser: ChatMessageRecord = {
      id: `tmp_${Date.now()}`,
      caseId: currentCaseId,
      role: 'user',
      skillId: effectiveSkillId,
      content: text,
      createdAt: new Date().toISOString()
    };
    setMessages((prev) => [...prev, optimisticUser]);
    setIsStreaming(true);
    setStreamingText('');
    setStreamingStatus('正在理解任务并核对本案材料…');
    setStreamingTools([]);

    await api.streamChat(
      currentCaseId,
      { message: text, skillId: effectiveSkillId, referencedDocIds, externalReferences },
      {
        onStatus: (s) => setStreamingStatus(s),
        onTool: (t) =>
          setStreamingTools((prev) => {
            const idx = prev.findIndex((x) => x.name === t.name && x.status === 'running');
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = t;
              return copy;
            }
            return [...prev, t];
          }),
        onDelta: (delta) => setStreamingText((prev) => prev + delta),
        onDone: async () => {
          setIsStreaming(false);
          setStreamingText('');
          setStreamingStatus('');
          setStreamingTools([]);
          const [msgRes, docsRes] = await Promise.all([
            api.listMessages(currentCaseId),
            api.listDocuments(currentCaseId),
            refreshCasesList()
          ]);
          setMessages(msgRes.messages);
          setDocuments(docsRes.documents);
        },
        onError: (err) => {
          setIsStreaming(false);
          setStreamingText('');
          setStreamingStatus('');
          notify(`对话失败：${err}`);
        }
      }
    );
  };

  const handleJumpCitation = (docId: string, pageNumber: number) => {
    setSelectedDocId(docId);
    setPreviewPage(pageNumber || 1);
    setShowPreview(true);
    setHighlightToken((n) => n + 1);
  };

  const openGlobalIntake = (preset?: {
    mode: 'auto' | 'manual';
    manualCaseId?: string;
    initialFiles?: File[];
  }) => {
    setIntakePreset(preset || { mode: 'auto' });
    setIntakeOpen(true);
  };

  const handleCaseCommand = async (text: string, options?: { referencedDocIds?: string[] }) => {
    if (!currentCaseId) return;
    const expandSection = (id: string) => {
      const el = document.getElementById(id);
      if (el instanceof HTMLDetailsElement) el.open = true;
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    try {
      const route = await api.routeCaseCommand(currentCaseId, text);
      notify(route.reason);
      if (route.kind === 'deadline') {
        setCaseTab('deadlines');
        setDeadlineCommandRequest({ text, nonce: Date.now() });
        expandSection('case-deadlines');
        return;
      }
      if (route.kind === 'artifact') {
        if (/生成|制作|整理|编制|导出/.test(text) && /证据(清单|目录)/.test(text)) {
          const evidenceCount = documents.filter((d) => d.folderPath.startsWith('02_我方提交材料/02_我方证据材料')).length;
          if (evidenceCount === 0) {
            notify('本案还没有我方证据，请先收材料并完成归档');
            return;
          }
          const created = await api.generateEvidenceList(currentCaseId);
          const docsRes = await api.listDocuments(currentCaseId);
          setDocuments(docsRes.documents);
          setSelectedDocId(created.document.id);
          setPreviewPage(1);
          setShowPreview(true);
          notify('证据清单已生成并在右侧预览打开，请审核后保存');
          return;
        }
        setActiveSkillId('case-qa');
        setCaseTab('assistant');
        expandSection('case-assistant');
        await handleSendChat(text, selectedDocId ? [selectedDocId] : [], 'case-qa');
        return;
      }
      setActiveSkillId(route.skillId || 'case-qa');
      setCaseTab('assistant');
      expandSection('case-assistant');
      const refs = options?.referencedDocIds?.length
        ? options.referencedDocIds
        : route.skillId === 'doc-deep-read' && selectedDocId
          ? [selectedDocId]
          : [];
      await handleSendChat(text, refs, route.skillId);
    } catch (err) {
      notify(`指令办理失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExternalRefsSynced([]);
    }
  };

  if (!ledgerStatus) {
    return <div className="flex min-h-[100dvh] items-center justify-center bg-[#f7f8fa] text-xs text-slate-500">正在检查本地台账…</div>;
  }
  if (!ledgerStatus.initialized) {
    return (
      <LedgerOnboarding
        status={ledgerStatus}
        onInitialized={async () => {
          const [ledger, nextSettings, nextCases] = await Promise.all([api.getLedgerStatus(), api.getSettings(), refreshCasesList()]);
          setLedgerStatus(ledger);
          setSettings(nextSettings);
          setCases(nextCases);
          notify('本地台账已就绪');
        }}
      />
    );
  }

  return (
    <div className="app-shell flex h-[100dvh] min-h-[100dvh] flex-col overflow-hidden text-slate-900">
      <TopBar
        viewMode={viewMode}
        cases={cases}
        currentCase={currentProfile}
        settings={settings}
        showPreview={showPreview}
        createModalSignal={createModalSignal}
        openSettingsSignal={settingsModalSignal}
        onGoOverview={() => {
          refreshCasesList().catch(() => {});
          setViewMode('today');
        }}
        onOpenGlobalIntake={() => openGlobalIntake({ mode: 'auto' })}
        onSelectCase={(id) => loadCaseDetail(id)}
        onCaseCreated={async (id) => {
          await refreshCasesList();
          await loadCaseDetail(id);
        }}
        onSettingsUpdated={(s) => setSettings(s)}
        onOpenTasks={() => setViewMode('tasks')}
        onTogglePreview={() => setShowPreview((v) => !v)}
        onNotify={notify}
      />

      {settings && !settings.hasChatKey && !settings.hasVisionKey && !settings.hasMineruKey && (
        <div className="border-b border-amber-200 bg-amber-50 px-5 py-2 flex items-center justify-between gap-4 text-xs text-amber-950 shrink-0">
          <span>尚未配置个人密钥：只需填写 1 个律所个人 Key，即可同时启用千问对话、图片识图与 MinerU 扫描件 OCR。</span>
          <button
            type="button"
            onClick={() => setSettingsModalSignal((n) => n + 1)}
            className="shrink-0 rounded bg-[#a61e3c] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#8e1833] cursor-pointer"
          >
            立即填写个人 Key
          </button>
        </div>
      )}

      {viewMode === 'tasks' ? (
        <TaskCenter cases={cases} onEnterCase={(id) => loadCaseDetail(id, { tab: 'assistant' })} />
      ) : viewMode === 'today' || !currentCaseId || !currentProfile ? (
        <TodayDashboard
          cases={cases}
          onEnterCase={(id, tab, deadlineId) => loadCaseDetail(id, { tab, deadlineId })}
          onOpenIntake={() => openGlobalIntake({ mode: 'auto' })}
          onOpenCreateCase={() => { setIntakeCaseId(null); setIntakeWizardSession((value) => value + 1); setIntakeWizardOpen(true); }}
          onOpenLocalScan={() => { setLocalScanMode('manual'); setLocalScanOpen(true); }}
          incrementalCandidateCount={incrementalStatus?.pendingCount || 0}
          onOpenIncrementalScan={() => { setLocalScanMode('incremental'); setLocalScanOpen(true); }}
          onReconcileCases={async () => {
            const res = await api.reconcileCases();
            setCases(res.cases);
            if (currentCaseId && res.removed.some((r) => r.id === currentCaseId)) {
              setCurrentCaseId(null);
              setCurrentProfile(null);
            }
            if (res.removed.length > 0) {
              notify(`已清理 ${res.removed.length} 个本地目录已删除或移走的案件记录`);
            } else {
              notify(`已核对 ${res.checkedCount} 个本地目录，全部有效`);
            }
            return res;
          }}
        />
      ) : (
        <div className="workspace-shell flex min-h-0 flex-1 overflow-hidden">
          <FolderTree
            caseId={currentCaseId}
            rootPath={currentRootPath}
            templateKey={currentProfile.templateKey}
            documents={documents}
            selectedDocId={selectedDocId}
            onSelectDoc={(id) => {
              setSelectedDocId(id);
              setPreviewPage(1);
              setShowPreview(true);
            }}
            onMoveDoc={async (docId, targetFolder) => {
              await api.moveDocument(docId, { targetFolderPath: targetFolder, needsReview: false });
              const docsRes = await api.listDocuments(currentCaseId);
              setDocuments(docsRes.documents);
              refreshCasesList();
              notify(`已移动至 ${targetFolder}`);
            }}
            onDropExternalFilesToFolder={async (files, targetFolder) => {
              await handleUploadFiles(files, {
                autoApply: true,
                forceMineru: false,
                targetFolderPath: targetFolder
              });
            }}
            onRenameDoc={async (docId, newName) => {
              const doc = documents.find((d) => d.id === docId);
              if (!doc) return;
              await api.moveDocument(docId, { targetFolderPath: doc.folderPath, newFileName: newName });
              const docsRes = await api.listDocuments(currentCaseId);
              setDocuments(docsRes.documents);
              notify('文件已重命名并同步磁盘');
            }}
            onDeleteDoc={async (docId) => {
              await api.deleteDocument(docId);
              const docsRes = await api.listDocuments(currentCaseId);
              setDocuments(docsRes.documents);
              if (selectedDocId === docId) setSelectedDocId(docsRes.documents[0]?.id || null);
              refreshCasesList();
              notify('已移至本案回收站');
            }}
            onRegisterFile={async (relPath) => {
              try {
                const result = await api.registerCaseFile(currentCaseId, relPath);
                const docsRes = await api.listDocuments(currentCaseId);
                setDocuments(docsRes.documents);
                setSelectedDocId(result.document.id);
                setPreviewPage(1);
                setShowPreview(true);
                notify(`已将「${result.document.fileName}」载入右侧预览`);
              } catch (err) {
                const extension = relPath.split('.').pop()?.toLowerCase();
                const fileType = extension === 'pdf' ? 'PDF' : ['doc', 'docx', 'wps', 'rtf'].includes(extension || '') ? 'Word' : '文件';
                notify(`${fileType}预览加载失败：${err instanceof Error ? err.message : String(err)}`);
                throw err;
              }
            }}
            onRevealCaseFolder={() =>
              api.revealCaseFolder(currentCaseId)
                .then(() => notify('已在访达中打开案件文件夹'))
                .catch((err) => notify(`打开案件文件夹失败：${err instanceof Error ? err.message : String(err)}`))
            }
          />

          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <CaseNameHeader
              profile={currentProfile}
              onUpdated={(profile) => {
                setCurrentProfile(profile);
                refreshCasesList().catch(() => {});
              }}
              onNotify={notify}
            />
            <div className="h-10 shrink-0 px-3 bg-white border-b border-slate-200 flex items-center gap-1" aria-label="案件工作页定位">
              {([
                ['info', '案件详情'],
                ['logs', '办案日志'],
                ['deadlines', '待办'],
                ['assistant', 'AI 协作']
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => {
                    setCaseTab(key);
                    const section = document.getElementById(`case-${key}`);
                    if (section instanceof HTMLDetailsElement) section.open = true;
                    section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                  className={`shrink-0 whitespace-nowrap rounded px-3 py-1.5 text-xs cursor-pointer ${caseTab === key ? 'bg-[#f9edf0] font-medium text-[#9f1e3a]' : 'text-slate-500 hover:bg-slate-50'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto thin-scroll">
              <details key={`info-${currentCaseId}`} open id="case-info" className="scroll-mt-5 bg-white">
                <summary className="cursor-pointer px-5 py-3 text-[13px] font-semibold text-[#17243a]">案件详情</summary>
                <CaseInfoPanel
                  key={currentCaseId}
                  embedded
                  profile={currentProfile}
                  rootPath={currentRootPath}
                  documentCount={documents.length}
                  onProfileUpdated={(profile) => {
                    setCurrentProfile(profile);
                    refreshCasesList().catch(() => {});
                  }}
                  onStatusChange={async (workStatus) => {
                    const result = await api.updateCaseWorkStatus(currentCaseId, workStatus);
                    setCurrentProfile(result.profile);
                    setCurrentRootPath(result.rootPath);
                    await refreshCasesList();
                    notify(`案件状态已更新为${workStatus === 'preparing' ? '准备立案' : workStatus === 'active' ? '在办' : workStatus === 'pending_archive' ? '结案待归档' : '已归档'}，目录位置保持不变`);
                  }}
                  onOpenFiling={() => { setIntakeCaseId(currentCaseId); setIntakeWizardSession((value) => value + 1); setIntakeWizardOpen(true); }}
                  onExcludedChange={async (excluded) => {
                    const result = await api.excludeCase(currentCaseId, excluded);
                    setCurrentProfile(result.profile);
                    await refreshCasesList();
                    notify(excluded ? '已生成 _并非案件项目.md，资料包未删除' : '已恢复为案件项目并移除标识文件');
                  }}
                />
              </details>
              <details key={currentCaseId} id="case-logs" className="scroll-mt-5 border-y border-slate-200 bg-white">
                <summary className="cursor-pointer px-5 py-4 text-[13px] font-semibold text-[#17243a]">办案日志</summary>
                <CaseLogPanel caseId={currentCaseId} />
              </details>
              <section id="case-deadlines" className="scroll-mt-5">
                <DeadlinesPanel key={currentCaseId} embedded focusId={focusDeadlineId} onOpenSource={handleJumpCitation} caseId={currentCaseId} onNotify={notify} commandRequest={deadlineCommandRequest} />
              </section>
              <details id="case-assistant" className="scroll-mt-5 border-t border-slate-200 bg-white">
                <summary className="cursor-pointer px-5 py-4 text-[13px] font-semibold text-[#17243a]">
                  AI 协作 <span className="ml-2 text-[11px] font-normal text-slate-400">展开查看对话、材料归档与 AI 建议</span>
                </summary>
                <div className="flex h-[560px] min-h-[380px] border-t border-slate-200">
                  <ChatWorkspace
                    caseId={currentCaseId}
                    templateKey={currentProfile.templateKey}
                    messages={messages}
                    skills={skills}
                    activeSkillId={activeSkillId}
                    selectedDoc={selectedDoc}
                    uploading={uploading}
                    uploadStatusText={uploadStatusText}
                    streamingText={streamingText}
                    streamingStatus={streamingStatus}
                    streamingTools={streamingTools}
                    isStreaming={isStreaming}
                    hideComposer
                    onChangeSkill={(id) => setActiveSkillId(id)}
                    onToggleSkill={async (id, enabled) => {
                      const res = await api.toggleSkill(id, enabled);
                      setSkills(res.skills);
                    }}
                    onUploadFiles={handleUploadFiles}
                    onReferenceFiles={addExternalRefs}
                    onRemoveIngestedDocuments={handleRemoveIngestedDocuments}
                    externalRefs={externalRefs}
                    onRemoveExternalRef={removeExternalRef}
                    onConfirmProposal={handleConfirmProposal}
                    onRevertBatch={handleRevertBatch}
                    onSendChat={handleSendChat}
                    onClearChat={async () => {
                      await api.clearMessages(currentCaseId);
                      setMessages([]);
                    }}
                    onJumpCitation={handleJumpCitation}
                  />
                </div>
              </details>
            </div>
            <CaseCommandBar
              onCommand={handleCaseCommand}
              placement="bottom"
              selectedDoc={selectedDoc}
              onUploadFiles={async (files) => handleUploadFiles(files, { autoApply: true, forceMineru: false })}
              externalRefs={externalRefs}
              onReferenceFiles={addExternalRefs}
              onRemoveExternalRef={removeExternalRef}
            />
          </div>

          {showPreview && (
            <PreviewPane
              doc={selectedDoc}
              targetPage={previewPage}
              highlightToken={highlightToken}
              externalModifiedNotice={Boolean(selectedDoc && modifiedDocId === selectedDoc.id)}
              onPageChange={(p) => setPreviewPage(p)}
              onReparseDone={(updatedDoc) => {
                setDocuments((prev) => prev.map((d) => (d.id === updatedDoc.id ? updatedDoc : d)));
                setModifiedDocId(null);
              }}
              onNotify={notify}
            />
          )}
        </div>
      )}

      {localScanOpen && (
        <LocalScanModal
          open={localScanOpen}
          initialMode={localScanMode}
          defaultRootPath={settings?.caseStorageRoot || ''}
          onClose={() => setLocalScanOpen(false)}
          onRegistered={async () => {
            await refreshCasesList();
            const status = await api.getIncrementalScanStatus().catch(() => null);
            if (status) setIncrementalStatus(status);
          }}
          onNotify={notify}
        />
      )}

      {/* 三步立案向导：建立案件 → 生成委托手续 → 金助理立案 */}
      <CaseIntakeWizard
        key={intakeWizardSession}
        open={intakeWizardOpen}
        caseId={intakeCaseId}
        defaultStorageRoot={settings?.caseStorageRoot}
        onClose={() => setIntakeWizardOpen(false)}
        onCaseCreated={async (id) => {
          await refreshCasesList();
          await loadCaseDetail(id);
        }}
        onNotify={notify}
      />

      {/* Global Cross-Case Intake Modal */}
      <GlobalIntakeModal
        open={intakeOpen}
        cases={cases}
        initialMode={intakePreset.mode}
        initialManualCaseId={intakePreset.manualCaseId}
        initialFiles={intakePreset.initialFiles}
        onClose={() => setIntakeOpen(false)}
        onCommitted={async (affectedCaseIds) => {
          await refreshCasesList();
          if (currentCaseId && affectedCaseIds.includes(currentCaseId)) {
            await loadCaseDetail(currentCaseId);
          }
        }}
        onJumpToCase={(caseId, docId) => loadCaseDetail(caseId, { focusDocId: docId })}
        onNotify={notify}
      />

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-[#e7c9d2] bg-[#fffafb] px-4 py-2.5 text-xs font-medium text-[#84203a] shadow-[0_10px_30px_rgba(70,36,48,0.12)]" role="status">
          {toast}
        </div>
      )}
    </div>
  );
};
