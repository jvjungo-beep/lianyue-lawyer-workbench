import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Send, Smartphone, Unlink } from 'lucide-react';
import type {
  CaseSummary,
  WechatCourtDeliverySummary,
  WechatDeliveryKind,
  WechatDeliveryPlan,
  WechatDeliverySummary,
  WechatChannelConfig,
  WechatChannelStatus
} from '@litigation/shared';
import { api } from '../api';

interface WechatAssistantCardProps {
  onNotify: (message: string) => void;
}

const STATE_BADGE: Record<string, { text: string; className: string }> = {
  disabled: { text: '未启用', className: 'bg-slate-100 text-slate-600' },
  unbound: { text: '未绑定', className: 'bg-amber-100 text-amber-800' },
  qr_pending: { text: '等待扫码', className: 'bg-blue-100 text-blue-800' },
  qr_expired: { text: '二维码过期', className: 'bg-amber-100 text-amber-800' },
  bound: { text: '已绑定', className: 'bg-emerald-100 text-emerald-800' },
  online: { text: '在线', className: 'bg-emerald-100 text-emerald-800' },
  offline: { text: '离线重连中', className: 'bg-amber-100 text-amber-800' },
  cooling: { text: '微信端冷却', className: 'bg-amber-100 text-amber-800' },
  error: { text: '异常', className: 'bg-rose-100 text-rose-700' }
};

function formatTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false });
}

const COURT_DELIVERY_LABEL: Record<WechatCourtDeliverySummary['state'], string> = {
  registered: '处理中／待核实',
  accepted: '已受理（不代表对方已阅读）',
  unknown: '结果待核实',
  rejected: '未发送（通道明确拒绝）',
  blocked: '未发送'
};

function manualDeliveryLabel(delivery: WechatDeliverySummary): string {
  if (delivery.state === 'accepted') return `通道已受理（消息 ${delivery.receipt?.messageId || '已记录'}，不代表对方已阅读）`;
  if (delivery.state === 'unknown' || delivery.state === 'registered') return '结果待核实';
  if (delivery.state === 'rejected') return '通道已拒绝（未发出）';
  if (delivery.state === 'previewed') return '仅预览，尚未发送';
  return delivery.state;
}

