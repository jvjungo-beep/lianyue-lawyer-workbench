import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatThreadRecord } from '@litigation/shared';
import { ChatThreadBar } from './components/ChatThreadBar';

const thread: ChatThreadRecord = {
  id: 'thread_A',
  caseId: 'case_A',
  channel: 'assistant',
  title: '线程 A',
  messageCount: 2,
  lastMessageAt: '2026-12-21T00:00:00.000Z',
  createdAt: '2026-12-21T00:00:00.000Z',
  updatedAt: '2026-12-21T00:00:00.000Z'
};

test('流式期间历史入口必须真正禁用，不能只禁用新对话', () => {
  const html = renderToStaticMarkup(React.createElement(ChatThreadBar, {
    title: '当前对话',
    threads: [thread],
    activeThreadId: 'thread_A',
    messageCount: 2,
    disabled: true,
    onSelectThread: () => {},
    onNewThread: () => {},
    onRenameThread: async () => {},
    onClearThread: async () => {},
    onDeleteThread: async () => {}
  }));
  assert.match(html, /<button[^>]*disabled=""[^>]*aria-expanded="false"/);
});
