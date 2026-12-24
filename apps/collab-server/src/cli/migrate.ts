import { loadConfig } from '../config.js';
import { createPool, runMigrations } from '../db.js';

const config = loadConfig();
const pool = createPool(config);
try {
  const applied = await runMigrations(pool);
  console.log(JSON.stringify({ applied }));
} finally {
  await pool.end();
}
