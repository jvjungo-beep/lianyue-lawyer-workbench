import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { createSyntheticFixture } from '../fixtures.js';

const { values } = parseArgs({
  options: { workspace: { type: 'string', default: 'lianyue-pilot' } }
});
const pool = createPool(loadConfig());
try {
  const fixture = await createSyntheticFixture(pool, values.workspace!);
  console.log(JSON.stringify(fixture, null, 2));
} finally {
  await pool.end();
}