export const WechatAssistantCard: React.FC<WechatAssistantCardProps> = ({ onNotify }) => {
  const [status, setStatus] = useState<WechatChannelStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [testMessage, setTestMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [saveCaseId, setSaveCaseId] = useState('');
  const [preview, setPreview] = useState<WechatDeliveryPlan | null>(null);
  const [blocked, setBlocked] = useState<{ fileId: string; kind: WechatDeliveryKind; code?: string; message: string } | null>(null);
  const [deliveryResult, setDeliveryResult] = useState<{
    state: string;
    message: string;
    operationId: string;
    fileId?: string;
    kind?: WechatDeliveryKind;
  } | null>(null);
  /** 一次意图一个操作号：预览生成时固化，重试沿用同一号。 */
  const [deliveryOperationId, setDeliveryOperationId] = useState('');

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.wechatStatus());
    } catch {
      // 保留上一次状态，避免工作台短暂重启时卡片闪烁
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (active) await refresh();
    })();
    const timer = window.setInterval(() => {
      if (active) void refresh();
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const result = await api.listCases();
        if (active) setCases(result.cases || []);
      } catch {
        // 案件列表不可用时保留空列表，不影响其它功能
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const saveFile = async (id: string) => {
    if (!saveCaseId) return;
    setBusy(true);
    try {
      const result = await api.wechatSaveFile(id, saveCaseId);
      onNotify(
        result.warning
          ? `已放入收件箱：${result.relPath}；${result.warning}`
          : `已另存到案卷：${result.relPath}`
      );
      await refresh();
    } catch (err) {
      onNotify(`另存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const archiveCourtBatch = async (batchId: string, caseId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api.wechatArchiveCourtIntake(batchId, caseId);
      onNotify(result.message || '法院文书已归档');
      await refresh();
    } catch (err) {
      onNotify(`法院文书归档失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  /**
   * 第一步：先按当前主体、绑定代次、原会话、fileId、kind 查最近意图；未决/已受理只核对，确认前零外发。
   * forceNew 仅在已受理回执后由用户独立点击「再次发送」使用，仍会进入新的预览确认。
   */
  const openDeliveryPreview = async (id: string, kind: WechatDeliveryKind, options: { forceNew?: boolean } = {}) => {
    setBusy(true);
    setDeliveryResult(null);
    setBlocked(null);
    try {
      if (!options.forceNew) {
        const found = await api.wechatDeliveryFind(id, kind);
        if (!found.ok) {
          setPreview(null);
          setBlocked({ fileId: id, kind, code: found.code, message: found.message || '无法核对原回发记录' });
          return;
        }
        if (found.plan && (found.plan.state === 'unknown' || found.plan.state === 'registered')) {
          setPreview(null);
          setDeliveryResult({
            state: found.plan.state,
            message: found.plan.state === 'unknown'
              ? '上次回发结果未知，已停止自动重发；请先人工核对微信记录'
              : '上次回发正在处理或尚未确认，请先核对结果',
            operationId: found.plan.operationId || '',
            fileId: id,
            kind
          });
          return;
        }
        if (found.plan && found.plan.state === 'accepted') {
          setPreview(null);
          setDeliveryResult({
            state: 'accepted',
            message: `通道已受理（消息 ${found.plan.receipt?.messageId || '已记录'}，不代表对方已阅读）；如确需再次发送，请点击「再次发送」重新预览并确认。`,
            operationId: found.plan.operationId || '',
            fileId: id,
            kind
          });
          return;
        }
      }
      const result = await api.wechatDeliveryPreview(id, kind);
      if (result.ok && result.plan) {
        setPreview(result.plan);
        setBlocked(null);
        setDeliveryOperationId(`wechat-delivery-${result.plan.planId}`);
      } else if (result.existing) {
        setPreview(null);
        setDeliveryResult({
          state: result.existing.state,
          message: result.message || '原回发意图仍在处理中，请先核对结果',
          operationId: result.existing.operationId || '',
          fileId: id,
          kind
        });
      } else {
        setPreview(null);
        setBlocked({ fileId: id, kind, code: result.code, message: result.message || '已停止回发' });
      }
    } catch (err) {
      setPreview(null);
      setBlocked({ fileId: id, kind, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  /** 第二步：本人确认后按计划执行；同一操作号重试只核对、不重发。 */
  const confirmDelivery = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const result = await api.wechatDeliveryExecute(preview.fileId, preview.kind, {
        planId: preview.planId,
        operationId: deliveryOperationId,
        confirmed: true
      });
      setDeliveryResult({
        state: result.state,
        message: result.message,
        operationId: deliveryOperationId,
        fileId: preview.fileId,
        kind: preview.kind
      });
      if (result.state === 'accepted' || result.state === 'rejected') setPreview(null);
      onNotify(result.message);
      await refresh();
    } catch (err) {
      setDeliveryResult({
        state: 'unknown',
        message: err instanceof Error ? err.message : String(err),
        operationId: deliveryOperationId
      });
    } finally {
      setBusy(false);
    }
  };

  /** 结果未知时只按原操作号核对，不重发。 */
  const verifyDelivery = async (operationId: string) => {
    setBusy(true);
    try {
      const { plan } = await api.wechatDeliveryLookup(operationId);
      setDeliveryResult({
        state: plan.state,
        message:
          plan.state === 'accepted'
            ? `通道已受理（消息 ${plan.receipt?.messageId || '已记录'}，不代表对方已阅读）`
            : plan.state === 'unknown' || plan.state === 'registered'
              ? '仍无法确认是否发出；已停止自动重发，请人工核对微信记录'
              : '该计划尚未执行',
        operationId,
        fileId: plan.fileId,
        kind: plan.kind
      });
    } catch (err) {
      onNotify(`核对失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const patchConfig = async (patch: Partial<WechatChannelConfig>) => {
    setBusy(true);
    try {
      setStatus(await api.wechatUpdateConfig(patch));
    } catch (err) {
      onNotify(`微信助理设置失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const startBind = async () => {
    setBusy(true);
    setTestMessage(null);
    try {
      const result = await api.wechatRequestQrcode();
      onNotify(result.message);
      await refresh();
    } catch (err) {
      onNotify(`取码失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const unbind = async () => {
    if (!window.confirm('解绑后需要重新扫码才能继续使用微信助理，确定解绑吗？')) return;
    setBusy(true);
    try {
      setStatus(await api.wechatUnbind());
      onNotify('已解绑，配置保留');
    } catch (err) {
      onNotify(`解绑失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    setBusy(true);
    setTestMessage(null);
    try {
      const result = await api.wechatTest();
      setTestMessage({ ok: result.ok, text: result.message });
    } catch (err) {
      setTestMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const submitVerifyCode = async () => {
    if (!verifyCode.trim()) return;
    setBusy(true);
    try {
      setStatus(await api.wechatVerifyCode(verifyCode.trim()));
      setVerifyCode('');
      onNotify('验证码已提交，等待微信确认');
    } catch (err) {
      onNotify(`验证码提交失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const badge = STATE_BADGE[status?.state || 'disabled'] || STATE_BADGE.disabled;
  const showQrcode = Boolean(status?.qrcode && status.state === 'qr_pending');

  return (
    <section className="rounded-lg border border-[#e3bac4] bg-[#fdf5f7] p-4 space-y-3 text-xs">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#b42343] text-white">
            <Smartphone className="h-4 w-4" />
          </span>
          <div>
            <h4 className="font-semibold text-[#17243a]">微信助理（远程控制）</h4>
            <p className="text-[11px] text-slate-600 mt-0.5">
              扫码绑定后，在微信里给助理发指令即可远程查询、归档链接或派活；结果只回摘要，完整内容回工作台查看。
            </p>
          </div>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}>
          {badge.text}
        </span>
      </div>

      <label className="flex items-start gap-3 rounded-md border border-slate-200 bg-white p-3 cursor-pointer">
        <input
          type="checkbox"
          checked={status?.config.enabled ?? false}
          disabled={busy || !status}
          onChange={(e) => void patchConfig({ enabled: e.target.checked })}
          className="mt-0.5 accent-[#b42343]"
        />
        <span>
          <span className="font-medium text-slate-800">启用微信助理</span>
          <span className="block text-[11px] text-slate-500 mt-0.5">
            关闭后立即停止长轮询。工作台关闭时助理离线，不需要公网、域名或穿透。
          </span>
        </span>
      </label>

      <div className="grid grid-cols-2 gap-3 text-[11px] text-slate-600">
        <div>状态说明：<span className="text-slate-800">{status?.detail || '读取中…'}</span></div>
        <div>最后心跳：<span className="font-mono text-slate-800">{formatTime(status?.lastHeartbeatAt)}</span></div>
        <div>绑定时间：<span className="font-mono text-slate-800">{formatTime(status?.boundAt)}</span></div>
        <div>最近错误：<span className="text-rose-700 break-all">{status?.lastError || '无'}</span></div>
      </div>

      {!status?.bound && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-[11px] text-slate-600 space-y-1">
          <div className="font-medium text-slate-800">扫码前请确认：</div>
          {(status?.prerequisites || ['手机微信 ≥ 8.0.70', '微信「我 → 设置 → 插件」中可见 ClawBot（灰度资格）', '工作台保持运行']).map(
            (item) => <div key={item}>• {item}</div>
          )}
        </div>
      )}

      {!status?.bound && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || !status?.config.enabled}
            onClick={() => void startBind()}
            className="brand-primary px-3 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {showQrcode ? '刷新二维码' : '扫码绑定'}
          </button>
          {showQrcode && (
            <button
              type="button"
              onClick={() => void refresh()}
              className="px-3 py-1.5 rounded border border-slate-300 bg-white cursor-pointer flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />刷新状态
            </button>
          )}
          <span className="text-[11px] text-slate-500">二维码在你的工作台里显示，用手机微信「扫一扫」扫码并确认授权。</span>
        </div>
      )}

      {showQrcode && (
        <div className="flex flex-wrap items-start gap-4 rounded-md border border-slate-200 bg-white p-3">
          <img
            src={`/api/wechat/qrcode.png?v=${status?.qrcodeExpiresAt || 0}&src=imgcontent`}
            alt="微信助理绑定二维码"
            className="h-40 w-40 rounded border border-slate-200 bg-white"
          />
          <div className="space-y-2 text-[11px] text-slate-600">
            <div className="font-medium text-slate-800">用手机微信扫这个码</div>
            <div>扫码后在微信里点「确认授权」，本卡片会自动变为「已绑定」。</div>
            <div>二维码有时效，过期会自动刷新；最多刷新 3 次。</div>
            {status?.needsVerifyCode && (
              <div className="flex items-center gap-2 pt-1">
                <input
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value)}
                  placeholder="填写微信里显示的数字"
                  inputMode="numeric"
                  className="w-36 p-1.5 rounded border border-slate-300 font-mono"
                />
                <button
                  type="button"
                  disabled={busy || !verifyCode.trim()}
                  onClick={() => void submitVerifyCode()}
                  className="px-2.5 py-1.5 rounded border border-slate-300 bg-white cursor-pointer"
                >
                  提交
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {status?.bound && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void sendTest()}
            className="px-3 py-1.5 rounded border border-slate-300 bg-white cursor-pointer flex items-center gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />发送测试消息
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void unbind()}
            className="px-3 py-1.5 rounded border border-rose-200 bg-white text-rose-700 cursor-pointer flex items-center gap-1.5"
          >
            <Unlink className="w-3.5 h-3.5" />解绑
          </button>
          {testMessage && (
            <span className={`flex items-center gap-1 text-[11px] ${testMessage.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
              {testMessage.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              {testMessage.text}
            </span>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <label className="text-[11px] text-slate-700">
          结果回传粒度
          <select
            value={status?.config.resultDetail || 'summary'}
            disabled={busy || !status}
            onChange={(e) => void patchConfig({ resultDetail: e.target.value as WechatChannelConfig['resultDetail'] })}
            className="mt-1 w-full p-2 rounded border border-slate-200 bg-white text-xs"
          >
            <option value="summary">摘要 + 工作台查看（推荐）</option>
            <option value="full">较完整文本</option>
          </select>
        </label>
        <label className="flex items-start gap-2 rounded-md border border-slate-200 bg-white p-2 cursor-pointer text-[11px] text-slate-700">
          <input
            type="checkbox"
            checked={status?.config.confirmArchive ?? true}
            disabled={busy || !status}
            onChange={(e) => void patchConfig({ confirmArchive: e.target.checked })}
            className="mt-0.5 accent-[#b42343]"
          />
          <span>通用链接归档前需回复「确认」；法院短信自动保留，后台识别结果只在工作台待确认，不会自动外发或写待办</span>
        </label>
      </div>

      {(status?.pendingCourtIntakes || []).length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-[11px] space-y-2">
          <div className="font-medium text-amber-900">
            后台识别的法院文书（{(status?.pendingCourtIntakes || []).length} 批，待工作台确认）
          </div>
          <div className="text-[10px] leading-5 text-amber-800">
            后台识别不会自动发给联系人，也不会自动写业务待办；确认归档到案件后，会按冻结的识别结果补建开庭、保全到期与上诉提醒。
          </div>
          {(status?.pendingCourtIntakes || []).map((batch) => (
            <div key={batch.id} className="rounded border border-amber-200 bg-white p-2 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-800">
                  {batch.targetCaseName ? `匹配案件：${batch.targetCaseName}` : '尚未匹配到确定案件'}
                </span>
                <span className="text-slate-400">
                  {formatTime(batch.createdAt)} · {batch.status === 'analyzing' ? '识别中…' : '待确认'}
                </span>
              </div>
              {batch.items.map((item) => (
                <div key={item.id} className="rounded bg-stone-50 px-2 py-1 leading-5 text-slate-600">
                  <div className="font-medium text-slate-700 break-all">
                    {item.fileName} · {item.status === 'ready' ? (item.docType || '已识别') : item.status === 'analyzing' ? '识别中' : item.status === 'failed' ? '识别未完成' : '已处理'}
                  </div>
                  {item.caseNumber && <div>案号：{item.caseNumber}{item.matchedCaseName ? ` · ${item.matchedCaseName}` : ''}</div>}
                  {item.hearing?.date && (
                    <div>开庭：{item.hearing.date}{item.hearing.time ? ` ${item.hearing.time}` : ''}{item.hearing.place ? ` · ${item.hearing.place}` : ''}</div>
                  )}
                  {(item.preservationExpiries || []).map((expiry) => (
                    <div key={expiry.eventDate}>保全到期：{expiry.eventDate}{expiry.propertySummary ? ` · ${expiry.propertySummary}` : ''}</div>
                  ))}
                  {item.appealDeadline?.eventDate && (
                    <div>上诉提醒：{item.appealDeadline.title || item.appealDeadline.eventDate}</div>
                  )}
                  {item.error && <div className="text-amber-700">{item.error}</div>}
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                {batch.targetCaseId && (
                  <button
                    type="button"
                    disabled={busy || batch.status === 'analyzing'}
                    onClick={() => void archiveCourtBatch(batch.id, batch.targetCaseId!)}
                    className="rounded border border-[#e3bac4] bg-[#fdf5f7] px-2 py-1 font-medium text-[#9f1e3a] cursor-pointer disabled:opacity-50"
                  >
                    确认归档到「{batch.targetCaseName || '匹配案件'}」
                  </button>
                )}
                {!batch.targetCaseId && (batch.candidateCases || []).map((candidate) => (
                  <button
                    key={candidate.caseId}
                    type="button"
                    disabled={busy || batch.status === 'analyzing'}
                    onClick={() => void archiveCourtBatch(batch.id, candidate.caseId)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-700 cursor-pointer disabled:opacity-50"
                  >
                    归档到：{candidate.caseName}{candidate.caseNumber ? `（${candidate.caseNumber}）` : ''}
                  </button>
                ))}
                {!batch.targetCaseId && !(batch.candidateCases || []).length && (
                  <span className="text-slate-500">未匹配到案件：可先在微信回复案件名归档，或把文件另存到案卷。</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <details className="rounded-md border border-slate-200 bg-white p-3 text-[11px]">
        <summary className="cursor-pointer font-medium text-slate-800">
          最近下载文件（{(status?.downloadedFiles || []).length}）
        </summary>
        <div className="mt-2 space-y-2">
          <label className="block text-slate-600">
            另存目标案件
            <select
              value={saveCaseId}
              onChange={(e) => setSaveCaseId(e.target.value)}
              className="mt-1 w-full p-1.5 rounded border border-slate-200 bg-white text-xs"
            >
              <option value="">选择案件…</option>
              {cases.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}{item.caseNumber ? `（${item.caseNumber}）` : ''}
                </option>
              ))}
            </select>
          </label>
          {(status?.downloadedFiles || []).length === 0 && (
            <div className="text-slate-400">暂无下载文件</div>
          )}
          {(status?.downloadedFiles || []).map((item) => (
            <div key={item.id} className="rounded border border-slate-200 bg-stone-50 p-2 space-y-1">
              <div className="flex items-start justify-between gap-2">
                <span className="font-medium text-slate-800 break-all">{item.fileName}</span>
                <span className="shrink-0 text-slate-500">
                  {Math.max(1, Math.round(item.size / 1024))} KB · {formatTime(item.downloadedAt)}
                </span>
              </div>
              <div className="break-all text-[10px] text-slate-500">
                来源会话：{item.fromUserId || '未记录'} · 原消息：{item.sourceMessageId || '未记录'} · 绑定代次：{item.sourceBindingEpoch ?? '未知'}
              </div>
              {item.courtDelivery && (
                <div className={`rounded border px-2 py-1 text-[10px] ${item.courtDelivery.state === 'accepted' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : item.courtDelivery.state === 'blocked' || item.courtDelivery.state === 'rejected' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                  法院 PDF 自动发回：{COURT_DELIVERY_LABEL[item.courtDelivery.state]}
                  {item.courtDelivery.messageId ? ` · 消息 ${item.courtDelivery.messageId}` : ''}
                  {item.courtDelivery.reason ? ` · ${item.courtDelivery.reason}` : ''}
                  <span className="ml-1 font-mono text-slate-500">意图 {item.courtDelivery.intentId.slice(0, 12)}</span>
                </div>
              )}
              {(['original', 'summary'] as const).map((kind) => {
                const delivery = item.latestDeliveries?.[kind];
                if (!delivery) return null;
                return (
                  <div key={kind} className="rounded border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-600">
                    <span className="font-medium text-slate-700">{kind === 'original' ? '原件回发' : '摘要回发'}：</span>
                    {manualDeliveryLabel(delivery)}
                    {delivery.operationId ? <span className="ml-1 font-mono text-slate-500">操作号 {delivery.operationId}</span> : null}
                    {delivery.state === 'accepted' && delivery.operationId && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void openDeliveryPreview(item.id, kind, { forceNew: true })}
                        className="ml-2 rounded border border-[#e3bac4] bg-[#fdf5f7] px-1.5 py-0.5 text-[10px] text-[#9f1e3a] cursor-pointer disabled:opacity-50"
                      >
                        再次发送
                      </button>
                    )}
                    {(delivery.state === 'unknown' || delivery.state === 'registered') && delivery.operationId && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void verifyDelivery(delivery.operationId!)}
                        className="ml-2 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-900 cursor-pointer disabled:opacity-50"
                      >
                        核对结果（不重发）
                      </button>
                    )}
                    {delivery.state === 'rejected' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void openDeliveryPreview(item.id, kind)}
                        className="ml-2 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] text-slate-700 cursor-pointer disabled:opacity-50"
                      >
                        重新预览
                      </button>
                    )}
                  </div>
                );
              })}
              {item.summary && (
                <details className="text-slate-600">
                  <summary className="cursor-pointer">文件内容摘要</summary>
                  <div className="mt-1 whitespace-pre-wrap break-all">{item.summary}</div>
                </details>
              )}
              {item.documentAnalysis && (
                <div className="text-slate-600 break-all">
                  识别：{item.documentAnalysis.docType}
                  {item.documentAnalysis.usedOcr ? ' · 远程 OCR' : ''} · {item.documentAnalysis.matchedCaseName || '案件待确认'} · 已登记待办{' '}
                  {item.documentAnalysis.todoIds.length} 条
                  {item.documentAnalysis.pendingNotes.length
                    ? ` · 待确认 ${item.documentAnalysis.pendingNotes.length} 项`
                    : ''}
                  {item.documentAnalysis.pendingNotes.length > 0 && (
                    <div className="mt-1 whitespace-pre-wrap text-amber-700">
                      {item.documentAnalysis.pendingNotes.join('\n')}
                    </div>
                  )}
                </div>
              )}
              {item.savedPath && (
                <div className="text-emerald-700 break-all">
                  {item.savedCaseId ? '已另存：' : '已暂存（未归档）：'}{item.savedPath}
                </div>
              )}
              <div className="flex items-center gap-2 pt-1">
                <a
                  href={`/api/wechat/files/${encodeURIComponent(item.id)}/preview`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2 py-1 rounded border border-slate-300 bg-white cursor-pointer hover:bg-slate-50"
                >
                  打开
                </a>
                <button
                  type="button"
                  disabled={busy}
                  title="先预览收件人与实际内容，确认后才会回发"
                  onClick={() => void openDeliveryPreview(item.id, 'original')}
                  className="px-2 py-1 rounded border border-[#e3bac4] bg-white text-[#9f1e3a] cursor-pointer hover:bg-rose-50 disabled:opacity-50"
                >
                  预览后回发原件
                </button>
                <button
                  type="button"
                  disabled={busy}
                  title="先预览收件人与实际内容，确认后才会回发"
                  onClick={() => void openDeliveryPreview(item.id, 'summary')}
                  className="px-2 py-1 rounded border border-slate-300 bg-white cursor-pointer hover:bg-slate-50 disabled:opacity-50"
                >
                  预览后回发摘要
                </button>
                <button
                  type="button"
                  disabled={busy || !saveCaseId}
                  onClick={() => void saveFile(item.id)}
                  className="px-2 py-1 rounded border border-[#e3bac4] bg-white text-[#9f1e3a] cursor-pointer disabled:opacity-50"
                >
                  另存到案卷
                </button>
              </div>
            </div>
          ))}
        </div>
      </details>

      {blocked && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-900 space-y-1">
          <div className="font-medium">
            {blocked.code === 'NEEDS_RECOGNITION'
              ? '已提交后台识别，完成后请重新预览'
              : blocked.code === 'RECOGNITION_PENDING'
                ? '文件仍在后台识别中'
                : '回发已停止'}
          </div>
          <div>{blocked.message}</div>
          <div>该文件仍可在本机打开或另存到案卷。</div>
          <button
            type="button"
            onClick={() => setBlocked(null)}
            className="px-2 py-1 rounded border border-amber-300 bg-white cursor-pointer"
          >
            知道了
          </button>
        </div>
      )}

      {preview && (
        <div className="rounded-md border border-[#e3bac4] bg-white p-3 text-[11px] space-y-2">
          <div className="font-medium text-slate-800">
            确认回发{preview.kind === 'original' ? '原件' : '摘要'}（确认前不会发送）
          </div>
          <div className="grid grid-cols-2 gap-2 text-slate-600">
            <div>来源会话：<span className="font-mono text-slate-800">{preview.sourceConversation.fromUserId}</span></div>
            <div>接收时间：<span className="font-mono text-slate-800">{formatTime(preview.sourceConversation.receivedAt)}</span></div>
            <div>原消息：<span className="font-mono text-slate-800">{preview.sourceConversation.messageId || '未记录'}</span></div>
            <div>文件名：<span className="text-slate-800 break-all">{preview.fileName}</span></div>
            <div>发送方式：<span className="text-slate-800">{preview.sendMethod === 'file' ? '微信附件' : '微信文本'}</span></div>
            <div>有效期至：<span className="font-mono text-slate-800">{formatTime(preview.expiresAt)}</span></div>
          </div>
          <div>
            <div className="text-slate-600">实际将发送的内容：</div>
            <div className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded border border-slate-200 bg-stone-50 p-2 text-slate-800">
              {preview.content}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void confirmDelivery()}
              className="brand-primary px-3 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
            >
              确认回发
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPreview(null)}
              className="px-3 py-1.5 rounded border border-slate-300 bg-white cursor-pointer"
            >
              取消
            </button>
            <span className="text-slate-500">收件人由服务端按已核实来源确定，不能手工改写。</span>
          </div>
        </div>
      )}

      {deliveryResult && (
        <div className="rounded-md border border-slate-200 bg-white p-3 text-[11px] space-y-1">
          <div className="font-medium text-slate-800">
            回发状态：{deliveryResult.state === 'accepted' ? '通道已受理' : deliveryResult.state === 'unknown' ? '结果待核实' : deliveryResult.state === 'rejected' ? '通道已拒绝（未发出）' : deliveryResult.state}
          </div>
          <div className="text-slate-600">{deliveryResult.message}</div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-slate-500">操作号 {deliveryResult.operationId}</span>
            {(deliveryResult.state === 'unknown' || deliveryResult.state === 'registered') && deliveryResult.operationId && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void verifyDelivery(deliveryResult.operationId)}
                className="px-2 py-1 rounded border border-slate-300 bg-white cursor-pointer"
              >
                核对结果（不重发）
              </button>
            )}
            {deliveryResult.state === 'accepted' && deliveryResult.fileId && deliveryResult.kind && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void openDeliveryPreview(deliveryResult.fileId!, deliveryResult.kind!, { forceNew: true })}
                className="px-2 py-1 rounded border border-[#e3bac4] bg-white text-[#9f1e3a] cursor-pointer disabled:opacity-50"
              >
                再次发送（需重新预览确认）
              </button>
            )}
          </div>
        </div>
      )}

      <details className="rounded-md border border-slate-200 bg-white p-3 text-[11px]">
        <summary className="cursor-pointer font-medium text-slate-800">最近远程结果（工作台内查看，替代跨设备深链）</summary>
        <div className="mt-2 space-y-2">
          {(status?.recentResults || []).length === 0 && <div className="text-slate-400">暂无远程指令记录</div>}
          {(status?.recentResults || []).map((item) => (
            <div key={item.id} className="rounded border border-slate-200 bg-stone-50 p-2 space-y-1">
              <div className="flex items-center justify-between gap-2 text-slate-500">
                <span className="font-mono">{formatTime(item.at)}</span>
                {item.taskId && <span className="font-mono">任务 {item.taskId}</span>}
              </div>
              <div className="font-medium text-slate-800 break-all">指令：{item.command}</div>
              <div className="whitespace-pre-wrap text-slate-600 break-all">{item.summary}</div>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
};
