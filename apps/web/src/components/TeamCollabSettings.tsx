import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, Loader2, ShieldAlert, Trash2 } from 'lucide-react';
import type { CollabSyncStatus } from '@litigation/shared';
import { api } from '../api';

interface TeamCollabSettingsProps {
  onNotify: (message: string) => void;
}

interface CollabConfigState {
  configured: boolean;
  mode: 'local' | 'remote' | 'importer';
  baseUrl?: string;
  workspaceId?: string;
  memberUuid?: string;
  tokenExpiresAt?: string;
  hasToken: boolean;
}

export const TeamCollabSettings: React.FC<TeamCollabSettingsProps> = ({ onNotify }) => {
  const [config, setConfig] = useState<CollabConfigState | null>(null);
  const [status, setStatus] = useState<CollabSyncStatus | null>(null);
  const [baseUrl, setBaseUrl] = useState('https://47.107.140.75:10443');
  const [workspaceId, setWorkspaceId] = useState('lianyue-pilot');
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmUnbind, setConfirmUnbind] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    try {
      const [cfg, st] = await Promise.all([api.getCollabConfig(), api.getCollabStatus()]);
      setConfig(cfg);
      setStatus(st);
      if (cfg.baseUrl) setBaseUrl(cfg.baseUrl);
      if (cfg.workspaceId) setWorkspaceId(cfg.workspaceId);
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.saveCollabConfig({
        baseUrl: baseUrl.trim(),
        workspaceId: workspaceId.trim(),
        token: token.trim()
      });
      setToken('');
      setConfig(res.config);
      setMessage({
        ok: true,
        text: `已连接工作区「${res.member.workspaceName}」，身份：${res.member.displayName}（${res.member.role}）。个人 Key 已保存至本机 0600 私有目录，不会进入坚果云。`
      });
      onNotify('云端协作个人 Key 已验证并保存');
      await load();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  };

  const handleUnbind = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await api.clearCollabConfig(true);
      setConfirmUnbind(false);
      setToken('');
      setMessage({ ok: true, text: '已解除本机云端协作绑定；本机私有日志与草稿均已保留。' });
      onNotify('已解除本机云端协作绑定');
      await load();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#e3e6eb] bg-white p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#fdf6f8] text-[#a61e3c]">
              <Cloud className="h-4 w-4" />
            </span>
            <div>
              <h4 className="font-semibold text-[#17243a]">阿里云团队协作连接配置</h4>
              <p className="text-[11px] text-slate-500 mt-0.5">
                配合坚果云案卷文件夹内的 <code className="font-mono">_案件标识.md</code> 使用：谁电脑里有对应文件夹，谁凭个人 Key 自动同步该案日志与待办。
              </p>
            </div>
          </div>
          <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
            config?.configured ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
          }`}>
            {config?.configured ? '已绑定' : '未绑定'}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-100 bg-stone-50 p-3 text-[11px] text-slate-600">
          <div>当前运行模式：<span className="font-mono font-medium text-slate-800">{status?.mode || config?.mode || 'local'}</span></div>
          <div>保护级别：<span className="font-mono font-medium text-slate-800">{status?.protectionLevel === 'team_central' ? '中央团队（需核权）' : status?.protectionLevel === 'local_private' ? '仅本机私有' : '未知'}</span></div>
          <div>状态：<span className="font-mono font-medium text-slate-800">{status?.accessState === 'verified' ? '已验证' : status?.accessState === 'configured_unverified' ? '已配置未验证' : status?.accessState === 'degraded' ? '降级/待核实' : '仅本机'}</span></div>
          <div>已配置：<span className="font-mono font-medium text-slate-800">{status?.configured ? '是' : '否'}</span> · 验证：{status?.accessState === 'verified' ? '已验证' : '未验证/待核'}</div>
          <div>目录已写：<span className="font-mono font-medium text-slate-800">{status?.directoryWritten ? '是（不代表中央已收）' : '否/未知'}</span></div>
          <div>试点受理：<span className="font-mono font-medium text-slate-800">{status?.pilotAccepted ? '已受理' : '未记录'}</span></div>
          <div>中央持久确认：<span className="font-mono font-medium text-slate-800">{status?.centralDurableConfirmed ? '已确认' : '未确认/未知'}</span></div>
          <div>设备版本确认：<span className="font-mono font-medium text-slate-800">{status?.deviceVersionConfirmed ? '已确认' : `未知（${status?.deviceVersionState || 'unknown'}）`}</span></div>
          <div>接手状态：<span className="font-mono font-medium text-slate-800">{status?.takeoverState === 'accepted' ? '已接手' : status?.takeoverState === 'pending' ? '待接手' : status?.takeoverState === 'unassigned' ? '待分配' : '不适用/未知'}</span></div>
          <div>待核实操作：<span className="font-mono font-medium text-slate-800">{status?.pendingCount ?? 0}</span></div>
          <div>冲突条目：<span className="font-mono font-medium text-slate-800">{status?.conflictCount ?? 0}</span></div>
          <div>授权有效期至：<span className="font-mono font-medium text-slate-800">{status?.effectiveAuthorizationUntil ? new Date(status.effectiveAuthorizationUntil).toLocaleString('zh-CN') : '未知'}</span></div>
          <div>凭证到期：<span className="font-mono font-medium text-slate-800">{status?.credentialExpiresAt ? new Date(status.credentialExpiresAt).toLocaleString('zh-CN') : '未记录'}</span></div>
          <div>部署时限：<span className="font-mono font-medium text-slate-800">{status?.deploymentLimitUntil ? new Date(status.deploymentLimitUntil).toLocaleString('zh-CN') : '未设置'}</span></div>
          <div>接手建议上限：<span className="font-mono font-medium text-slate-800">{status?.recommendedTakeoverMaxHours ?? 8} 小时</span></div>
          <div>同步截至：<span className="font-mono font-medium text-slate-800">{status?.watermarkThrough !== undefined ? `watermark ${status.watermarkThrough}` : '未同步/未知'}</span></div>
          <div>案件映射：<span className="font-mono font-medium text-slate-800">{status?.caseMappings?.length ?? 0} 条</span></div>
          <div>逐条回执：<span className="font-mono font-medium text-slate-800">{status?.receipts?.length ?? 0} 条</span></div>
          {config?.memberUuid && (
            <div className="col-span-3">
              成员 UUID：<span className="font-mono text-slate-800">{config.memberUuid}</span>
              {status?.lastSyncedAt && <span className="ml-3">最近同步：{status.lastSyncedAt}</span>}
            </div>
          )}
          {status?.message && <div className="col-span-3 text-amber-800">{status.message}</div>}
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-medium text-slate-700">协作服务器地址（HTTPS）</span>
              <input
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://collab.example.com"
                className="field-control mt-1 w-full px-2.5 py-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="block">
              <span className="font-medium text-slate-700">工作区 ID</span>
              <input
                type="text"
                required
                value={workspaceId}
                onChange={(e) => setWorkspaceId(e.target.value)}
                placeholder="lianyue-pilot"
                className="field-control mt-1 w-full px-2.5 py-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
          <label className="block">
            <span className="font-medium text-slate-700">个人 Key（Bearer Token）</span>
            <input
              type="password"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={config?.hasToken ? '已保存（脱敏），输入新 Key 可更换' : '粘贴 pro6000d 分配的个人 Key 或 clb_... Key'}
              className="field-control mt-1 w-full px-2.5 py-1.5 font-mono text-[11px]"
            />
            <p className="mt-1 text-[10px] text-slate-400">
              已同步采用 <code className="font-mono">pro6000d</code> 同事 Key 列表的 SHA-256 哈希；在「模型与密钥」保存律所 Key 不会自动修改此处绑定，需在此处手动填写并保存。密钥仅写入本机私有文件 <code className="font-mono">~/.litigation-harness/team-collab/remote.json</code>（权限 0600），严禁放入坚果云或浏览器缓存。
            </p>
          </label>

          {message && (
            <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] ${
              message.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}>
              {message.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
              <span>{message.text}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="brand-primary inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              测试连接并保存
            </button>
            {config?.configured && !confirmUnbind && (
              <button
                type="button"
                onClick={() => setConfirmUnbind(true)}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-3 py-1.5 text-[11px] text-slate-600 hover:border-rose-300 hover:text-rose-700 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                解除绑定
              </button>
            )}
            {confirmUnbind && (
              <div className="flex items-center gap-2 rounded border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] text-rose-700">
                <span>确认移除本机云端 Key？（不影响本地数据）</span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleUnbind()}
                  className="rounded bg-rose-600 px-2 py-0.5 font-medium text-white cursor-pointer disabled:opacity-50"
                >
                  确认解除
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmUnbind(false)}
                  className="rounded border border-rose-200 bg-white px-2 py-0.5 text-slate-600 cursor-pointer"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        </form>
      </section>

      <section className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-[11px] leading-5 text-amber-900">
        <strong>安全提示：</strong>本机工作台默认运行在 <code className="font-mono">COLLAB_MODE=local</code>。保存个人 Key 不会自动切换线上事实源或上传历史日志；待阿里云试点部署并完成双机真机验收后，再显式开启 <code className="font-mono">COLLAB_MODE=remote</code>。
      </section>
    </div>
  );
};
