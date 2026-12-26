import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WechatConversationEntry } from '@litigation/shared';
import type { sendFile, sendText } from './ilinkClient.js';
import { wechatDataRoot } from './store.js';
import { assertSafeLocalSqliteRoot } from '../nutstoreGuard.js';

type Status = WechatConversationEntry['status'];
type RecordedMessage = Omit<WechatConversationEntry, 'id'> & { key: string };
function withConversation<T>(run: (db: DatabaseSync) => T): T {
  const root = wechatDataRoot();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  let realRoot = root;
  try { realRoot = fs.realpathSync(root); } catch { /* use resolved */ }
  assertSafeLocalSqliteRoot(realRoot);
  const file = path.join(root, 'wechat-conversations.sqlite');
  fs.closeSync(fs.openSync(file, 'a', 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, at TEXT NOT NULL,
        direction TEXT NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL,
        status TEXT NOT NULL, error TEXT
      );
      CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);`);
    return run(db);
  } finally {
    db.close();
  }
}

function insertMessage(db: DatabaseSync, entry: RecordedMessage) {
  db.prepare(`INSERT OR IGNORE INTO messages(key, at, direction, sender, text, status, error)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(entry.key, entry.at, entry.direction, entry.sender, entry.text, entry.status, entry.error || null);
}

export function saveWechatConversation(entry: RecordedMessage): void {
  withConversation(db => insertMessage(db, entry));
}

export function importLegacyWechatConversations(entries: RecordedMessage[]): void {
  withConversation(db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!db.prepare("SELECT 1 FROM migrations WHERE name='legacy'").get()) {
        for (const entry of entries.sort((a, b) => a.at.localeCompare(b.at))) insertMessage(db, entry);
        db.prepare("INSERT INTO migrations VALUES ('legacy')").run();
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

export function persistWechatConversation(write: () => void): void {
  try { write(); } catch (error) {
    console.warn('[wechat] 无法写入本机沟通记录', (error as NodeJS.ErrnoException).code || 'storage error');
  }
}

export function setWechatConversationStatus(key: string, status: Status, error?: string): void {
  withConversation(db => {
    db.prepare('UPDATE messages SET status=?, error=? WHERE key=?').run(status, error || null, key);
  });
}

export function recoverInterruptedWechatConversations(): void {
  withConversation(db => {
    db.prepare("UPDATE messages SET status='interrupted' WHERE status IN ('processing','sending')").run();
  });
}

export function trackedWechatSend(send: typeof sendText): typeof sendText {
  return async (params) => {
    const key = `out:${crypto.randomUUID()}`;
    persistWechatConversation(() => saveWechatConversation({
      key, at: new Date().toISOString(), direction: 'outgoing',
      sender: params.to, text: params.text, status: 'sending'
    }));
    try {
      await send(params);
      persistWechatConversation(() => setWechatConversationStatus(key, 'sent'));
    } catch (error) {
      persistWechatConversation(() => setWechatConversationStatus(key, 'failed', (error as Error).message));
      throw error;
    }
  };
}

export function trackedWechatFileSend(send: typeof sendFile): typeof sendFile {
  return async (params) => {
    const key = `out-file:${crypto.randomUUID()}`;
    const fileName = path.basename(params.fileName || params.filePath);
    persistWechatConversation(() => saveWechatConversation({
      key, at: new Date().toISOString(), direction: 'outgoing',
      sender: params.to, text: `[附件] ${fileName}`, status: 'sending'
    }));
    try {
      const result = await send(params);
      persistWechatConversation(() => setWechatConversationStatus(key, 'sent'));
      return result;
    } catch (error) {
      persistWechatConversation(() => setWechatConversationStatus(key, 'failed', (error as Error).message));
      throw error;
    }
  };
}

export function listWechatConversations(before: number, q: string) {
  const pageSize = 50;
  const entries = withConversation(db => {
    const rows = db.prepare(`SELECT id, at, direction, sender, text, status, error
      FROM messages WHERE id < ? AND (? = '' OR instr(lower(text), lower(?)) > 0 OR instr(lower(sender), lower(?)) > 0)
      ORDER BY id DESC LIMIT ?`).all(before, q, q, q, pageSize + 1) as unknown as WechatConversationEntry[];
    return rows;
  });
  return { entries: entries.slice(0, pageSize), nextBefore: entries.length > pageSize ? entries[pageSize - 1].id : undefined };
}
