import { useEffect, useRef, useState } from 'react';
import { MessageCircle, RefreshCw, Search, X } from 'lucide-react';
import type { WechatConversationEntry, WechatConversationPage } from '@litigation/shared';
import { api } from '../api';

const statusLabels: Record<WechatConversationEntry['status'], string> = {
  received: '已收到，等待处理', processing: '处理中', processed: '处理结束', unsupported: '非文本消息',
  sending: '正在发送', sent: '微信接口已接收', failed: '失败', interrupted: '处理中断', historical: '历史摘要'
};
const readableTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
};

export function WechatConversationModal({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<WechatConversationPage>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [browsingHistory, setBrowsingHistory] = useState(false);
  const olderRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);
  useEffect(() => () => olderRequest.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    let running = false;
    const load = async () => {
      if (running) return;
      running = true;
      try {
        const response = await api.wechatConversations({ q: query.trim(), signal: controller.signal });
        if (!controller.signal.aborted) {
          setPage(response);
          setError('');
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError((reason as Error).message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
        running = false;
      }
    };
    if (browsingHistory) return;
    const initial = window.setTimeout(() => void load(), 200);
    const poll = window.setInterval(() => void load(), 4000);
    return () => {
      controller.abort();
      window.clearTimeout(initial);
      window.clearInterval(poll);
    };
  }, [query, refresh, browsingHistory]);

  const changeQuery = (value: string) => {
    olderRequest.current?.abort();
    setQuery(value);
    setPage(undefined);
    setLoading(true);
    setBrowsingHistory(false);
  };

  const loadOlder = async () => {
    if (loading || !page?.nextBefore) return;
    const current = page;
    const controller = new AbortController();
    olderRequest.current = controller;
    setBrowsingHistory(true);
    setLoading(true);
    setError('');
    try {
      const response = await api.wechatConversations({ q: query.trim(), before: current.nextBefore, signal: controller.signal });
      if (!controller.signal.aborted) setPage({ ...response, entries: [...current.entries, ...response.entries] });
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop fixed inset-0 z-[70] flex items-center justify-center p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="wechat-history-title"
        className="flex h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div className="flex items-start gap-3">
            <MessageCircle className="mt-0.5 h-5 w-5 text-[#a61e3c]" />
            <div>
              <h2 id="wechat-history-title" className="font-semibold text-[#17243a]">微信 Bot 沟通记录</h2>
              {page && <p className="mt-1 text-xs text-slate-600">{page.channel.detail}{page.channel.lastHeartbeatAt && ` · 最近心跳 ${readableTime(page.channel.lastHeartbeatAt)}`}</p>}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="rounded p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </header>
        <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 bg-[#fafbfc] px-5 py-2.5">
          <label className="relative max-w-sm flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
            <input type="search" aria-label="搜索沟通记录" placeholder="搜索消息内容或微信会话 ID" value={query}
              onChange={event => changeQuery(event.target.value)} className="field-control h-9 w-full rounded-md bg-white pl-8 pr-2.5 text-xs" />
          </label>
          <button type="button" onClick={() => {
            olderRequest.current?.abort();
            setBrowsingHistory(false);
            setLoading(true);
            setRefresh(value => value + 1);
          }}
            className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs"><RefreshCw className="h-3.5 w-3.5" />刷新最新</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {error && <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</p>}
          {!page?.entries.length && !error && <p role="status" className="px-3 py-5 text-sm text-slate-600">
            {loading ? '正在读取沟通记录…' : query.trim() ? '未找到匹配的消息。' : '本机尚无微信消息记录。'}
          </p>}
          <ol className="space-y-2.5">
            {page?.entries.map(entry => (
              <li key={entry.id} className={`rounded-lg border px-3.5 py-2.5 ${entry.direction === 'incoming' ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50'}`}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs text-slate-600">
                  <strong className="text-[#17243a]">{entry.direction === 'incoming' ? '微信发来' : 'Bot 回复'}</strong>
                  <span title={entry.sender} className="max-w-[40%] truncate">{entry.sender}</span>
                  <span>{readableTime(entry.at)}</span>
                  <span className={entry.status === 'failed' || entry.status === 'interrupted' ? 'font-medium text-rose-700' : 'font-medium'}>{statusLabels[entry.status]}</span>
                </div>
                <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">{entry.text}</p>
                {entry.error && <p className="mt-1 break-words text-xs text-rose-700">{entry.error}</p>}
              </li>
            ))}
          </ol>
          {page?.nextBefore && <button type="button" onClick={() => void loadOlder()} disabled={loading}
            className="btn-secondary mt-3 w-full py-2 text-xs disabled:opacity-50">{loading ? '正在加载…' : '加载更早记录'}</button>}
        </div>
        <footer className="shrink-0 border-t border-slate-200 px-5 py-2.5 text-xs text-slate-500">
          记录来自本机工作台。旧版只保留部分摘要和回执，微信端显示以手机实际收到的消息为准。
        </footer>
      </section>
    </div>
  );
}
