import crypto from 'node:crypto';
import type { LawyerProfile, LawyerTitle } from '@litigation/shared';
import { getDb } from './db.js';

interface LawyerRow {
  id: string;
  name: string;
  phone: string;
  title: string;
  is_default: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

function mapRow(row: LawyerRow): LawyerProfile {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone || '',
    title: row.title === '实习律师' ? '实习律师' : '律师',
    isDefault: row.is_default === 1,
    sortOrder: row.sort_order || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function listLawyers(): LawyerProfile[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM lawyers ORDER BY sort_order ASC, created_at ASC').all() as unknown as LawyerRow[];
  return rows.map(mapRow);
}

function normalizeTitle(title: unknown): LawyerTitle {
  return title === '实习律师' ? '实习律师' : '律师';
}

function sanitizePhone(phone: unknown): string {
  return String(phone || '').replace(/[^\d+\-]/g, '').slice(0, 20);
}

export function createLawyer(input: { name: string; phone?: string; title?: string; isDefault?: boolean }): LawyerProfile {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('律师姓名不能为空');
  const db = getDb();
  const now = new Date().toISOString();
  const id = `lawyer_${crypto.randomUUID().slice(0, 8)}`;
  const isDefault = input.isDefault ? 1 : 0;
  if (isDefault) db.exec('UPDATE lawyers SET is_default = 0');
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM lawyers').get() as { m: number };
  db.prepare(
    'INSERT INTO lawyers (id, name, phone, title, is_default, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, name, sanitizePhone(input.phone), normalizeTitle(input.title), isDefault, (maxOrder?.m || 0) + 1, now, now);
  return listLawyers().find((l) => l.id === id)!;
}

export function updateLawyer(id: string, patch: { name?: string; phone?: string; title?: string; isDefault?: boolean; sortOrder?: number }): LawyerProfile {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM lawyers WHERE id = ?').get(id) as LawyerRow | undefined;
  if (!existing) throw new Error('律师不存在');
  if (patch.isDefault === true) db.exec('UPDATE lawyers SET is_default = 0');
  const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  if (!nextName) throw new Error('律师姓名不能为空');
  db.prepare(
    'UPDATE lawyers SET name = ?, phone = ?, title = ?, is_default = ?, sort_order = ?, updated_at = ? WHERE id = ?'
  ).run(
    nextName,
    patch.phone !== undefined ? sanitizePhone(patch.phone) : existing.phone,
    patch.title !== undefined ? normalizeTitle(patch.title) : existing.title,
    patch.isDefault === undefined ? existing.is_default : (patch.isDefault ? 1 : 0),
    patch.sortOrder !== undefined ? Math.trunc(patch.sortOrder) : existing.sort_order,
    new Date().toISOString(),
    id
  );
  return listLawyers().find((l) => l.id === id)!;
}

export function deleteLawyer(id: string): void {
  const db = getDb();
  const result = db.prepare('DELETE FROM lawyers WHERE id = ?').run(id);
  if (result.changes === 0) throw new Error('律师不存在');
}

/** 按勾选 id 顺序解析律师1/律师2（生成委托手续用） */
export function resolveLawyersByIds(ids: string[]): Array<{ name: string; phone: string; title: string }> {
  const all = listLawyers();
  const picked: Array<{ name: string; phone: string; title: string }> = [];
  for (const id of ids.slice(0, 2)) {
    const found = all.find((l) => l.id === id);
    if (!found) throw new Error(`勾选的律师不在名册中：${id}`);
    picked.push({ name: found.name, phone: found.phone, title: found.title });
  }
  if (!picked.length) {
    const fallback = all.find((l) => l.isDefault) || all[0];
    if (fallback) picked.push({ name: fallback.name, phone: fallback.phone, title: fallback.title });
  }
  return picked;
}
