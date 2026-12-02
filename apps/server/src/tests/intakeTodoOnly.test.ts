import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-intake-todo-'));
process.env.CASE_STORAGE_ROOT = storage;
const { closeDb } = await import('../db.js');
const { commitIntakeTodoOnly } = await import('../intakeEngine.js');
const { listStandaloneTodos } = await import('../standaloneTodoService.js');

const stagingDir = path.join(storage, '.intake_staging', 'intake_test_todo');

function seedBundle(): void {
  fs.mkdirSync(stagingDir, { recursive: true });
  fs.writeFileSync(path.join(stagingDir, 'bundle.json'), JSON.stringify({
    item: {
      intakeId: 'intake_test_todo',
      originalFileName: '法庭调查通知.pdf',
      ext: '.pdf',
      sizeBytes: 10,
      pageCount: 1,
      parseStatus: 'ready',
      hearing: {
        eventType: '开庭',
        title: '法庭调查',
        eventDate: '2026-12-22',
        eventTime: '09:30',
        place: '东莞中院第六法庭',
        quote: '法庭调查定于 2026 年 12 月 22 日 09:30 进行',
        sourcePage: 1,
        sourceLabel: '第1页'
      },
      preservationExpiries: [],
      matchedCaseId: null
    },
    rawFileName: 'court.pdf',
    mimeType: 'application/pdf',
    sha256: 'abc123',
    pages: []
  }), 'utf-8');
}

after(() => {
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('未立项：短信文书只添加待办，不删除收件箱暂存', () => {
  seedBundle();
  const result = commitIntakeTodoOnly('intake_test_todo');
  assert.equal(result.ok, true);
  assert.equal(result.todos.length, 1);
  assert.equal(result.todos[0].eventDate, '2026-12-22');
  assert.equal(result.todos[0].eventTime, '09:30');
  assert.equal(result.todos[0].title, '法庭调查');
  assert.equal(result.todos[0].sourceIntakeId, 'intake_test_todo');
  assert.equal(fs.existsSync(stagingDir), true, '原件暂存目录必须保留');

  const pending = listStandaloneTodos('pending');
  assert.ok(pending.some((item) => item.id === result.todos[0].id));

  const again = commitIntakeTodoOnly('intake_test_todo');
  assert.equal(again.todos[0].id, result.todos[0].id, '重复点击必须幂等');
});
