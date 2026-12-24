import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Send, Smartphone, Unlink } from 'lucide-react';
import type { CaseSummary, WechatChannelConfig, WechatChannelStatus } from '@litigation/shared';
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

export const WechatAssistantCard: React.FC<WechatAssistantCardProps> = ({ onNotify }) => {
  const [status, setStatus] = useState<WechatChannelStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [testMessage, setTestMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [saveCaseId, setSaveCaseId] = useState('');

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

  const sendSummary = async (id: string) => {
    setBusy(true);
    try {
      const result = await api.wechatSendFileSummary(id);
      onNotify(result.message);
      await refresh();
    } catch (err) {
      onNotify(`摘要发送失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const sendOriginal = async (id: string) => {
    setBusy(true);
    try {
      const result = await api.wechatSendOriginal(id);
      onNotify(result.message);
      await refresh();
    } catch (err) {
      onNotify(`原件发送失败：${err instanceof Error ? err.message : String(err)}`);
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
          <span>通用链接归档前需回复「确认」；法院短信会自动保留，并在整批识别后单独询问归档方式</span>
        </label>
      </div>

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
                  disabled={busy || !item.fromUserId}
                  title={item.fromUserId ? '发送到该文件的来源微信聊天' : '该历史文件未记录来源微信，不能安全回发'}
                  onClick={() => void sendOriginal(item.id)}
                  className="px-2 py-1 rounded border border-[#e3bac4] bg-white text-[#9f1e3a] cursor-pointer hover:bg-rose-50 disabled:opacity-50"
                >
                  发送原件到微信
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void sendSummary(item.id)}
                  className="px-2 py-1 rounded border border-slate-300 bg-white cursor-pointer hover:bg-slate-50 disabled:opacity-50"
                >
                  发摘要到微信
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
