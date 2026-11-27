// Starts the release build with --smoke-test: the window opens, a terminal tab runs a
// command, and the app exits 0 on success (1 on failure). Build first: npm run dist
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const exe = join(root, 'target', 'release', process.platform === 'win32' ? 'amber.exe' : 'amber');
if (!existsSync(exe)) {
  console.error(`No build at ${exe}. Run "npm run dist" first.`);
  process.exit(1);
}
const r = spawnSync(exe, ['--smoke-test'], { stdio: 'inherit', timeout: 120000 });
console.log(r.status === 0 ? '[smoke] PASS' : `[smoke] FAIL (exit ${r.status})`);
process.exit(r.status ?? 1);
