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

function validatedTitle(title: unknown, context = '律师'): LawyerTitle {
  if (title === '律师' || title === '实习律师') return title;
  throw new Error(`${context}职务非法：${String(title ?? '') || '空'}；职务只能是律师或实习律师`);
}

function mapRow(row: LawyerRow): LawyerProfile {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone || '',
    title: validatedTitle(row.title, `律师“${row.name}”`),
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
  return title === undefined ? '律师' : validatedTitle(title);
}

function defaultFlag(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw Object.assign(new Error('默认主办标志必须是布尔值'), { statusCode: 400 });
  return value ? 1 : 0;
}

function sanitizePhone(phone: unknown): string {
  return String(phone || '').replace(/[^\d+\-]/g, '').slice(0, 20);
}

function withLawyerTransaction<T>(db: ReturnType<typeof getDb>, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  let active = true;
  try {
    const result = action();
    db.exec('COMMIT');
    active = false;
    return result;
  } catch (error) {
    if (active) db.exec('ROLLBACK');
    throw error;
  }
}

export function createLawyer(input: { name: string; phone?: string; title?: string; isDefault?: boolean }): LawyerProfile {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('律师姓名不能为空');
  // 先完成全部校验，再在事务中切换默认并插入；失败不会把旧默认清空。
  const title = normalizeTitle(input.title);
  const phone = sanitizePhone(input.phone);
  const db = getDb();
  const now = new Date().toISOString();
  const id = `lawyer_${crypto.randomUUID().slice(0, 8)}`;
  const isDefault = defaultFlag(input.isDefault, 0);
  withLawyerTransaction(db, () => {
    if (isDefault) db.exec('UPDATE lawyers SET is_default = 0');
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM lawyers').get() as { m: number };
    db.prepare(
      'INSERT INTO lawyers (id, name, phone, title, is_default, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, name, phone, title, isDefault, (maxOrder?.m || 0) + 1, now, now);
  });
  const row = db.prepare('SELECT * FROM lawyers WHERE id = ?').get(id) as unknown as LawyerRow;
  return mapRow(row);
}

export function updateLawyer(id: string, patch: { name?: string; phone?: string; title?: string; isDefault?: boolean; sortOrder?: number }): LawyerProfile {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM lawyers WHERE id = ?').get(id) as LawyerRow | undefined;
  if (!existing) throw new Error('律师不存在');
  const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  if (!nextName) throw new Error('律师姓名不能为空');
  const nextTitle = patch.title !== undefined ? normalizeTitle(patch.title) : validatedTitle(existing.title);
  const nextSortOrder = patch.sortOrder !== undefined ? patch.sortOrder : existing.sort_order;
  if (!Number.isFinite(nextSortOrder) || !Number.isSafeInteger(Math.trunc(nextSortOrder))) throw new Error('律师排序必须是有效整数');
  const nextPhone = patch.phone !== undefined ? sanitizePhone(patch.phone) : existing.phone;
  const nextDefault = defaultFlag(patch.isDefault, existing.is_default);
  withLawyerTransaction(db, () => {
    if (patch.isDefault !== undefined && nextDefault) db.exec('UPDATE lawyers SET is_default = 0');
    db.prepare(
      'UPDATE lawyers SET name = ?, phone = ?, title = ?, is_default = ?, sort_order = ?, updated_at = ? WHERE id = ?'
    ).run(nextName, nextPhone, nextTitle, nextDefault, Math.trunc(nextSortOrder), new Date().toISOString(), id);
  });
  const row = db.prepare('SELECT * FROM lawyers WHERE id = ?').get(id) as unknown as LawyerRow;
  return mapRow(row);
}

export function deleteLawyer(id: string): void {
  const db = getDb();
  const result = db.prepare('DELETE FROM lawyers WHERE id = ?').run(id);
  if (result.changes === 0) throw new Error('律师不存在');
}

/** 按勾选 id 顺序解析律师1/律师2（生成委托手续用）；不回退默认律师，不静默截断或接受重复选择。 */
export function resolveLawyersByIds(ids: string[]): Array<{ name: string; phone: string; title: LawyerTitle }> {
  if (!Array.isArray(ids)) throw new Error('律师选择必须是 ID 列表');
  const uniqueIds: string[] = [];
  for (const rawId of ids) {
    if (typeof rawId !== 'string' || !rawId.trim()) throw new Error('律师 ID 不能为空且必须是字符串');
    const id = rawId.trim();
    if (!uniqueIds.includes(id)) uniqueIds.push(id);
  }
  if (uniqueIds.length > 2) throw new Error('委托手续最多选择两名律师');
  if (!uniqueIds.length) return [];

  const db = getDb();
  return uniqueIds.map((id) => {
    const row = db.prepare('SELECT * FROM lawyers WHERE id = ?').get(id) as LawyerRow | undefined;
    if (!row) throw new Error(`勾选的律师不在名册中：${id}`);
    const found = mapRow(row);
    return { name: found.name, phone: found.phone, title: found.title };
  });
}
