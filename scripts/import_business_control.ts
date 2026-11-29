import path from 'node:path';
import { importBusinessControlDeadlines } from '../apps/server/src/businessControlImport.js';

const sourcePath = process.argv[2];
const apply = process.argv.includes('--apply');
if (!sourcePath) {
  console.error('用法：pnpm --filter @litigation/server exec tsx ../../scripts/import_business_control.ts <deadlines.json|排期表.xlsx|.csv> [--apply]');
  process.exit(1);
}

const result = await importBusinessControlDeadlines(path.resolve(process.env.INIT_CWD || process.cwd(), sourcePath), apply);
console.log(JSON.stringify(result, null, 2));
