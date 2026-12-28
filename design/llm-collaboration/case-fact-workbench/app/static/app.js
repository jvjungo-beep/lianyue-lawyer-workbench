(function () {
  'use strict';

  const API = {
    health: '/api/health',
    cases: (query, page, pageSize) => {
      const params = new URLSearchParams();
      params.set('q', query || '');
      params.set('page', String(page || 1));
      params.set('page_size', String(pageSize || 20));
      return `/api/cases?${params.toString()}`;
    },
    overview: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/overview`,
    materials: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/materials`,
    materialPage: (materialId, pageNo) => `/api/materials/${encodeURIComponent(materialId)}/pages/${encodeURIComponent(pageNo)}`,
    needed: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/needed`,
    sync: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/sync`,
    job: (jobId) => `/api/jobs/${encodeURIComponent(jobId)}`,
    pause: (jobId) => `/api/jobs/${encodeURIComponent(jobId)}/pause`,
    resume: (jobId) => `/api/jobs/${encodeURIComponent(jobId)}/resume`,
    retry: (jobId) => `/api/jobs/${encodeURIComponent(jobId)}/retry`,
    tables: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/tables?revision=latest`,
    review: (revisionId) => `/api/revisions/${encodeURIComponent(revisionId)}/review`,
    export: (caseId, revisionId) => `/api/cases/${encodeURIComponent(caseId)}/export?revision=${encodeURIComponent(revisionId)}`
  };

  const RESULT_STATUS_LABELS = {
    none: '无成果',
    no_result: '无成果',
    candidate: '批次候选',
    batch_candidate: '批次候选',
    pending_review: '待复核',
    batch_pending_review: '批次待复核',
    case_candidate: '全案候选',
    case_pending_review: '全案待复核',
    partial: '部分完成',
    partial_completed: '部分完成',
    completed: '处理完成',
    done: '处理完成',
    sealed: '已封存',
    needs_update: '需更新',
    blocked: '受阻',
    failed: '受阻',
    error: '受阻'
  };

  const PROCESSING_STATUS_LABELS = {
    idle: '未处理',
    pending: '未处理',
    waiting_material: '等待案卷',
    queued: '排队中',
    preparing: '材料准备',
    prepare: '材料准备',
    ocr: '核读中',
    reading: '核读中',
    modeling: '模型整理中',
    model: '模型整理中',
    running: '整理中',
    active: '整理中',
    paused: '已暂停',
    partial_failed: '部分失败',
    failed: '失败',
    completed: '已处理至最新',
    monitoring: '监控中',
    sync_pending: '同步待重试',
    blocked: '受阻'
  };

  const JOB_STATE_LABELS = {
    waiting_material: '等待案卷',
    queued: '排队中',
    running: '整理中',
    paused: '已暂停',
    partial_failed: '部分失败',
    failed: '失败',
    completed: '已处理至最新',
    blocked: '受阻',
    cancelled: '已取消'
  };

  const PAUSE_REASON_LABELS = {
    paused_by_user: '用户暂停',
    model_task_limit: '达到模型任务上限',
    needed_cancelled: '已取消需办',
    superseded: '已被新快照替代'
  };

  const JOB_CONFLICT_MESSAGES = {
    needed_disabled: '请先勾选需办后再操作后台任务。',
    job_not_resumable: '当前任务的暂停原因或状态不允许继续，请刷新后按提示处理。',
    job_not_retryable: '当前任务状态不允许重试，请刷新后确认任务状态。',
    snapshot_not_active: '任务所属快照已不是当前活动快照，不能继续或重试，请刷新任务状态。',
    job_not_current: '任务已不是所属快照的最新任务，请刷新任务状态。',
    snapshot_conflict: '快照状态已被其他请求更新，请刷新后重试。',
    case_read_only: '案件只读或无权操作，请刷新权限。',
    revision_already_sealed: '该修订已封存，不能重复复核，请刷新。',
    revision_superseded: '该修订已被新候选替代，不能复核，请刷新。',
    revision_not_candidate: '该修订不是当前候选，不能复核，请刷新。',
    revision_state_conflict: '修订状态已变化，请刷新后重试。',
    revision_not_sealed: '当前修订尚未复核封存，不能导出确认版。',
    model_task_limit: '已达到每案模型任务上限，请按预算提示提高每案模型任务上限配置并重启后继续（不会自动重置配额）。'
  };

  const EFFECTIVE_LABELS = {
    monitoring: '监控中',
    waiting_material: '等待案卷',
    paused: '已暂停',
    disabled: '已暂停',
    running: '整理中',
    failed: '需处理'
  };

  const NEEDED_STATUS_LABELS = Object.assign({}, PROCESSING_STATUS_LABELS, JOB_STATE_LABELS, EFFECTIVE_LABELS);

  const STAGE_LABELS = {
    snapshot: '案卷快照',
    prepare: '材料准备',
    preparation: '材料准备',
    ocr: '页面核读',
    reading: '页面核读',
    semantic: '语义任务',
    model: '模型整理',
    modeling: '模型整理',
    import: '草稿导入',
    render: '两表渲染',
    render_tables: '两表渲染',
    merge: '汇总统稿',
    summary: '回扫汇总',
    done: '处理收尾'
  };

  const SCAN_STATUS_LABELS = {
    completed: '已扫描',
    done: '已扫描',
    scanning: '扫描中',
    pending: '待扫描',
    waiting: '待扫描',
    failed: '扫描失败',
    error: '扫描失败',
    unavailable: '不可用'
  };

  const OCR_STATUS_LABELS = {
    available: 'OCR 可用',
    completed: 'OCR 可用',
    pending: '待核读',
    scanning: '核读中',
    processing: '核读中',
    failed: 'OCR 失败',
    error: 'OCR 失败',
    none: '无 OCR',
    unavailable: '不可用',
    not_available: '不可用'
  };

  const COUNTER_LABELS = {
    reused: '复用',
    reused_materials: '复用材料',
    ocr_reused: 'OCR 复用',
    pending_ocr: '待核读',
    ocr_pending: '待核读',
    tasks_total: '模型任务总数',
    tasks_done: '模型任务已处理',
    total: '总数',
    done: '已处理',
    processed: '已处理',
    model_queued: '模型排队',
    model_running: '模型处理中',
    model_completed: '模型完成',
    model_failed: '模型失败',
    imported: '已导入',
    failed: '失败',
    errors: '错误',
    units_total: '单元总数',
    units_done: '单元完成',
    skipped: '跳过',
    waiting: '等待',
    material_prepared: '材料准备',
    snapshots: '快照数'
  };

  const state = {
    query: '',
    page: 1,
    pageSize: 20,
    total: 0,
    cases: [],
    searchLoaded: false,
    searchSeq: 0,
    rowNotices: new Map(),
    neededSaving: new Set(),
    caseCache: new Map(),
    suggestionItems: [],
    suggestionSeq: 0,
    suggestionTimer: null,
    activeSuggestion: -1,
    selectedCaseId: null,
    detailSeq: 0,
    overview: null,
    materials: [],
    materialsLoading: false,
    materialsError: null,
    job: null,
    units: [],
    jobLoading: false,
    jobError: null,
    tables: null,
    tablesLoaded: false,
    tablesLoading: false,
    tablesError: null,
    activeTab: 'overview',
    actionMessage: null,
    reviewMessage: null,
    reviewTarget: null,
    reviewSubmitting: false,
    exporting: null,
    busyAction: null,
    previewSeq: 0,
    previewSource: null,
    previewContext: '',
    pollTimer: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function setHidden(node, hidden) {
    if (node) node.hidden = Boolean(hidden);
  }

  async function apiFetch(url, options = {}) {
    const opts = Object.assign({}, options);
    opts.headers = Object.assign({ Accept: 'application/json' }, options.headers || {});
    if (opts.body !== undefined && opts.body !== null && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    let response;
    try {
      response = await fetch(url, opts);
    } catch (err) {
      const networkError = new Error('网络请求失败，请检查服务是否可用');
      networkError.status = 0;
      throw networkError;
    }
    const raw = await response.text();
    let data = null;
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch (err) {
        data = raw;
      }
    }
    if (!response.ok) {
      let detailText = '';
      let detailObject = null;
      if (data && typeof data === 'object') {
        const rawDetail = data.detail !== undefined && data.detail !== null
          ? data.detail
          : (data.message !== undefined && data.message !== null ? data.message : data.error);
        if (rawDetail && typeof rawDetail === 'object') {
          detailObject = rawDetail;
          detailText = rawDetail.message || rawDetail.code || '';
          if (!detailText) {
            try { detailText = JSON.stringify(rawDetail); } catch (e) { detailText = String(rawDetail); }
          }
        } else if (rawDetail !== undefined && rawDetail !== null && rawDetail !== '') {
          detailText = String(rawDetail);
        }
      } else if (typeof data === 'string') {
        detailText = data;
      }
      const error = new Error(detailText || `请求失败（HTTP ${response.status}）`);
      error.status = response.status;
      error.data = data;
      error.detail = detailObject;
      if (detailObject && typeof detailObject.code === 'string') {
        error.code = detailObject.code;
      }
      throw error;
    }
    return data;
  }

  function textOrDash(value) {
    if (value === null || value === undefined || value === '') return '—';
    return String(value);
  }

  function rawStatusText(value) {
    if (value && typeof value === 'object') {
      if (value.state !== undefined && value.state !== null) return rawStatusText(value.state);
      if (value.status !== undefined && value.status !== null) return rawStatusText(value.status);
      if (value.effective_state !== undefined && value.effective_state !== null) return rawStatusText(value.effective_state);
      if (value.effectiveState !== undefined && value.effectiveState !== null) return rawStatusText(value.effectiveState);
      return '';
    }
    if (value === null || value === undefined) return '';
    return String(value);
  }

  function formatValue(value) {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    if (Array.isArray(value)) {
      if (!value.length) return '—';
      return value.map(formatValue).join('；');
    }
    if (typeof value === 'object') {
      if (value.name || value.label || value.title) {
        return String(value.name || value.label || value.title);
      }
      try {
        return JSON.stringify(value);
      } catch (err) {
        return String(value);
      }
    }
    return String(value);
  }

  function toneFromStatus(raw) {
    const value = String(raw || '').toLowerCase();
    if (!value) return 'neutral';
    if (/(fail|error|block)/.test(value)) return 'danger';
    if (/(pause|wait|partial|warn)/.test(value)) return 'warn';
    if (/review/.test(value)) return 'review';
    if (/(seal|complete|done|success|available|ok)/.test(value)) return 'success';
    if (/(run|active|process|queue|model|ocr|prepar|monitor|reading)/.test(value)) return 'active';
    return 'neutral';
  }

  function statusInfo(raw, labels) {
    const key = rawStatusText(raw).trim();
    if (!key) return { label: '未知状态', tone: 'neutral', raw: '' };
    const lower = key.toLowerCase();
    const mapped = labels && labels[lower] ? labels[lower] : key;
    return { label: mapped, tone: toneFromStatus(lower), raw: key };
  }

  function stageLabel(raw) {
    const text = rawStatusText(raw).trim();
    if (!text) return '—';
    const lower = text.toLowerCase();
    return STAGE_LABELS[lower] || text;
  }

  function normalizeNeeded(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const versionValue = raw.state_version !== undefined ? raw.state_version : (raw.version !== undefined ? raw.version : 0);
      const versionNumber = Number(versionValue);
      const appliedValue = raw.applied_version !== undefined ? raw.applied_version : versionNumber;
      const appliedNumber = Number(appliedValue);
      const applyError = raw.apply_error || raw.applyError || '';
      const applyPending = raw.apply_pending !== undefined
        ? Boolean(raw.apply_pending)
        : (Boolean(applyError) || (Number.isFinite(appliedNumber) && appliedNumber < (Number.isFinite(versionNumber) ? versionNumber : 0)));
      return {
        needed: Boolean(raw.needed !== undefined ? raw.needed : raw.enabled),
        state_version: Number.isFinite(versionNumber) ? versionNumber : 0,
        effective_state: raw.effective_state || raw.effectiveState || raw.state || '',
        marked_by: raw.marked_by || raw.markedBy || '',
        marked_at: raw.marked_at || raw.markedAt || '',
        applied_version: Number.isFinite(appliedNumber) ? appliedNumber : 0,
        apply_error: applyError,
        apply_pending: applyPending
      };
    }
    return {
      needed: Boolean(raw),
      state_version: 0,
      effective_state: '',
      marked_by: '',
      marked_at: '',
      applied_version: 0,
      apply_error: '',
      apply_pending: false
    };
  }

  function currentNeeded() {
    if (state.overview && state.overview.needed !== undefined && state.overview.needed !== null) {
      return normalizeNeeded(state.overview.needed);
    }
    if (state.overview && state.overview.case) {
      return normalizeNeeded(state.overview.case.needed);
    }
    return normalizeNeeded(false);
  }

  function neededSummaryForCase(caseObj, options = {}) {
    const rawNeeded = options.needed !== undefined ? options.needed : (caseObj ? caseObj.needed : false);
    const info = normalizeNeeded(rawNeeded);
    if (!info.state_version && caseObj) {
      const fallbackRaw = caseObj.state_version !== undefined
        ? caseObj.state_version
        : (caseObj.needed_state_version !== undefined ? caseObj.needed_state_version : caseObj.needed_version);
      if (fallbackRaw !== undefined && fallbackRaw !== null) {
        const fallbackVersion = Number(fallbackRaw);
        if (Number.isFinite(fallbackVersion)) info.state_version = fallbackVersion;
      }
    }
    if (options.stateVersion !== undefined && options.stateVersion !== null) {
      const optionVersion = Number(options.stateVersion);
      if (Number.isFinite(optionVersion)) info.state_version = optionVersion;
    }
    if (!info.needed) {
      return { label: '需办', tone: 'neutral', info };
    }
    if (info.apply_pending) {
      return { label: '需办·待同步', tone: 'warn', info };
    }
    const job = options.job || (caseObj && caseObj.job) || null;
    const liveJobState = rawStatusText(job && job.state);
    const processingState = rawStatusText(caseObj && caseObj.processing_status);
    const statusRaw = liveJobState || processingState || info.effective_state || '';
    const lower = statusRaw.toLowerCase();
    let label = '需办·监控中';
    let statusLabel = '监控中';
    let tone = 'active';
    if (lower.indexOf('waiting') !== -1) {
      label = '需办·等待案卷';
      statusLabel = '等待案卷';
      tone = 'warn';
    } else if (lower.indexOf('pause') !== -1) {
      label = '需办·已暂停';
      statusLabel = '已暂停';
      tone = 'warn';
    } else if (lower.indexOf('block') !== -1) {
      label = '需办·受阻';
      statusLabel = '受阻';
      tone = 'danger';
    } else if (lower.indexOf('fail') !== -1 || lower.indexOf('error') !== -1) {
      label = '需办·需处理';
      statusLabel = '需处理';
      tone = 'danger';
    } else if (/(run|model|ocr|queue|prepar|active)/.test(lower)) {
      label = '需办·整理中';
      statusLabel = '整理中';
      tone = 'active';
    } else if (/(monitor|complete|done)/.test(lower)) {
      label = '需办·监控中';
      statusLabel = '监控中';
      tone = 'success';
    } else if (lower.indexOf('sync_pending') !== -1) {
      label = '需办·待同步';
      statusLabel = '待同步';
      tone = 'warn';
    } else if (statusRaw) {
      const translated = statusInfo(statusRaw, NEEDED_STATUS_LABELS);
      label = `需办·${translated.label}`;
      statusLabel = translated.label;
      tone = translated.tone;
    }
    return { label, tone, info, status_raw: statusRaw, status_label: statusLabel };
  }

  function isConflictError(error) {
    if (!error) return false;
    if (Number(error.status) === 409) return true;
    return /(conflict|version|stale|版本|冲突)/i.test(error.message || '');
  }

  function showGlobalStatus(text, tone) {
    const node = $('global-status');
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('is-error', tone === 'error');
    node.classList.toggle('is-success', tone === 'success');
  }

  function showStateError(container, message, retryHandler) {
    if (!container) return;
    clear(container);
    container.appendChild(el('div', '', message));
    if (retryHandler) {
      const button = el('button', 'btn btn-secondary btn-sm', '重试');
      button.type = 'button';
      button.addEventListener('click', retryHandler);
      container.appendChild(button);
    }
  }

  function applyInlineMessage(node, message, fallbackText) {
    if (!node) return;
    node.classList.remove('is-error', 'is-success');
    if (message && message.text) {
      node.textContent = message.text;
      if (message.tone === 'error') node.classList.add('is-error');
      if (message.tone === 'success') node.classList.add('is-success');
      return;
    }
    node.textContent = fallbackText || '';
  }

  function setPill(node, label, tone) {
    if (!node) return;
    node.textContent = label;
    node.className = `status-pill tone-${tone || 'neutral'}`;
  }

  function appendPill(parent, label, tone) {
    parent.appendChild(el('span', `status-pill tone-${tone || 'neutral'}`, label));
  }

  function appendKv(list, term, value) {
    list.appendChild(el('dt', '', term));
    list.appendChild(el('dd', '', value));
  }

  function makeMetricCard(label, value, note, small) {
    const card = el('div', 'metric-card');
    card.appendChild(el('div', 'metric-label', label));
    card.appendChild(el('div', `metric-value${small ? ' small' : ''}`, value));
    if (note) card.appendChild(el('div', 'metric-note', note));
    return card;
  }

  function makeStatusMetricCard(label, info, note) {
    const card = el('div', 'metric-card');
    card.appendChild(el('div', 'metric-label', label));
    const value = el('div', 'metric-value small');
    appendPill(value, info.label, info.tone);
    card.appendChild(value);
    if (note) card.appendChild(el('div', 'metric-note', note));
    return card;
  }

  function counterLabel(key) {
    return COUNTER_LABELS[key] || String(key);
  }

  function findCounter(counters, names) {
    if (!counters || typeof counters !== 'object') return null;
    for (const name of names) {
      if (counters[name] !== undefined && counters[name] !== null && counters[name] !== '') {
        const number = Number(counters[name]);
        return Number.isFinite(number) ? number : counters[name];
      }
    }
    return null;
  }

  function currentResultStatusRaw() {
    if (state.tables && state.tables.status) return state.tables.status;
    const overview = state.overview || {};
    if (overview.result && typeof overview.result === 'object' && overview.result.status) {
      return overview.result.status;
    }
    if (overview.case && overview.case.result_status) return overview.case.result_status;
    return '';
  }

  function currentResultStatusInfo() {
    const raw = currentResultStatusRaw();
    if (!raw) return { label: '暂无成果', tone: 'neutral', raw: '' };
    return statusInfo(raw, RESULT_STATUS_LABELS);
  }

  function isJobActive(job) {
    if (!job) return false;
    const value = rawStatusText(job.state).toLowerCase();
    return ['queued', 'running', 'waiting_material', 'preparing', 'ocr', 'modeling'].indexOf(value) !== -1;
  }

  function isJobPausable(job) {
    if (!job) return false;
    const value = rawStatusText(job.state).toLowerCase();
    return ['queued', 'running', 'waiting_material'].indexOf(value) !== -1;
  }

  function jobCancelRequested(job) {
    if (!job) return false;
    const value = job.cancel_requested !== undefined ? job.cancel_requested : job.cancelRequested;
    return value === true || value === 1 || value === '1' || value === 'true';
  }

  function jobPauseReason(job) {
    if (!job) return '';
    const value = job.pause_reason !== undefined ? job.pause_reason : job.pauseReason;
    return rawStatusText(value).toLowerCase();
  }

  function isJobResumable(job, neededEnabled) {
    if (!job) return false;
    if (job.resumable === true) return true;
    if (job.resumable === false) return false;
    if (rawStatusText(job.state).toLowerCase() !== 'paused') return false;
    if (jobCancelRequested(job)) return false;
    const reason = jobPauseReason(job);
    if (reason !== 'paused_by_user' && reason !== 'model_task_limit') return false;
    return neededEnabled === true;
  }

  function isJobRetryable(job, neededEnabled) {
    if (!job) return false;
    if (job.retryable === true) return true;
    if (job.retryable === false) return false;
    if (rawStatusText(job.state).toLowerCase() !== 'partial_failed') return false;
    if (jobCancelRequested(job)) return false;
    return neededEnabled === true;
  }

  function jobActionBlockedReason(job, action, neededEnabled, canEdit) {
    if (!canEdit) return '当前案件为只读';
    if (!job) return '尚未启动后台任务';
    const serviceReason = action === 'resume'
      ? (job.resume_blocked_reason || job.resumeBlockedReason)
      : (job.retry_blocked_reason || job.retryBlockedReason);
    if (serviceReason) {
      return String(JOB_CONFLICT_MESSAGES[serviceReason] || serviceReason);
    }
    const value = rawStatusText(job.state).toLowerCase();
    if (action === 'resume') {
      if (value !== 'paused') return '当前任务不在暂停状态';
      if (!neededEnabled) return '请先勾选需办后再继续处理';
      const reason = jobPauseReason(job);
      if (reason === 'needed_cancelled') return '需重新勾选需办并同步变更后再处理';
      if (reason === 'superseded') return '任务所属快照已被新快照替代，不能继续';
      if (reason !== 'paused_by_user' && reason !== 'model_task_limit') return '当前暂停原因不允许继续';
      return '当前任务不可继续';
    }
    if (action === 'retry') {
      if (value !== 'partial_failed') return '仅部分失败任务可重试';
      if (!neededEnabled) return '请先勾选需办后再重试';
      return '当前任务不可重试';
    }
    return '';
  }

  function isTablesSealed(tables) {
    if (!tables) return false;
    if (tables.sealed === true) return true;
    const value = rawStatusText(tables.status).toLowerCase();
    return value === 'sealed' || value === 'final' || value === 'finalized';
  }

  function tablesStatusInfo(tables) {
    if (!tables) return { label: '暂无成果', tone: 'neutral', raw: '' };
    const raw = tables.status;
    if (!raw) {
      return tables.revision_id
        ? { label: '候选', tone: 'neutral', raw: '' }
        : { label: '暂无成果', tone: 'neutral', raw: '' };
    }
    return statusInfo(raw, RESULT_STATUS_LABELS);
  }

  function formatNotes(notes) {
    if (notes === null || notes === undefined || notes === '') return '';
    if (typeof notes === 'string') return notes;
    if (Array.isArray(notes)) return notes.map((item) => formatValue(item)).join('\n');
    return formatValue(notes);
  }

  function formatActionItem(item) {
    if (item === null || item === undefined) return '';
    if (typeof item === 'string' || typeof item === 'number') return String(item);
    if (typeof item === 'object') {
      return item.text || item.detail || item.action || item.name || item.title || formatValue(item);
    }
    return String(item);
  }

  function formatActions(actions) {
    if (actions === null || actions === undefined || actions === '') return '—';
    if (typeof actions === 'string' || typeof actions === 'number') return String(actions);
    if (Array.isArray(actions)) {
      const parts = actions.map(formatActionItem).filter(Boolean);
      return parts.length ? parts.join('；') : '—';
    }
    if (typeof actions === 'object') {
      if (actions.text || actions.detail || actions.action) {
        return String(actions.text || actions.detail || actions.action);
      }
      const parts = Object.keys(actions).map((key) => {
        const value = formatActionItem(actions[key]);
        return value ? `${key}：${value}` : '';
      }).filter(Boolean);
      return parts.length ? parts.join('；') : '—';
    }
    return String(actions);
  }

  function renderPagination() {
    const totalPages = Math.max(1, Math.ceil(state.total / Math.max(1, state.pageSize)));
    $('page-info').textContent = `第 ${state.page} / ${totalPages} 页 · 共 ${state.total} 个案件`;
    $('page-prev').disabled = state.page <= 1;
    $('page-next').disabled = state.page >= totalPages;
    setHidden($('pagination'), state.total <= 0);
  }

  function renderSearchResults() {
    const body = $('search-results-body');
    clear(body);
    const items = state.cases || [];
    const summaryParts = [`第 ${state.page} 页`, `共 ${state.total} 个案件`];
    if (state.query) summaryParts.unshift(`搜索“${state.query}”`);
    $('search-summary').textContent = summaryParts.join(' · ');

    items.forEach((item) => {
      const data = item || {};
      const caseId = String(data.case_id || data.id || '');
      const neededData = neededSummaryForCase(data, { job: data.job });
      const isSaving = state.neededSaving.has(caseId);
      const row = document.createElement('tr');

      const neededCell = document.createElement('td');
      const neededWrap = el('div', 'needed-cell');
      const toggleLabel = el('label', 'needed-toggle');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = neededData.info.needed;
      checkbox.disabled = isSaving || data.can_edit === false || !caseId;
      checkbox.setAttribute('aria-label', `设置案件 ${data.case_number || data.name || caseId} 需办`);
      checkbox.addEventListener('change', () => {
        toggleNeeded(caseId, checkbox.checked, neededData.info.state_version, false);
      });
      toggleLabel.appendChild(checkbox);
      toggleLabel.appendChild(el('span', '', '需办'));
      neededWrap.appendChild(toggleLabel);
      neededWrap.appendChild(el('span', 'needed-state', neededData.label));
      const feedback = el('span', 'row-feedback');
      if (isSaving) {
        feedback.textContent = '正在保存…';
      } else if (state.rowNotices.has(caseId)) {
        const notice = state.rowNotices.get(caseId);
        feedback.textContent = notice.text;
        if (notice.tone === 'error') feedback.classList.add('is-error');
        if (notice.tone === 'success') feedback.classList.add('is-success');
      }
      neededWrap.appendChild(feedback);
      neededCell.appendChild(neededWrap);
      row.appendChild(neededCell);

      const caseCell = document.createElement('td');
      const link = el('button', 'case-link', data.name || data.case_id || '未命名案件');
      link.type = 'button';
      link.addEventListener('click', () => openCase(caseId));
      caseCell.appendChild(link);
      const numberLine = data.case_number ? `${data.case_number}` : '';
      const idLine = caseId ? `ID ${caseId}` : '';
      caseCell.appendChild(el('span', 'case-id', [numberLine, idLine].filter(Boolean).join(' · ')));
      row.appendChild(caseCell);

      const partiesText = Array.isArray(data.parties) ? data.parties.join('、') : textOrDash(data.parties);
      row.appendChild(el('td', '', partiesText));

      const scanCell = document.createElement('td');
      const scanStack = el('div', 'cell-stack');
      const scanInfo = data.scan_status ? statusInfo(data.scan_status, SCAN_STATUS_LABELS) : null;
      if (scanInfo) {
        const pillLine = el('div');
        appendPill(pillLine, scanInfo.label, scanInfo.tone);
        scanStack.appendChild(pillLine);
      }
      const scannedFiles = data.scanned_files !== undefined ? data.scanned_files : 0;
      const scannedPages = data.scanned_pages !== undefined ? data.scanned_pages : 0;
      const ocrPages = data.ocr_pages !== undefined ? data.ocr_pages : 0;
      scanStack.appendChild(el('span', 'cell-sub', `${scannedFiles} 份 · ${scannedPages} 页`));
      scanStack.appendChild(el('span', 'cell-sub', `OCR 可复用 ${ocrPages} 页`));
      scanCell.appendChild(scanStack);
      row.appendChild(scanCell);

      const resultCell = document.createElement('td');
      const resultStack = el('div', 'cell-stack');
      const resultInfo = data.result_status ? statusInfo(data.result_status, RESULT_STATUS_LABELS) : { label: '无成果', tone: 'neutral' };
      const resultPillLine = el('div');
      appendPill(resultPillLine, resultInfo.label, resultInfo.tone);
      resultStack.appendChild(resultPillLine);
      if (data.processing_status) {
        const processInfo = statusInfo(data.processing_status, PROCESSING_STATUS_LABELS);
        resultStack.appendChild(el('span', 'cell-sub', `处理：${processInfo.label}`));
      }
      resultCell.appendChild(resultStack);
      row.appendChild(resultCell);

      const jobCell = document.createElement('td');
      const jobStack = el('div', 'cell-stack');
      const jobSource = data.job || data.processing_status;
      if (jobSource) {
        const jobInfo = statusInfo(jobSource, PROCESSING_STATUS_LABELS);
        const jobPillLine = el('div');
        appendPill(jobPillLine, jobInfo.label, jobInfo.tone);
        jobStack.appendChild(jobPillLine);
        const currentUnit = data.job ? (data.job.current_unit || data.job.current_stage) : '';
        if (currentUnit) jobStack.appendChild(el('span', 'cell-sub', formatValue(currentUnit)));
      } else {
        jobStack.appendChild(el('span', 'cell-sub', '—'));
      }
      jobStack.appendChild(el('span', 'cell-sub', neededData.label));
      jobCell.appendChild(jobStack);
      row.appendChild(jobCell);

      const recentCell = document.createElement('td');
      const recentStack = el('div', 'cell-stack');
      const revision = data.revision_id || data.latest_revision_id || data.result_revision_id ||
        (data.result && typeof data.result === 'object' ? (data.result.revision_id || data.result.status) : '');
      recentStack.appendChild(el('span', '', revision ? `修订 ${formatValue(revision)}` : '—'));
      const lastTime = data.last_progress_at || (data.job && data.job.last_progress_at) || data.marked_at || '';
      if (lastTime) recentStack.appendChild(el('span', 'cell-sub', formatValue(lastTime)));
      recentCell.appendChild(recentStack);
      row.appendChild(recentCell);

      body.appendChild(row);
    });
  }

  function rememberCases(items) {
    (items || []).forEach((item) => {
      const caseId = String(item.case_id || item.id || '');
      if (caseId) state.caseCache.set(caseId, item);
    });
  }

  function caseMatches(item, query) {
    const haystack = [
      item.case_id,
      item.id,
      item.case_number,
      item.name,
      ...(Array.isArray(item.parties) ? item.parties : [item.parties])
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(query.toLowerCase());
  }

  function localCaseSuggestions(query) {
    return Array.from(state.caseCache.values())
      .filter((item) => caseMatches(item, query))
      .sort((left, right) => {
        const leftName = String(left.name || left.case_number || '').toLowerCase();
        const rightName = String(right.name || right.case_number || '').toLowerCase();
        const target = query.toLowerCase();
        return Number(rightName.startsWith(target)) - Number(leftName.startsWith(target));
      })
      .slice(0, 6);
  }

  function hideSuggestions() {
    setHidden($('case-suggestions'), true);
    $('search-input').setAttribute('aria-expanded', 'false');
    $('search-input').removeAttribute('aria-activedescendant');
    state.activeSuggestion = -1;
  }

  function chooseSuggestion(item) {
    $('search-input').value = item.name || item.case_number || item.case_id || '';
    hideSuggestions();
    loadCases(1);
  }

  function renderSuggestions(items, emptyText = '无匹配候选') {
    const panel = $('case-suggestions');
    clear(panel);
    state.suggestionItems = items || [];
    state.activeSuggestion = -1;
    if (!state.suggestionItems.length) {
      panel.appendChild(el('div', 'case-suggestion-empty', emptyText));
    } else {
      state.suggestionItems.forEach((item, index) => {
        const button = el('button', 'case-suggestion');
        button.type = 'button';
        button.id = `case-suggestion-${index}`;
        button.setAttribute('role', 'option');
        const main = el('span', 'case-suggestion-main');
        main.appendChild(el('span', 'case-suggestion-name', item.name || item.case_id || '未命名案件'));
        const parties = Array.isArray(item.parties) ? item.parties.join('、') : (item.parties || '当事人待补充');
        main.appendChild(el('span', 'case-suggestion-meta', `${item.case_number || '案号待补充'} · ${parties}`));
        button.appendChild(main);
        button.appendChild(el('span', 'case-suggestion-scan', `${item.scanned_files || 0} 份 / ${item.scanned_pages || 0} 页`));
        button.addEventListener('mousedown', (event) => event.preventDefault());
        button.addEventListener('click', () => chooseSuggestion(item));
        panel.appendChild(button);
      });
    }
    setHidden(panel, false);
    $('search-input').setAttribute('aria-expanded', 'true');
  }

  function refreshLocalSuggestions() {
    const query = $('search-input').value.trim();
    if (!query) {
      hideSuggestions();
      return;
    }
    renderSuggestions(localCaseSuggestions(query), '正在查找候选…');
  }

  async function loadRemoteSuggestions(query) {
    const seq = ++state.suggestionSeq;
    try {
      const data = await apiFetch(API.cases(query, 1, 8));
      if (seq !== state.suggestionSeq || $('search-input').value.trim() !== query) return;
      rememberCases(data && data.items);
      renderSuggestions(localCaseSuggestions(query));
    } catch (error) {
      if (seq === state.suggestionSeq && $('search-input').value.trim() === query && !localCaseSuggestions(query).length) {
        renderSuggestions([], '候选暂时不可用，可按 Enter 搜索');
      }
    }
  }

  function queueSuggestions() {
    refreshLocalSuggestions();
    if (state.suggestionTimer) window.clearTimeout(state.suggestionTimer);
    const query = $('search-input').value.trim();
    if (!query) return;
    state.suggestionTimer = window.setTimeout(() => loadRemoteSuggestions(query), 100);
  }

  function moveSuggestion(delta) {
    if ($('case-suggestions').hidden || !state.suggestionItems.length) return;
    state.activeSuggestion = (state.activeSuggestion + delta + state.suggestionItems.length) % state.suggestionItems.length;
    const buttons = $('case-suggestions').querySelectorAll('.case-suggestion');
    buttons.forEach((button, index) => button.classList.toggle('is-active', index === state.activeSuggestion));
    const active = buttons[state.activeSuggestion];
    if (active) {
      $('search-input').setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    }
  }

  async function loadCases(page, options = {}) {
    const targetPage = Math.max(1, Number(page) || 1);
    const query = $('search-input').value.trim();
    state.query = query;
    state.page = targetPage;
    const seq = ++state.searchSeq;
    if (!options.quiet) {
      setHidden($('search-loading'), false);
      setHidden($('search-error'), true);
      setHidden($('search-empty'), true);
      setHidden($('search-results-wrap'), true);
    }
    $('search-submit').disabled = true;
    try {
      const data = await apiFetch(API.cases(state.query, state.page, state.pageSize));
      if (seq !== state.searchSeq) return;
      const items = data && Array.isArray(data.items) ? data.items : [];
      rememberCases(items);
      state.cases = items;
      state.total = Number(data && data.total !== undefined && data.total !== null ? data.total : items.length);
      if (!Number.isFinite(state.total)) state.total = items.length;
      state.page = Number(data && data.page ? data.page : state.page) || 1;
      state.pageSize = Number(data && data.page_size ? data.page_size : state.pageSize) || 20;
      state.searchLoaded = true;
      setHidden($('search-loading'), true);
      setHidden($('search-error'), true);
      clear($('search-error'));
      if (!items.length) {
        setHidden($('search-empty'), false);
        setHidden($('search-results-wrap'), true);
      } else {
        setHidden($('search-empty'), true);
        setHidden($('search-results-wrap'), false);
        renderSearchResults();
        renderPagination();
      }
    } catch (error) {
      if (seq !== state.searchSeq) return;
      setHidden($('search-loading'), true);
      setHidden($('search-empty'), true);
      setHidden($('search-results-wrap'), true);
      showStateError($('search-error'), `搜索失败：${error.message}`, () => loadCases(state.page));
      setHidden($('search-error'), false);
    } finally {
      if (seq === state.searchSeq) $('search-submit').disabled = false;
    }
  }

  async function toggleNeeded(caseId, needed, expectedVersion, fromDetail) {
    if (!caseId || state.neededSaving.has(caseId)) return;
    if (!needed) {
      const caseObj = fromDetail
        ? state.overview
        : (state.cases || []).find((item) => String(item.case_id || item.id) === String(caseId));
      const job = caseObj && caseObj.job;
      const jobState = rawStatusText((job && job.state) || (caseObj && caseObj.processing_status)).toLowerCase();
      const active = job
        ? ['queued', 'running', 'waiting_material'].includes(jobState)
        : ['queued', 'running'].includes(jobState);
      const message = active
        ? '取消需办将暂停当前后台任务，正在执行的工作单元会在安全检查点结束。工作台原卷、已有两表、历史修订和导出文件均会保留。确定取消吗？'
        : '取消需办只停止后续自动整理，不会删除或修改工作台原卷、已有两表及历史修订。确定取消吗？';
      if (!window.confirm(message)) {
        if (fromDetail) renderHeader();
        else renderSearchResults();
        return;
      }
    }
    state.neededSaving.add(caseId);
    state.rowNotices.delete(caseId);
    if (fromDetail) {
      state.actionMessage = { text: '正在保存需办状态…', tone: '' };
      renderHeader();
    } else {
      renderSearchResults();
    }
    try {
      const data = await apiFetch(API.needed(caseId), {
        method: 'PUT',
        body: { needed: Boolean(needed), expected_version: Number(expectedVersion) || 0 }
      });
      const saved = data && data.needed !== undefined ? normalizeNeeded(data.needed).needed : Boolean(needed);
      const pendingSync = Boolean(data && data.processing_synced === false);
      const pendingWarning = data && data.warning ? String(data.warning) : '';
      const message = pendingSync
        ? `需办状态已保存，后台任务同步待重试，已刷新最新状态。${pendingWarning ? pendingWarning : ''}`
        : (saved
          ? '已勾选需办，系统将读取已扫描案卷并在后台渐进整理；已有原卷和历史修订保持保留。'
          : '已取消需办，后台任务在检查点暂停；原卷、已有两表、历史修订和导出文件均保留。');
      state.neededSaving.delete(caseId);
      if (fromDetail) {
        state.actionMessage = { text: message, tone: pendingSync ? 'error' : 'success' };
      } else {
        state.rowNotices.set(caseId, {
          text: pendingSync ? '需办已保存，任务同步待重试' : (saved ? '需办已保存' : '已取消需办'),
          tone: pendingSync ? 'error' : 'success'
        });
      }
      showGlobalStatus(message, pendingSync ? 'error' : 'success');
      if (fromDetail && state.selectedCaseId === caseId) {
        await loadDetail(caseId, { silent: true });
      } else if (!fromDetail) {
        await loadCases(state.page, { quiet: true });
      }
    } catch (error) {
      state.neededSaving.delete(caseId);
      if (isConflictError(error)) {
        const detailText = error.message ? `（${error.message}）` : '';
        const text = `并发冲突：该案件需办状态版本已变化，已刷新最新版本，请确认后重试。${detailText}`;
        if (fromDetail) {
          state.actionMessage = { text, tone: 'error' };
        } else {
          state.rowNotices.set(caseId, { text: '并发冲突：状态版本已变化，已刷新', tone: 'error' });
        }
        showGlobalStatus(text, 'error');
        if (fromDetail && state.selectedCaseId === caseId) {
          await loadDetail(caseId, { silent: true });
        } else {
          await loadCases(state.page, { quiet: true });
        }
      } else {
        const text = `需办状态保存失败或待确认：${error.message}；已刷新最新状态，请核对后重试。`;
        state.neededSaving.delete(caseId);
        if (fromDetail) {
          state.actionMessage = { text, tone: 'error' };
        } else {
          state.rowNotices.set(caseId, { text: '需办状态保存失败或待确认，已刷新', tone: 'error' });
        }
        showGlobalStatus(text, 'error');
        if (fromDetail && state.selectedCaseId === caseId) {
          await loadDetail(caseId, { silent: true });
        } else if (!fromDetail) {
          await loadCases(state.page, { quiet: true });
        } else {
          renderHeader();
        }
      }
    }
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function schedulePoll(delay) {
    stopPolling();
    if (!state.selectedCaseId || document.hidden) return;
    if (!isJobActive(state.job)) return;
    state.pollTimer = setTimeout(pollJobOnce, delay === undefined ? 2500 : delay);
  }

  async function pollJobOnce() {
    state.pollTimer = null;
    const caseId = state.selectedCaseId;
    const job = state.job;
    if (!caseId || !job || !job.job_id || !isJobActive(job)) return;
    try {
      const data = await apiFetch(API.job(job.job_id));
      if (state.selectedCaseId !== caseId) return;
      if (data && data.job) state.job = data.job;
      if (data && Array.isArray(data.units)) state.units = data.units;
      state.jobError = null;
      renderHeader();
      renderOverview();
      renderJob();
      if (!isJobActive(state.job)) {
        await loadDetail(caseId, { silent: true });
      } else {
        schedulePoll();
      }
    } catch (error) {
      if (state.selectedCaseId !== caseId) return;
      state.jobError = error.message;
      renderJob();
      schedulePoll(5000);
    }
  }

  function clearReviewConfirmation() {
    const reviewer = $('reviewer-input');
    const confirm = $('review-confirm');
    if (reviewer) reviewer.value = '';
    if (confirm) confirm.checked = false;
    state.reviewTarget = null;
    state.reviewSubmitting = false;
  }

  function matchesReviewTarget(target) {
    return Boolean(target && target.caseId === state.selectedCaseId &&
      state.tables && target.revisionId === state.tables.revision_id);
  }

  function resetReviewInputs() {
    clearReviewConfirmation();
    state.reviewMessage = null;
    state.exporting = null;
  }

  function resetDetailMessages() {
    state.actionMessage = null;
    state.jobError = null;
    state.materialsError = null;
    state.tablesError = null;
    state.tablesLoading = false;
    state.jobLoading = false;
    state.materialsLoading = false;
    state.busyAction = null;
  }

  async function loadDetail(caseId, options = {}) {
    if (!caseId) return;
    const seq = ++state.detailSeq;
    stopPolling();
    const previousCase = state.selectedCaseId;
    if (previousCase !== caseId) {
      resetReviewInputs();
      closePreview();
    }
    state.selectedCaseId = caseId;
    state.actionMessage = options.silent ? state.actionMessage : null;
    if (!options.silent) {
      resetDetailMessages();
      state.reviewMessage = null;
    }
    $('search-view').hidden = true;
    $('detail-view').hidden = false;
    $('back-to-search').hidden = false;
    if (!options.silent && options.updateHash !== false) {
      const hash = `#case=${encodeURIComponent(caseId)}`;
      if (location.hash !== hash) {
        history.pushState({ caseId }, '', hash);
      }
    }
    if (!options.silent) {
      setHidden($('detail-loading'), false);
      setHidden($('detail-error'), true);
      setHidden($('detail-content'), true);
    }

    const overviewPromise = apiFetch(API.overview(caseId))
      .then((data) => ({ ok: true, data }))
      .catch((error) => ({ ok: false, error }));
    const materialsPromise = apiFetch(API.materials(caseId))
      .then((data) => ({ ok: true, data }))
      .catch((error) => ({ ok: false, error }));
    const tablesPromise = apiFetch(API.tables(caseId))
      .then((data) => ({ ok: true, data }))
      .catch((error) => ({ ok: false, error }));

    const results = await Promise.all([overviewPromise, materialsPromise, tablesPromise]);
    if (seq !== state.detailSeq) return;
    const overviewRes = results[0];
    const materialsRes = results[1];
    const tablesRes = results[2];

    if (!overviewRes.ok) {
      clearReviewConfirmation();
      state.tablesLoading = false;
      if (options.silent) {
        state.tablesError = overviewRes.error.message;
        renderReview();
        showGlobalStatus(`刷新案件失败：${overviewRes.error.message}`, 'error');
        return;
      }
      setHidden($('detail-loading'), true);
      showStateError($('detail-error'), `案件加载失败：${overviewRes.error.message}`, () => loadDetail(caseId));
      setHidden($('detail-error'), false);
      setHidden($('detail-content'), true);
      return;
    }

    state.overview = overviewRes.data || {};
    const overviewMaterials = Array.isArray(state.overview.materials) ? state.overview.materials : [];
    if (materialsRes.ok) {
      const fetched = materialsRes.data && Array.isArray(materialsRes.data.items) ? materialsRes.data.items : [];
      state.materials = fetched;
      state.materialsError = null;
    } else {
      state.materials = overviewMaterials;
      state.materialsError = materialsRes.error ? materialsRes.error.message : null;
    }

    if (tablesRes.ok) {
      state.tables = tablesRes.data || null;
      state.tablesLoaded = true;
      state.tablesError = null;
    } else if (tablesRes.error && Number(tablesRes.error.status) === 404) {
      state.tables = null;
      state.tablesLoaded = true;
      state.tablesError = null;
    } else {
      state.tables = null;
      state.tablesLoaded = true;
      state.tablesError = tablesRes.error ? tablesRes.error.message : '加载失败';
    }
    state.tablesLoading = false;

    state.job = state.overview.job || null;
    state.units = [];
    state.jobError = null;
    state.jobLoading = Boolean(state.job && state.job.job_id);
    if (state.job && state.job.job_id) {
      // 静默刷新还要等待任务详情。两表和复核对象须同时切换，期间不能沿用旧勾选。
      if (options.silent) {
        renderTables();
        renderReview();
      }
      renderJob();
      try {
        const jobData = await apiFetch(API.job(state.job.job_id));
        if (seq !== state.detailSeq) return;
        if (jobData && jobData.job) state.job = jobData.job;
        state.units = Array.isArray(jobData && jobData.units) ? jobData.units : [];
      } catch (error) {
        if (seq !== state.detailSeq) return;
        state.jobError = error.message;
      } finally {
        state.jobLoading = false;
      }
    }

    setHidden($('detail-loading'), true);
    setHidden($('detail-error'), true);
    setHidden($('detail-content'), false);
    renderDetail();
    schedulePoll();
  }

  function renderDetail() {
    renderHeader();
    renderOverview();
    renderMaterialsTab();
    renderJob();
    renderTables();
    renderReview();
    setActiveTab(state.activeTab);
  }

  function renderHeader() {
    const overview = state.overview || {};
    const caseObj = overview.case || {};
    const caseId = caseObj.case_id || state.selectedCaseId || '';
    $('detail-case-number').textContent = caseObj.case_number || caseId || '—';
    $('detail-case-name').textContent = caseObj.name || caseId || '未命名案件';

    const neededSummary = neededSummaryForCase(caseObj, {
      needed: overview.needed !== undefined && overview.needed !== null ? overview.needed : caseObj.needed,
      job: state.job
    });
    setPill($('detail-needed-badge'), neededSummary.label, neededSummary.tone);
    if (state.job) {
      const jobInfo = statusInfo(state.job.state, JOB_STATE_LABELS);
      setPill($('detail-job-badge'), jobInfo.label, jobInfo.tone);
    } else {
      setPill($('detail-job-badge'), '未启动任务', 'neutral');
    }
    const resultInfo = currentResultStatusInfo();
    setPill($('detail-result-badge'), resultInfo.label, resultInfo.tone);

    const parties = Array.isArray(caseObj.parties) ? caseObj.parties.join('、') : textOrDash(caseObj.parties);
    const metaParts = [
      `当事人：${parties}`,
      `已扫描案卷 ${caseObj.scanned_files !== undefined ? caseObj.scanned_files : 0} 份 · ${caseObj.scanned_pages !== undefined ? caseObj.scanned_pages : 0} 页`,
      `OCR 可复用 ${caseObj.ocr_pages !== undefined ? caseObj.ocr_pages : 0} 页`,
      `案件 ID：${caseId || '—'}`
    ];
    if (caseObj.can_edit === false) metaParts.push('只读');
    $('detail-case-meta').textContent = metaParts.join(' · ');

    const canEdit = caseObj.can_edit !== false;
    const busy = Boolean(state.busyAction);
    const neededEnabled = Boolean(neededSummary.info.needed);
    const neededToggle = $('detail-needed-toggle');
    neededToggle.checked = neededSummary.info.needed;
    neededToggle.disabled = !canEdit || busy || state.neededSaving.has(caseId);

    const job = state.job;
    $('btn-sync').disabled = !canEdit || busy || !neededEnabled;
    const canPause = isJobPausable(job);
    const canResume = isJobResumable(job, neededEnabled);
    const canRetry = isJobRetryable(job, neededEnabled);
    $('btn-pause').disabled = !canEdit || busy || !job || !canPause;
    $('btn-resume').disabled = !canEdit || busy || !job || !canResume;
    $('btn-retry').disabled = !canEdit || busy || !job || !canRetry;
    $('btn-pause').title = !canEdit
      ? '当前案件为只读'
      : (!job ? '尚未启动后台任务' : (canPause ? '暂停任务，当前单元在安全检查点结束' : '当前任务不在可暂停状态'));
    $('btn-resume').title = canResume
      ? '继续暂停的后台任务'
      : jobActionBlockedReason(job, 'resume', neededEnabled, canEdit);
    $('btn-retry').title = canRetry
      ? '重试失败单元及其失效下游'
      : jobActionBlockedReason(job, 'retry', neededEnabled, canEdit);
    $('btn-sync').title = !canEdit
      ? '当前案件只读'
      : (!neededEnabled ? '请先勾选需办后再同步变更' : '同步工作台案卷变更');
    const fallbackMessage = !canEdit ? '当前案件为只读，需办与后台操作已关闭。' : '';
    applyInlineMessage($('detail-action-message'), state.actionMessage, fallbackMessage);
  }

  function renderOverview() {
    const overview = state.overview || {};
    const caseObj = overview.case || {};
    const cards = $('overview-cards');
    clear(cards);

    const resultInfo = currentResultStatusInfo();
    const job = state.job;
    const jobInfo = job ? statusInfo(job.state, JOB_STATE_LABELS) : { label: '未启动', tone: 'neutral' };
    const neededSummary = neededSummaryForCase(caseObj, {
      needed: overview.needed !== undefined && overview.needed !== null ? overview.needed : caseObj.needed,
      job
    });
    const counters = job && job.counters && typeof job.counters === 'object' ? job.counters : {};
    const failedCount = findCounter(counters, ['failed', 'fail', 'error', 'errors', 'model_failed']);
    const scannedFiles = caseObj.scanned_files !== undefined ? caseObj.scanned_files : 0;
    const scannedPages = caseObj.scanned_pages !== undefined ? caseObj.scanned_pages : 0;
    const ocrPages = caseObj.ocr_pages !== undefined ? caseObj.ocr_pages : 0;
    const currentStage = job ? stageLabel(job.current_stage) : '—';
    const revisionText = state.tables && state.tables.revision_id
      ? `修订 ${state.tables.revision_id}`
      : (overview.result && overview.result.revision_id ? `修订 ${overview.result.revision_id}` : '暂无修订');

    cards.appendChild(makeStatusMetricCard('整理状态', resultInfo, revisionText));
    cards.appendChild(makeStatusMetricCard('后台任务', jobInfo, job && job.current_stage ? `阶段：${currentStage}` : '尚未启动后台任务'));
    cards.appendChild(makeMetricCard('当前阶段', currentStage, job && job.current_unit ? `单元：${formatValue(job.current_unit)}` : ''));
    cards.appendChild(makeStatusMetricCard('需办状态', neededSummary, neededSummary.status_raw ? `有效状态：${neededSummary.status_label}` : ''));
    cards.appendChild(makeMetricCard('已扫描案卷', `${scannedFiles} 份 / ${scannedPages} 页`, `OCR 可复用 ${ocrPages} 页`));
    cards.appendChild(makeMetricCard(
      '失败数量',
      failedCount === null ? '0' : String(failedCount),
      job && job.error_summary ? formatValue(job.error_summary) : (job && job.last_progress_at ? `最近推进：${formatValue(job.last_progress_at)}` : '')
    ));

    const neededList = $('overview-needed-list');
    clear(neededList);
    const neededInfo = neededSummary.info;
    appendKv(neededList, '需办开关', neededInfo.needed ? '已勾选' : '未勾选');
    appendKv(neededList, '有效状态', neededSummary.status_raw
      ? neededSummary.status_label
      : (neededInfo.needed ? '等待后台状态' : '未启用'));
    appendKv(neededList, '状态版本', String(neededInfo.state_version));
    appendKv(neededList, '任务同步', neededInfo.apply_pending
      ? (neededInfo.apply_error ? `待重试：${neededInfo.apply_error}` : '待重试')
      : '已同步');
    appendKv(neededList, '标记人', textOrDash(neededInfo.marked_by));
    appendKv(neededList, '标记时间', textOrDash(neededInfo.marked_at));
    appendKv(neededList, '任务 ID', textOrDash(job && job.job_id));
    appendKv(neededList, '快照 ID', textOrDash(job && job.snapshot_id));
    appendKv(neededList, '当前单元', job && job.current_unit ? formatValue(job.current_unit) : '—');
    appendKv(neededList, '最近推进', job && job.last_progress_at ? formatValue(job.last_progress_at) : '—');

    $('overview-materials-summary').textContent = `${state.materials.length} 份材料 · ${scannedPages} 页`;
    const materialCards = $('overview-materials-cards');
    clear(materialCards);
    materialCards.appendChild(makeMetricCard('已扫描文件', String(scannedFiles), '来自工作台案卷', true));
    materialCards.appendChild(makeMetricCard('已扫描页', String(scannedPages), '原始页数', true));
    materialCards.appendChild(makeMetricCard('OCR 可复用页', String(ocrPages), '不重复 OCR 整卷', true));
    const failedMaterials = state.materials.filter((material) => {
      const scan = rawStatusText(material && material.scan_status).toLowerCase();
      const ocr = rawStatusText(material && material.ocr_status).toLowerCase();
      return scan === 'failed' || ocr === 'failed';
    }).length;
    materialCards.appendChild(makeMetricCard('异常材料', String(failedMaterials), '扫描或 OCR 异常', true));

    const emptyBox = $('overview-materials-empty');
    const wrap = $('overview-materials-wrap');
    const body = $('overview-materials-body');
    clear(body);
    if (!state.materials.length) {
      if (state.materialsError) {
        emptyBox.textContent = `案卷加载失败：${state.materialsError}`;
        emptyBox.classList.remove('state-empty');
        emptyBox.classList.add('state-error');
      } else {
        emptyBox.textContent = '该案件暂无可读取案卷，等待工作台扫描完成。';
        emptyBox.classList.add('state-empty');
        emptyBox.classList.remove('state-error');
      }
      setHidden(emptyBox, false);
      setHidden(wrap, true);
    } else {
      setHidden(emptyBox, true);
      setHidden(wrap, false);
      state.materials.forEach((material) => {
        const row = document.createElement('tr');
        const name = material.name || material.material_id || '未命名材料';
        const nameCell = document.createElement('td');
        nameCell.appendChild(el('div', '', name));
        if (material.material_id) nameCell.appendChild(el('span', 'case-id', material.material_id));
        row.appendChild(nameCell);
        row.appendChild(el('td', '', textOrDash(material.file_version)));
        row.appendChild(el('td', '', textOrDash(material.page_count)));
        const scanCell = document.createElement('td');
        const scanInfo = statusInfo(material.scan_status || '', SCAN_STATUS_LABELS);
        appendPill(scanCell, scanInfo.label, scanInfo.tone);
        row.appendChild(scanCell);
        const ocrCell = document.createElement('td');
        const ocrInfo = statusInfo(material.ocr_status || '', OCR_STATUS_LABELS);
        appendPill(ocrCell, ocrInfo.label, ocrInfo.tone);
        row.appendChild(ocrCell);
        const actionCell = document.createElement('td');
        actionCell.appendChild(materialPreviewButton(material));
        row.appendChild(actionCell);
        body.appendChild(row);
      });
    }
  }

  function materialPreviewButton(material) {
    const button = el('button', 'btn btn-secondary btn-sm', '查看原件');
    button.type = 'button';
    const pageCount = Number(material && material.page_count);
    if (!material || !material.material_id || !Number.isFinite(pageCount) || pageCount <= 0) {
      button.disabled = true;
      button.title = '该材料暂无可用页图或页码';
    } else {
      button.addEventListener('click', () => {
        openPreview({
          material_id: material.material_id,
          name: material.name,
          page_no: 1
        }, '案卷原件');
      });
    }
    return button;
  }

  function renderMaterialsTab() {
    const loading = $('materials-loading');
    const errorBox = $('materials-error');
    const emptyBox = $('materials-empty');
    const wrap = $('materials-wrap');
    const body = $('materials-body');
    clear(body);
    clear(errorBox);
    setHidden(loading, !state.materialsLoading);
    $('materials-refresh').disabled = state.materialsLoading;

    if (state.materialsError) {
      showStateError(errorBox, `案卷加载失败：${state.materialsError}`, refreshMaterials);
      setHidden(errorBox, false);
    } else {
      setHidden(errorBox, true);
    }

    if (!state.materials.length) {
      setHidden(emptyBox, state.materialsLoading);
      setHidden(wrap, true);
      return;
    }
    setHidden(emptyBox, true);
    setHidden(wrap, false);
    state.materials.forEach((material) => {
      const row = document.createElement('tr');
      const nameCell = document.createElement('td');
      nameCell.appendChild(el('div', '', material.name || '未命名材料'));
      row.appendChild(nameCell);
      row.appendChild(el('td', '', textOrDash(material.material_id)));
      row.appendChild(el('td', '', textOrDash(material.file_version)));
      row.appendChild(el('td', '', textOrDash(material.page_count)));
      const scanCell = document.createElement('td');
      const scanInfo = statusInfo(material.scan_status || '', SCAN_STATUS_LABELS);
      appendPill(scanCell, scanInfo.label, scanInfo.tone);
      row.appendChild(scanCell);
      const ocrCell = document.createElement('td');
      const ocrInfo = statusInfo(material.ocr_status || '', OCR_STATUS_LABELS);
      appendPill(ocrCell, ocrInfo.label, ocrInfo.tone);
      row.appendChild(ocrCell);
      row.appendChild(el('td', '', textOrDash(material.ocr_version)));
      const actionCell = document.createElement('td');
      actionCell.appendChild(materialPreviewButton(material));
      row.appendChild(actionCell);
      body.appendChild(row);
    });
  }

  async function refreshMaterials() {
    const caseId = state.selectedCaseId;
    if (!caseId || state.materialsLoading) return;
    state.materialsLoading = true;
    state.materialsError = null;
    renderMaterialsTab();
    try {
      const data = await apiFetch(API.materials(caseId));
      if (state.selectedCaseId !== caseId) return;
      state.materials = data && Array.isArray(data.items) ? data.items : [];
    } catch (error) {
      if (state.selectedCaseId !== caseId) return;
      state.materialsError = error.message;
    } finally {
      if (state.selectedCaseId === caseId) {
        state.materialsLoading = false;
        renderMaterialsTab();
        renderOverview();
      }
    }
  }

  function formatPauseReason(value) {
    const key = rawStatusText(value).toLowerCase();
    if (!key) return '—';
    return PAUSE_REASON_LABELS[key] || formatValue(value);
  }

  function formatJobCheckpoint(job) {
    if (!job) return '—';
    const checkpoint = job.last_checkpoint !== undefined && job.last_checkpoint !== null
      ? job.last_checkpoint
      : job.checkpoint;
    if (checkpoint === undefined || checkpoint === null || checkpoint === '') return '—';
    if (typeof checkpoint !== 'object' || Array.isArray(checkpoint)) {
      return formatValue(checkpoint);
    }
    const parts = [];
    const unitId = checkpoint.unit_id || checkpoint.unitId;
    const kind = checkpoint.kind || checkpoint.type;
    const materialId = checkpoint.material_id || checkpoint.materialId;
    const revisionId = checkpoint.revision_id || checkpoint.revisionId;
    const finishedAt = checkpoint.finished_at || checkpoint.finishedAt;
    if (unitId) parts.push(`单元 ${unitId}`);
    if (kind) parts.push(`类型 ${formatValue(kind)}`);
    if (materialId) parts.push(`材料 ${materialId}`);
    if (revisionId) parts.push(`修订 ${revisionId}`);
    if (finishedAt) parts.push(`时间 ${formatValue(finishedAt)}`);
    if (checkpoint.state && !parts.length) parts.push(formatValue(checkpoint.state));
    return parts.length ? parts.join(' · ') : formatValue(checkpoint);
  }

  function renderJob() {
    const loading = $('job-loading');
    const errorBox = $('job-error');
    const emptyBox = $('job-empty');
    const content = $('job-content');
    clear(errorBox);
    setHidden(loading, !state.jobLoading);

    if (state.jobError) {
      showStateError(errorBox, `后台任务加载失败：${state.jobError}`, loadJobOnly);
      setHidden(errorBox, false);
    } else {
      setHidden(errorBox, true);
    }

    const job = state.job;
    if (!job) {
      setHidden(emptyBox, !state.jobLoading && !state.jobError);
      setHidden(content, true);
      return;
    }
    setHidden(emptyBox, true);
    setHidden(content, false);

    const metrics = $('job-metrics');
    clear(metrics);
    const jobInfo = statusInfo(job.state, JOB_STATE_LABELS);
    metrics.appendChild(makeStatusMetricCard('任务状态', jobInfo, job.job_id ? `任务 ${job.job_id}` : ''));
    metrics.appendChild(makeMetricCard('当前阶段', stageLabel(job.current_stage), job.current_stage ? `原始值：${rawStatusText(job.current_stage)}` : ''));
    metrics.appendChild(makeMetricCard('当前单元', job.current_unit ? formatValue(job.current_unit) : '—', '', true));
    metrics.appendChild(makeMetricCard('当前快照', textOrDash(job.snapshot_id), '', true));
    metrics.appendChild(makeMetricCard('最近推进', job.last_progress_at ? formatValue(job.last_progress_at) : '—', '', true));
    const counters = job.counters && typeof job.counters === 'object' ? job.counters : {};
    const counterKeys = Object.keys(counters);
    if (!counterKeys.length) {
      metrics.appendChild(makeMetricCard('计数', '暂无计数', '后台尚未返回计数器'));
    } else {
      counterKeys.forEach((key) => {
        metrics.appendChild(makeMetricCard(`计数 · ${counterLabel(key)}`, formatValue(counters[key]), key));
      });
    }

    const detailList = $('job-detail-list');
    clear(detailList);
    appendKv(detailList, '任务 ID', textOrDash(job.job_id));
    appendKv(detailList, '案件 ID', textOrDash(job.case_id || state.selectedCaseId));
    appendKv(detailList, '快照 ID', textOrDash(job.snapshot_id));
    appendKv(detailList, '当前阶段', job.current_stage ? `${stageLabel(job.current_stage)}（${rawStatusText(job.current_stage)}）` : '—');
    appendKv(detailList, '当前单元', job.current_unit ? formatValue(job.current_unit) : '—');
    appendKv(detailList, '暂停原因', job.pause_reason ? formatPauseReason(job.pause_reason) : '—');
    appendKv(detailList, '最近检查点', formatJobCheckpoint(job));
    const budget = job.model_task_budget && typeof job.model_task_budget === 'object'
      ? job.model_task_budget
      : null;
    if (budget) {
      appendKv(
        detailList,
        '模型任务预算',
        `已用 ${budget.used} / 上限 ${budget.limit}（唯一模型任务；每模型任务尝试上限 ${budget.max_attempts_per_unit}，跨任务累计）`
      );
      if (budget.recovery_condition && (budget.exhausted || job.pause_reason === 'model_task_limit')) {
        appendKv(detailList, '预算恢复条件', formatValue(budget.recovery_condition));
      }
    }
    if (job.resume_blocked_reason) {
      const resumeBlockedText = job.resume_blocked_message || JOB_CONFLICT_MESSAGES[job.resume_blocked_reason] || job.resume_blocked_reason;
      appendKv(detailList, '继续条件', formatValue(resumeBlockedText));
    }
    if (job.retry_blocked_reason) {
      const retryBlockedText = job.retry_blocked_message || JOB_CONFLICT_MESSAGES[job.retry_blocked_reason] || job.retry_blocked_reason;
      appendKv(detailList, '重试条件', formatValue(retryBlockedText));
    }
    appendKv(detailList, '最近推进', job.last_progress_at ? formatValue(job.last_progress_at) : '—');
    appendKv(detailList, '错误摘要', job.error_summary ? formatValue(job.error_summary) : '—');

    const errorSummary = $('job-error-summary');
    if (job.error_summary) {
      errorSummary.textContent = `失败与影响：${formatValue(job.error_summary)}`;
      setHidden(errorSummary, false);
    } else {
      errorSummary.textContent = '';
      setHidden(errorSummary, true);
    }

    const unitsEmpty = $('job-units-empty');
    const unitsWrap = $('job-units-wrap');
    const unitsBody = $('job-units-body');
    clear(unitsBody);
    const units = Array.isArray(state.units) ? state.units : [];
    if (!units.length) {
      setHidden(unitsEmpty, false);
      setHidden(unitsWrap, true);
      return;
    }
    setHidden(unitsEmpty, true);
    setHidden(unitsWrap, false);
    units.forEach((unit) => {
      const data = unit && typeof unit === 'object' ? unit : { unit_id: unit };
      const row = document.createElement('tr');
      row.appendChild(el('td', '', textOrDash(data.unit_id || data.id || data.key)));
      row.appendChild(el('td', '', formatValue(data.kind || data.type || data.stage || data.unit_type)));
      const statusCell = document.createElement('td');
      const unitState = data.state || data.status || '';
      if (unitState) {
        const unitInfo = statusInfo(unitState, PROCESSING_STATUS_LABELS);
        appendPill(statusCell, unitInfo.label, unitInfo.tone);
      } else {
        statusCell.textContent = '—';
      }
      row.appendChild(statusCell);
      const detail = data.error || data.error_summary || data.message || data.detail || data.name || data.title || '';
      row.appendChild(el('td', '', detail ? formatValue(detail) : '—'));
      unitsBody.appendChild(row);
    });
  }

  async function loadJobOnly() {
    const caseId = state.selectedCaseId;
    if (!caseId || state.jobLoading) return;
    const jobId = state.job && state.job.job_id;
    if (!jobId) {
      await loadDetail(caseId, { silent: true });
      return;
    }
    state.jobLoading = true;
    state.jobError = null;
    renderJob();
    try {
      const data = await apiFetch(API.job(jobId));
      if (state.selectedCaseId !== caseId) return;
      if (data && data.job) state.job = data.job;
      state.units = Array.isArray(data && data.units) ? data.units : [];
      renderDetail();
      schedulePoll();
    } catch (error) {
      if (state.selectedCaseId !== caseId) return;
      state.jobError = error.message;
    } finally {
      if (state.selectedCaseId === caseId) {
        state.jobLoading = false;
        renderJob();
        renderHeader();
        renderOverview();
      }
    }
  }

  async function runJobAction(action) {
    const caseId = state.selectedCaseId;
    const job = state.job;
    if (!caseId || state.busyAction) return;
    const labels = { pause: '暂停', resume: '继续', retry: '重试' };
    const label = labels[action] || action;
    if (!job || !job.job_id) {
      state.actionMessage = { text: '尚未启动后台任务。', tone: 'error' };
      renderHeader();
      return;
    }
    const request = API[action];
    if (typeof request !== 'function') return;
    state.busyAction = action;
    state.actionMessage = { text: `正在发送${label}请求…`, tone: '' };
    renderHeader();
    try {
      await apiFetch(request(job.job_id), { method: 'POST' });
      if (state.selectedCaseId !== caseId) return;
      state.busyAction = null;
      state.actionMessage = { text: `已发送${label}请求，正在刷新任务状态。`, tone: 'success' };
      showGlobalStatus(`已发送${label}请求。`, 'success');
      await loadDetail(caseId, { silent: true });
    } catch (error) {
      if (state.selectedCaseId !== caseId) return;
      state.busyAction = null;
      const status = Number(error && error.status);
      const isConflict = status === 409;
      const isForbidden = status === 403;
      const detail = error && (error.detail || (error.data && error.data.detail));
      const code = (detail && typeof detail === 'object' && detail.code) || (error && error.code) || '';
      let reason = '';
      if (detail && typeof detail === 'object') {
        reason = detail.message || JOB_CONFLICT_MESSAGES[code] || '';
      } else if (typeof detail === 'string') {
        reason = detail;
      }
      if (!reason) {
        reason = (code && JOB_CONFLICT_MESSAGES[code]) || (error && error.message) || '请稍后重试';
      }
      const text = `${label}失败：${reason}`;
      state.actionMessage = { text, tone: 'error' };
      showGlobalStatus(text, 'error');
      if (isConflict || isForbidden) {
        await loadDetail(caseId, { silent: true });
      } else {
        renderHeader();
      }
    } finally {
      if (state.selectedCaseId === caseId) {
        state.busyAction = null;
        renderHeader();
      }
    }
  }

  async function runSync() {
    const caseId = state.selectedCaseId;
    if (!caseId || state.busyAction) return;
    if (!currentNeeded().needed) {
      const message = '请先勾选需办后再同步变更。';
      state.actionMessage = { text: message, tone: 'error' };
      showGlobalStatus(message, 'error');
      renderHeader();
      return;
    }
    state.busyAction = 'sync';
    state.actionMessage = { text: '正在同步工作台案卷变更…', tone: '' };
    renderHeader();
    try {
      const data = await apiFetch(API.sync(caseId), { method: 'POST' });
      if (state.selectedCaseId !== caseId) return;
      const snapshot = data && data.snapshot;
      const job = data && data.job;
      const snapshotId = snapshot && (snapshot.snapshot_id || snapshot.material_snapshot_id || snapshot.id);
      const pendingSnapshot = data && (data.pending_snapshot || (snapshot && snapshot.pending_snapshot));
      const pendingSnapshotId = pendingSnapshot && (
        pendingSnapshot.snapshot_id || pendingSnapshot.material_snapshot_id || pendingSnapshot.id
      );
      const hasJob = Boolean(job && job.job_id);
      let message = '同步请求已处理。';
      if (pendingSnapshot) {
        message = pendingSnapshotId
          ? `已记录变更并排队，将在当前批次结束后处理（快照 ${pendingSnapshotId}）。`
          : '已记录变更并排队，将在当前批次结束后处理。';
      } else if (!snapshotId && !hasJob) {
        message = '当前无新增或变更的案卷，未创建空批次。';
      } else if (snapshotId) {
        message = `已同步案卷变更，快照 ${snapshotId}。`;
      } else if (hasJob) {
        message = `已同步案卷变更，后台任务 ${job.job_id}。`;
      }
      state.busyAction = null;
      state.actionMessage = { text: message, tone: 'success' };
      showGlobalStatus(message, 'success');
      await loadDetail(caseId, { silent: true });
    } catch (error) {
      if (state.selectedCaseId !== caseId) return;
      state.busyAction = null;
      const detail = error && error.data && error.data.detail;
      if (error && error.status === 409 && detail && detail.code === 'needed_disabled') {
        const message = detail.message || '请先勾选需办后再同步变更。';
        state.actionMessage = { text: message, tone: 'error' };
        showGlobalStatus(message, 'error');
        await loadDetail(caseId, { silent: true });
        return;
      }
      state.actionMessage = { text: `同步变更失败：${error.message}`, tone: 'error' };
      showGlobalStatus(`同步变更失败：${error.message}`, 'error');
      renderHeader();
    } finally {
      if (state.selectedCaseId === caseId) {
        state.busyAction = null;
        renderHeader();
      }
    }
  }

  function renderTablesStatusBar(container, tables) {
    clear(container);
    const bar = el('div', 'tables-status-bar');
    if (!tables) {
      bar.appendChild(el('span', '', '暂无候选两表'));
      container.appendChild(bar);
      return;
    }
    const info = tablesStatusInfo(tables);
    bar.appendChild(el('strong', '', tables.revision_id ? `修订 ${tables.revision_id}` : '候选两表'));
    appendPill(bar, info.label, info.tone);
    if (isTablesSealed(tables)) {
      bar.appendChild(el('span', 'badge tone-success', '已封存'));
    }
    const notes = formatNotes(tables.notes);
    if (notes) {
      bar.appendChild(el('span', '', `备注：${notes}`));
    }
    container.appendChild(bar);
  }

  function renderSources(cell, sources) {
    clear(cell);
    const list = Array.isArray(sources) ? sources : (sources ? [sources] : []);
    if (!list.length) {
      cell.textContent = '—';
      return;
    }
    const wrap = el('div', 'source-list');
    list.forEach((source) => {
      if (source && typeof source === 'object') {
        const button = el('button', 'source-chip');
        button.type = 'button';
        const name = source.name || source.material_id || '原件';
        const page = source.page_no !== undefined && source.page_no !== null ? `第 ${source.page_no} 页` : '页码未知';
        button.textContent = `${name} · ${page}`;
        button.title = source.quote ? `查看原件出处：${source.quote}` : `查看原件：${name} ${page}`;
        button.addEventListener('click', () => openPreview(source, '两表证据出处'));
        wrap.appendChild(button);
      } else if (source !== null && source !== undefined && source !== '') {
        wrap.appendChild(el('span', 'cell-sub', String(source)));
      }
    });
    if (!wrap.firstChild) {
      cell.textContent = '—';
    } else {
      cell.appendChild(wrap);
    }
  }

  function renderTables() {
    const panels = [
      {
        status: 'people-status',
        loading: 'people-loading',
        error: 'people-error',
        empty: 'people-empty',
        wrap: 'people-wrap',
        body: 'people-body',
        kind: 'people',
        emptyText: '暂无候选人物关系记录。'
      },
      {
        status: 'events-status',
        loading: 'events-loading',
        error: 'events-error',
        empty: 'events-empty',
        wrap: 'events-wrap',
        body: 'events-body',
        kind: 'events',
        emptyText: '暂无候选案情大事记。'
      }
    ];

    panels.forEach((panel) => {
      const statusBox = $(panel.status);
      const loadingBox = $(panel.loading);
      const errorBox = $(panel.error);
      const emptyBox = $(panel.empty);
      const wrap = $(panel.wrap);
      const body = $(panel.body);
      clear(statusBox);
      clear(errorBox);
      clear(body);

      if (state.tablesLoading) {
        setHidden(loadingBox, false);
        setHidden(errorBox, true);
        setHidden(emptyBox, true);
        setHidden(wrap, true);
        return;
      }
      setHidden(loadingBox, true);

      if (state.tablesError) {
        showStateError(errorBox, `两表加载失败：${state.tablesError}`, loadTablesOnly);
        setHidden(errorBox, false);
        setHidden(emptyBox, true);
        setHidden(wrap, true);
        return;
      }
      setHidden(errorBox, true);

      const tables = state.tables;
      renderTablesStatusBar(statusBox, tables);
      const rows = tables && Array.isArray(tables[panel.kind]) ? tables[panel.kind] : [];
      const hasRevision = Boolean(tables && tables.revision_id);
      if (!tables || (!hasRevision && rows.length === 0)) {
        emptyBox.textContent = panel.emptyText;
        setHidden(emptyBox, false);
        setHidden(wrap, true);
        return;
      }
      if (!rows.length) {
        emptyBox.textContent = panel.emptyText;
        setHidden(emptyBox, false);
        setHidden(wrap, true);
        return;
      }
      setHidden(emptyBox, true);
      setHidden(wrap, false);

      rows.forEach((entry) => {
        const data = entry && typeof entry === 'object' ? entry : {};
        const row = document.createElement('tr');
        if (panel.kind === 'people') {
          const nameCell = document.createElement('td');
          nameCell.appendChild(el('strong', '', textOrDash(data.name || data.title)));
          row.appendChild(nameCell);
          row.appendChild(el('td', '', textOrDash(data.role)));
          row.appendChild(el('td', '', formatActions(data.actions)));
          const sourceCell = document.createElement('td');
          renderSources(sourceCell, data.sources);
          row.appendChild(sourceCell);
        } else {
          row.appendChild(el('td', '', textOrDash(data.time)));
          const titleCell = document.createElement('td');
          titleCell.appendChild(el('strong', '', textOrDash(data.title || data.event)));
          row.appendChild(titleCell);
          row.appendChild(el('td', '', textOrDash(data.detail)));
          const sourceCell = document.createElement('td');
          renderSources(sourceCell, data.sources);
          row.appendChild(sourceCell);
        }
        body.appendChild(row);
      });
    });
  }

  async function loadTablesOnly() {
    const caseId = state.selectedCaseId;
    const seq = state.detailSeq;
    if (!caseId || state.tablesLoading) return;
    state.tablesLoading = true;
    state.tablesError = null;
    renderTables();
    try {
      const data = await apiFetch(API.tables(caseId));
      if (state.selectedCaseId !== caseId || seq !== state.detailSeq) return;
      state.tables = data || null;
      state.tablesLoaded = true;
    } catch (error) {
      if (state.selectedCaseId !== caseId || seq !== state.detailSeq) return;
      state.tables = null;
      if (Number(error.status) === 404) {
        state.tablesError = null;
      } else {
        state.tablesError = error.message;
      }
    } finally {
      if (state.selectedCaseId === caseId && seq === state.detailSeq) {
        state.tablesLoading = false;
        state.tablesLoaded = true;
        renderTables();
        renderReview();
        renderHeader();
        renderOverview();
      }
    }
  }

  function renderReview() {
    const meta = $('review-meta');
    clear(meta);
    const tables = state.tables;
    const caseObj = (state.overview && state.overview.case) || {};
    const canEdit = caseObj.can_edit !== false;
    const sealed = isTablesSealed(tables);
    const hasRevision = Boolean(tables && tables.revision_id);
    const statusInfoValue = tablesStatusInfo(tables);
    if (!canEdit || !hasRevision || sealed || !state.selectedCaseId || state.tablesError) {
      clearReviewConfirmation();
    } else if (!matchesReviewTarget(state.reviewTarget)) {
      if (state.reviewTarget) {
        state.reviewMessage = { text: '修订已更新，请重新核对两表并填写复核信息。', tone: '' };
      }
      clearReviewConfirmation();
      state.reviewTarget = { caseId: state.selectedCaseId, revisionId: tables.revision_id };
    }

    if (state.exporting && state.exporting.revisionId !== (tables && tables.revision_id)) {
      state.exporting = null;
      state.reviewMessage = null;
    }
    appendKv(meta, '修订 ID', textOrDash(tables && tables.revision_id));
    appendKv(meta, '当前状态', statusInfoValue.label);
    appendKv(meta, '封存状态', sealed ? '已定稿封存' : (hasRevision ? '未封存' : '无候选修订'));
    appendKv(meta, '复核人', textOrDash(tables && (tables.reviewer || tables.reviewed_by || tables.sealed_by)));
    appendKv(meta, '复核时间', textOrDash(tables && (tables.reviewed_at || tables.sealed_at)));

    const notes = $('review-notes');
    const notesText = formatNotes(tables && tables.notes);
    notes.textContent = notesText ? `备注：${notesText}` : '';

    const reviewerInput = $('reviewer-input');
    const confirmInput = $('review-confirm');
    const submitButton = $('review-submit');
    const exportButton = $('export-button');
    const locked = !state.reviewTarget || state.reviewSubmitting;

    reviewerInput.disabled = locked;
    confirmInput.disabled = locked;
    submitButton.disabled = locked;
    exportButton.disabled = !hasRevision || !sealed || state.exporting;
    exportButton.title = !hasRevision
      ? '暂无候选修订，不能导出'
      : (!sealed ? '当前为未复核候选，请先提交复核并封存后再导出确认版' : '导出已封存确认版 Markdown');
    submitButton.textContent = state.reviewSubmitting ? '正在提交复核…' : '提交复核并定稿';
    exportButton.textContent = state.exporting ? '正在导出…' : '导出 Markdown';

    let fallback = '';
    if (!state.reviewMessage) {
      if (state.tablesLoading) {
        fallback = '正在加载候选两表…';
      } else if (state.tablesError) {
        fallback = '候选两表加载失败，请先重试加载。';
      } else if (sealed) {
        fallback = '该修订已定稿封存，当前为只读状态，可导出 Markdown。';
      } else if (!hasRevision) {
        fallback = '暂无候选两表，暂不可提交复核或导出。';
      } else if (!canEdit) {
        fallback = '当前案件为只读，无法提交复核。';
      } else if (!sealed) {
        fallback = '当前为未复核候选，导出按钮已禁用；请填写真实复核人并勾选复核确认后提交，封存后才能导出确认版。';
      } else {
        fallback = '请填写真实复核人并勾选复核确认后提交。';
      }
    }
    applyInlineMessage($('review-message'), state.reviewMessage, fallback);
  }

  async function submitReview(event) {
    event.preventDefault();
    if (state.reviewSubmitting) return;
    const caseId = state.selectedCaseId;
    const tables = state.tables;
    if (!caseId || !tables || !tables.revision_id) {
      state.reviewMessage = { text: '暂无候选两表，无法提交复核。', tone: 'error' };
      renderReview();
      return;
    }
    if (isTablesSealed(tables)) {
      state.reviewMessage = { text: '该修订已定稿封存，不能重复提交复核。', tone: 'error' };
      renderReview();
      return;
    }
    const caseObj = (state.overview && state.overview.case) || {};
    if (caseObj.can_edit === false) {
      state.reviewMessage = { text: '当前案件为只读，无法提交复核。', tone: 'error' };
      renderReview();
      return;
    }
    const target = state.reviewTarget;
    if (!matchesReviewTarget(target) || state.tablesError) {
      clearReviewConfirmation();
      state.reviewMessage = { text: '复核对象已变化，请重新核对当前修订并确认。', tone: 'error' };
      renderTables();
      renderReview();
      return;
    }
    const reviewerInput = $('reviewer-input');
    const confirmInput = $('review-confirm');
    const reviewer = reviewerInput.value.trim();
    const confirmation = Boolean(confirmInput.checked);
    if (!reviewer) {
      state.reviewMessage = { text: '请输入复核人后再提交。', tone: 'error' };
      renderReview();
      reviewerInput.focus();
      return;
    }
    if (!confirmation) {
      state.reviewMessage = { text: '请勾选复核确认后再提交。', tone: 'error' };
      renderReview();
      confirmInput.focus();
      return;
    }

    state.reviewSubmitting = true;
    state.reviewMessage = { text: '正在记录复核人并定稿…', tone: '' };
    renderReview();
    try {
      const data = await apiFetch(API.review(tables.revision_id), {
        method: 'POST',
        body: { reviewer: reviewer, confirmation: confirmation }
      });
      if (state.reviewTarget !== target || !matchesReviewTarget(target)) return;
      const sealed = Boolean(data && data.sealed === true);
      const returnedStatus = data && data.status ? statusInfo(data.status, RESULT_STATUS_LABELS).label : '';
      let text = `复核已记录（复核人：${reviewer}）`;
      if (sealed) text += '，修订已定稿封存。';
      else if (returnedStatus) text += `，当前状态：${returnedStatus}。`;
      else text += '。';
      state.reviewSubmitting = false;
      state.reviewMessage = { text: text, tone: 'success' };
      showGlobalStatus(text, 'success');
      await loadDetail(caseId, { silent: true });
    } catch (error) {
      if (state.reviewTarget !== target || !matchesReviewTarget(target)) return;
      const status = Number(error && error.status);
      const detail = error && (error.detail || (error.data && error.data.detail));
      const code = (detail && typeof detail === 'object' && detail.code) || (error && error.code) || '';
      let reason = '';
      if (detail && typeof detail === 'object') {
        reason = detail.message || JOB_CONFLICT_MESSAGES[code] || '';
      } else if (typeof detail === 'string') {
        reason = detail;
      }
      if (!reason) {
        reason = (code && JOB_CONFLICT_MESSAGES[code]) || (error && error.message) || '请刷新后重试';
      }
      const prefix = status === 409
        ? '复核提交冲突：'
        : (status === 403 ? '无权复核：' : '复核提交失败：');
      const text = `${prefix}${reason}`;
      state.reviewSubmitting = false;
      if (status === 409 || status === 403) clearReviewConfirmation();
      state.reviewMessage = { text: text, tone: 'error' };
      renderReview();
      showGlobalStatus(text, 'error');
      if (status === 409 || status === 403) {
        await loadDetail(caseId, { silent: true });
      }
    }
  }

  async function exportMarkdown() {
    const caseId = state.selectedCaseId;
    if (state.exporting) return;
    if (!caseId || !state.tables || !state.tables.revision_id) {
      state.reviewMessage = { text: '暂无可导出的已封存两表。', tone: 'error' };
      renderReview();
      return;
    }
    if (!isTablesSealed(state.tables)) {
      state.reviewMessage = { text: '当前为未复核候选，请先提交复核并封存后再导出确认版。', tone: 'error' };
      renderReview();
      return;
    }
    const revisionId = state.tables.revision_id;
    const request = { caseId, revisionId };
    const isCurrent = () => state.exporting === request && state.selectedCaseId === caseId &&
      state.tables && state.tables.revision_id === revisionId;
    state.exporting = request;
    state.reviewMessage = { text: '正在生成 Markdown 导出…', tone: '' };
    renderReview();
    try {
      const response = await fetch(API.export(caseId, revisionId), {
        headers: { Accept: 'text/markdown, text/plain;q=0.9, */*;q=0.1' }
      });
      if (!response.ok) {
        let detailMessage = '';
        try {
          const raw = await response.text();
          let parsed = null;
          try {
            parsed = JSON.parse(raw);
          } catch (parseError) {
            parsed = raw;
          }
          if (parsed && typeof parsed === 'object') {
            const rawDetail = parsed.detail !== undefined ? parsed.detail : (parsed.message || parsed.error);
            if (rawDetail && typeof rawDetail === 'object') {
              detailMessage = rawDetail.message || rawDetail.code || '';
            } else if (rawDetail !== undefined && rawDetail !== null) {
              detailMessage = String(rawDetail);
            }
          } else if (typeof parsed === 'string') {
            detailMessage = parsed;
          }
        } catch (readError) {
          detailMessage = '';
        }
        const failure = new Error(detailMessage || `导出失败（HTTP ${response.status}）`);
        failure.status = response.status;
        throw failure;
      }
      const markdown = await response.text();
      if (!isCurrent()) return;
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `case-facts-${caseId}-${revisionId}.md`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      state.exporting = null;
      state.reviewMessage = { text: 'Markdown 已生成并开始下载。', tone: 'success' };
      renderReview();
    } catch (error) {
      if (isCurrent()) {
        state.exporting = null;
        const status = Number(error && error.status);
        const prefix = status === 409 ? '导出被拒：' : (status === 403 ? '无权导出：' : '导出失败：');
        const text = `${prefix}${error.message}`;
        state.reviewMessage = { text: text, tone: 'error' };
        renderReview();
        showGlobalStatus(text, 'error');
        if (status === 409 || status === 403) {
          await loadDetail(caseId, { silent: true });
        }
      }
    }
  }

  function closePreview() {
    state.previewSeq += 1;
    state.previewSource = null;
    state.previewContext = '';
    setHidden($('preview-panel'), true);
  }

  async function openPreview(source, contextLabel) {
    const data = source && typeof source === 'object' ? source : {};
    const panel = $('preview-panel');
    panel.hidden = false;
    const seq = ++state.previewSeq;
    state.previewSource = data;
    state.previewContext = contextLabel || '';
    $('preview-context').textContent = state.previewContext;
    clear($('preview-error'));
    setHidden($('preview-error'), true);
    setHidden($('preview-content'), true);
    setHidden($('preview-loading'), false);
    $('preview-material').textContent = data.name || data.material_id || '—';
    $('preview-page').textContent = data.page_no !== undefined && data.page_no !== null ? `第 ${data.page_no} 页` : '—';
    $('preview-version').textContent = data.source_version || '—';
    const quote = $('preview-quote');
    if (data.quote) {
      quote.textContent = data.quote;
      setHidden(quote, false);
    } else {
      quote.textContent = '';
      setHidden(quote, true);
    }
    const image = $('preview-image');
    image.onerror = null;
    image.hidden = true;
    image.removeAttribute('src');
    setHidden($('preview-no-image'), true);
    $('preview-text').textContent = '';

    if (!data.material_id || data.page_no === undefined || data.page_no === null) {
      if (data.preview_url && !data.quote) {
        setHidden($('preview-loading'), true);
        renderPreviewPage(data, data);
        return;
      }
      setHidden($('preview-loading'), true);
      setHidden($('preview-content'), !data.quote);
      showStateError($('preview-error'), '该出处缺少可回查的原件材料 ID 或页码。', null);
      setHidden($('preview-error'), false);
      return;
    }

    try {
      const page = await apiFetch(API.materialPage(data.material_id, data.page_no));
      if (seq !== state.previewSeq) return;
      if (data.quote) {
        const changed = ['material_id', 'page_no', 'name', 'source_version'].some((key) =>
          data[key] != null && data[key] !== '' && page && page[key] != null && page[key] !== '' &&
          String(data[key]) !== String(page[key]));
        if (changed || !page || typeof page.text !== 'string' || !page.text.includes(data.quote)) {
          setHidden($('preview-loading'), true);
          setHidden($('preview-content'), false);
          showStateError($('preview-error'), '来源已变化或引文无法核实，仅显示历史出处。请核对原件并重新同步。', null);
          setHidden($('preview-error'), false);
          return;
        }
      }
      renderPreviewPage(page || {}, data);
    } catch (error) {
      if (seq !== state.previewSeq) return;
      setHidden($('preview-loading'), true);
      setHidden($('preview-content'), !data.quote);
      showStateError($('preview-error'), `原件页加载失败：${error.message}`, () => {
        openPreview(state.previewSource || data, state.previewContext || contextLabel);
      });
      setHidden($('preview-error'), false);
    }
  }

  function renderPreviewPage(page, source) {
    const data = page && typeof page === 'object' ? page : {};
    setHidden($('preview-loading'), true);
    setHidden($('preview-error'), true);
    setHidden($('preview-content'), false);

    const name = data.name || source.name || data.material_id || source.material_id || '—';
    const materialId = data.material_id || source.material_id || '';
    $('preview-material').textContent = materialId ? `${name}（${materialId}）` : name;
    const pageNo = data.page_no !== undefined && data.page_no !== null ? data.page_no : source.page_no;
    $('preview-page').textContent = pageNo !== undefined && pageNo !== null ? `第 ${pageNo} 页` : '—';
    $('preview-version').textContent = textOrDash(data.source_version || source.source_version);

    const quoteText = source.quote || data.quote || '';
    const quote = $('preview-quote');
    if (quoteText) {
      quote.textContent = quoteText;
      setHidden(quote, false);
    } else {
      quote.textContent = '';
      setHidden(quote, true);
    }

    const image = $('preview-image');
    const noImage = $('preview-no-image');
    const previewUrl = data.preview_url || source.preview_url || '';
    image.onerror = null;
    image.hidden = true;
    image.removeAttribute('src');
    if (previewUrl) {
      image.alt = `原件页预览：${name} 第 ${pageNo !== undefined && pageNo !== null ? pageNo : '?'} 页`;
      image.onerror = () => {
        image.hidden = true;
        noImage.textContent = '页图加载失败，仅显示可读取文本。';
        setHidden(noImage, false);
      };
      image.src = previewUrl;
      image.hidden = false;
      setHidden(noImage, true);
    } else {
      noImage.textContent = '该材料暂无页图预览，仅显示可读取文本。';
      setHidden(noImage, false);
    }

    const text = data.text || '';
    $('preview-text').textContent = text || '该页暂无可读取文本。';
  }

  function setActiveTab(tab) {
    const tabs = ['overview', 'materials', 'job', 'people', 'events', 'review'];
    const target = tabs.indexOf(tab) !== -1 ? tab : 'overview';
    state.activeTab = target;
    tabs.forEach((name) => {
      const button = $(`tab-${name}`);
      const panel = $(`panel-${name}`);
      if (button) {
        const active = name === target;
        button.setAttribute('aria-selected', active ? 'true' : 'false');
        button.tabIndex = active ? 0 : -1;
      }
      if (panel) panel.hidden = name !== target;
    });
  }

  function openCase(caseId) {
    if (!caseId) return;
    showGlobalStatus('', '');
    loadDetail(caseId);
  }

  function showSearchView() {
    stopPolling();
    state.selectedCaseId = null;
    setHidden($('search-view'), false);
    setHidden($('detail-view'), true);
    setHidden($('back-to-search'), true);
    closePreview();
    if (!state.searchLoaded) {
      loadCases(1);
    }
  }

  function goBackToSearch() {
    stopPolling();
    state.selectedCaseId = null;
    if (location.hash) {
      history.pushState({}, '', location.pathname + location.search);
    }
    showSearchView();
  }

  function handleRoute() {
    const match = /^#case=(.+)$/.exec(location.hash || '');
    if (match) {
      let caseId = match[1];
      try { caseId = decodeURIComponent(caseId); } catch (error) { /* keep raw id */ }
      if (caseId && (caseId !== state.selectedCaseId || $('detail-view').hidden)) {
        loadDetail(caseId, { updateHash: false });
      }
    } else {
      showSearchView();
    }
  }

  function bindEvents() {
    $('search-form').addEventListener('submit', (event) => {
      event.preventDefault();
      hideSuggestions();
      state.rowNotices.clear();
      loadCases(1);
    });
    $('search-input').addEventListener('input', queueSuggestions);
    $('search-input').addEventListener('focus', () => {
      if ($('search-input').value.trim()) refreshLocalSuggestions();
    });
    $('search-input').addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!$('case-suggestions').hidden && state.suggestionItems.length) {
          event.preventDefault();
          moveSuggestion(event.key === 'ArrowDown' ? 1 : -1);
        }
      } else if (event.key === 'Enter' && state.activeSuggestion >= 0) {
        event.preventDefault();
        chooseSuggestion(state.suggestionItems[state.activeSuggestion]);
      } else if (event.key === 'Escape') {
        hideSuggestions();
      }
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.search-field')) hideSuggestions();
    });
    $('search-clear').addEventListener('click', () => {
      $('search-input').value = '';
      hideSuggestions();
      state.rowNotices.clear();
      loadCases(1);
    });
    $('page-prev').addEventListener('click', () => {
      if (state.page > 1) loadCases(state.page - 1);
    });
    $('page-next').addEventListener('click', () => {
      const totalPages = Math.max(1, Math.ceil(state.total / Math.max(1, state.pageSize)));
      if (state.page < totalPages) loadCases(state.page + 1);
    });
    $('back-to-search').addEventListener('click', goBackToSearch);
    $('detail-back').addEventListener('click', goBackToSearch);
    $('detail-needed-toggle').addEventListener('change', (event) => {
      const caseId = state.selectedCaseId;
      if (!caseId) return;
      const needed = currentNeeded();
      toggleNeeded(caseId, event.target.checked, needed.state_version, true);
    });
    $('btn-sync').addEventListener('click', runSync);
    $('btn-pause').addEventListener('click', () => runJobAction('pause'));
    $('btn-resume').addEventListener('click', () => runJobAction('resume'));
    $('btn-retry').addEventListener('click', () => runJobAction('retry'));
    document.querySelectorAll('.tab-button').forEach((button) => {
      button.addEventListener('click', () => setActiveTab(button.getAttribute('data-tab')));
    });
    $('materials-refresh').addEventListener('click', refreshMaterials);
    $('review-form').addEventListener('submit', submitReview);
    $('export-button').addEventListener('click', exportMarkdown);
    $('preview-close').addEventListener('click', closePreview);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !$('preview-panel').hidden) closePreview();
    });
    window.addEventListener('popstate', handleRoute);
    window.addEventListener('hashchange', handleRoute);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopPolling();
      } else if (isJobActive(state.job)) {
        schedulePoll(300);
      }
    });
  }

  function init() {
    bindEvents();
    handleRoute();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
