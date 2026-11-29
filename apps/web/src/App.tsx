import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CaseDocument,
  CaseProfile,
  CaseSummary,
  ChatMessageRecord,
  RuntimeSettingsPublic,
  SkillInfo
} from '@litigation/shared';
import { api, type LedgerStatus } from './api';
import { LedgerOnboarding } from './components/LedgerOnboarding';
import { TopBar } from './components/TopBar';
import { CasesOverview } from './components/CasesOverview';
import { FolderTree } from './components/FolderTree';
import { ChatWorkspace } from './components/ChatWorkspace';
import { PreviewPane } from './components/PreviewPane';
import { GlobalIntakeModal } from './components/GlobalIntakeModal';
import { LocalScanModal } from './components/LocalScanModal';
import { GlobalNav } from './components/GlobalNav';
import { TodayDashboard } from './components/TodayDashboard';
import { TaskCenter } from './components/TaskCenter';
import { DeadlinesPanel } from './components/DeadlinesPanel';
import { CaseInfoPanel } from './components/CaseInfoPanel';
import { ArtifactsPanel } from './components/ArtifactsPanel';
import { CaseCommandBar } from './components/CaseCommandBar';

export const App: React.FC = () => {
  const [viewMode, setViewMode] = useState<'today' | 'overview' | 'case' | 'tasks'>('today');
  const [overviewPendingOnly, setOverviewPendingOnly] = useState(false);
  const [caseTab, setCaseTab] = useState<'assistant' | 'deadlines' | 'artifacts' | 'info'>('info');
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
  const [settingsModalSignal, setSettingsModalSignal] = useState(0);
  const [localScanOpen, setLocalScanOpen] = useState(false);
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
      options?: { deadlineId?: string; focusDocId?: string; focusInbox?: boolean; tab?: 'assistant' | 'deadlines' | 'artifacts' | 'info' }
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

  const handleSendChat = async (text: string, referencedDocIds: string[], skillOverride?: string) => {
    if (!currentCaseId) return;
    if (referencedDocIds.length && /(?:生成|导出|编制|制作|整理).*证据(?:目录|清单)/.test(text) && !/审查|核对|分析/.test(text)) {
      try {
        const result = await api.generateEvidenceList(currentCaseId,referencedDocIds);
        setDocuments((await api.listDocuments(currentCaseId)).documents);
        setCaseTab('artifacts'); handleJumpCitation(result.document.id,1);
        notify('已用所选材料生成证据目录，请核对证明目的');
      } catch(err) {notify(String(err));}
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
      { message: text, skillId: effectiveSkillId, referencedDocIds },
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

  const handleCaseCommand = async (text: string) => {
    if (!currentCaseId) return;
    try {
      const route = await api.routeCaseCommand(currentCaseId, text);
      notify(route.reason);
      if (route.kind === 'deadline') {
        setCaseTab('deadlines');
        setDeadlineCommandRequest({ text, nonce: Date.now() });
        return;
      }
      if (route.kind === 'artifact') {
        setCaseTab('artifacts');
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
          notify('证据清单已生成，请在成果页和右侧预览中审核');
        }
        return;
      }
      setActiveSkillId(route.skillId || 'case-qa');
      setCaseTab('assistant');
      const refs = route.skillId === 'doc-deep-read' && selectedDocId ? [selectedDocId] : [];
      await handleSendChat(text, refs, route.skillId);
    } catch (err) {
      notify(`指令办理失败：${err instanceof Error ? err.message : String(err)}`);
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
          setOverviewPendingOnly(false);
          setViewMode('overview');
        }}
        onOpenGlobalIntake={() => openGlobalIntake({ mode: 'auto' })}
        onSelectCase={(id) => loadCaseDetail(id)}
        onCaseCreated={async (id) => {
          await refreshCasesList();
          await loadCaseDetail(id);
        }}
        onProfileUpdated={(p) => {
          setCurrentProfile(p);
          refreshCasesList();
        }}
        onSettingsUpdated={(s) => setSettings(s)}
        onTogglePreview={() => setShowPreview((v) => !v)}
        onNotify={notify}
      />

      <GlobalNav
        viewMode={viewMode}
        onToday={() => setViewMode('today')}
        onCases={() => {
          setOverviewPendingOnly(false);
          setViewMode('overview');
        }}
        onIntake={() => openGlobalIntake({ mode: 'auto' })}
        onTasks={() => setViewMode('tasks')}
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

      {viewMode === 'today' ? (
        <TodayDashboard
          cases={cases}
          onEnterCase={(id, tab, deadlineId) => loadCaseDetail(id, { tab, deadlineId })}
          onOpenIntake={() => openGlobalIntake({ mode: 'auto' })}
          onOpenPendingCases={() => {
            setOverviewPendingOnly(true);
            setViewMode('overview');
          }}
          onOpenTasks={() => setViewMode('tasks')}
          onOpenCases={() => {
            setOverviewPendingOnly(false);
            setViewMode('overview');
          }}
        />
      ) : viewMode === 'tasks' ? (
        <TaskCenter cases={cases} onEnterCase={(id) => loadCaseDetail(id, { tab: 'assistant' })} />
      ) : viewMode === 'overview' || !currentCaseId || !currentProfile ? (
        <CasesOverview
          loading={!settings}
          cases={cases}
          storageRoot={settings?.caseStorageRoot || '本机默认案卷目录（~/LitigationHarnessData）'}
          onlyPendingInbox={overviewPendingOnly}
          onOnlyPendingInboxChange={setOverviewPendingOnly}
          onEnterCase={(id, target) => loadCaseDetail(id, { tab: target ? 'assistant' : undefined, focusInbox: target === 'review' })}
          onOpenCreateCase={() => setCreateModalSignal((n) => n + 1)}
          onOpenLocalScan={() => setLocalScanOpen(true)}
          onCreateDemoCase={async () => {
            const res = await api.createDemoCase();
            await refreshCasesList();
            await loadCaseDetail(res.profile.caseId);
            notify('示例建工案卷已创建，欢迎体验三栏办案工作台');
          }}
          onOpenGlobalIntake={openGlobalIntake}
          onRevealCaseFolder={(id) => api.revealCaseFolder(id).catch(() => {})}
          onDeleteCase={async (id) => {
            await api.deleteCase(id);
            if (currentCaseId === id) {
              setCurrentCaseId(null);
              setCurrentProfile(null);
            }
            await refreshCasesList();
            notify('已移除案件记录');
          }}
          onExcludeCase={async (id, excluded) => {
            await api.excludeCase(id, excluded);
            await refreshCasesList();
            notify(excluded ? '已标记为并非案件项目并生成标识文件，可在「并非案件项目」中恢复' : '已恢复为案件项目并移除标识文件');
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
            onRevealCaseFolder={() => api.revealCaseFolder(currentCaseId).catch((err) => notify(`打开案件文件夹失败：${err instanceof Error ? err.message : String(err)}`))}
          />

          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <div className="h-10 shrink-0 px-3 bg-white border-b border-slate-200 flex items-center gap-1">
              {([
                ['info', '概况'],
                ['assistant', '办案'],
                ['deadlines', '节点'],
                ['artifacts', '成果']
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setCaseTab(key)}
                  className={`shrink-0 whitespace-nowrap rounded px-3 py-1.5 text-xs cursor-pointer ${caseTab === key ? 'bg-[#f9edf0] font-medium text-[#9f1e3a]' : 'text-slate-500 hover:bg-slate-50'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {caseTab !== 'info' && <CaseCommandBar onCommand={handleCaseCommand} />}
            {caseTab === 'assistant' ? (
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
                onChangeSkill={(id) => setActiveSkillId(id)}
                onToggleSkill={async (id, enabled) => {
                  const res = await api.toggleSkill(id, enabled);
                  setSkills(res.skills);
                }}
                onUploadFiles={handleUploadFiles}
                onConfirmProposal={handleConfirmProposal}
                onRevertBatch={handleRevertBatch}
                onSendChat={handleSendChat}
                onClearChat={async () => {
                  await api.clearMessages(currentCaseId);
                  setMessages([]);
                }}
                onJumpCitation={handleJumpCitation}
              />
            ) : caseTab === 'deadlines' ? (
              <DeadlinesPanel key={currentCaseId} focusId={focusDeadlineId} onOpenSource={handleJumpCitation} caseId={currentCaseId} onNotify={notify} commandRequest={deadlineCommandRequest} />
            ) : caseTab === 'artifacts' ? (
              <ArtifactsPanel
                caseId={currentCaseId}
                documents={documents}
                onSelectDoc={(docId) => {
                  setSelectedDocId(docId);
                  setPreviewPage(1);
                  setShowPreview(true);
                }}
                onDocumentsChanged={async () => {
                  const docsRes = await api.listDocuments(currentCaseId);
                  setDocuments(docsRes.documents);
                }}
                onNotify={notify}
              />
            ) : (
              <div className="flex-1 min-h-0 flex flex-col">
                <CaseInfoPanel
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
                    notify(`案件状态已更新为${workStatus === 'active' ? '在办' : workStatus === 'pending_archive' ? '结案待归档' : '已归档'}`);
                  }}
                  onExcludedChange={async (excluded) => {
                    const result = await api.excludeCase(currentCaseId, excluded);
                    setCurrentProfile(result.profile);
                    await refreshCasesList();
                    notify(excluded ? '已生成 _并非案件项目.md，资料包未删除' : '已恢复为案件项目并移除标识文件');
                  }}
                />
                <CaseCommandBar
                  onCommand={handleCaseCommand}
                  placement="bottom"
                  onUploadFiles={async (files) => handleUploadFiles(files, { autoApply: true, forceMineru: false })}
                />
              </div>
            )}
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

      <LocalScanModal
        open={localScanOpen}
        defaultRootPath={settings?.caseStorageRoot || ''}
        onClose={() => setLocalScanOpen(false)}
        onRegistered={async () => {
          await refreshCasesList();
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
