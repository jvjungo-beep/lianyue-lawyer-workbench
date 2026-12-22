import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('审查立场必须显式选择：不默认甲方；通用=先问立场、不改条款', () => {
  const source = readFileSync(fileURLToPath(new URL('./components/ContractReviewView.tsx', import.meta.url)), 'utf8');
  assert.doesNotMatch(source, /useState<ContractReviewRole>\('甲方'\)/);
  assert.match(source, /useState<ContractReviewRole \| ''>\(''\)/);
  assert.match(source, /请选择审查立场（必选）/);
  assert.match(source, /if \(!role\)/);
  assert.match(source, /通用（中立双视角；先只问立场、不改条款）/);
  assert.match(source, /未确认立场前不会发起审查/);
});
