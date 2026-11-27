// Builds the built-in agent (agent/) and puts it where Tauri bundles sidecars from:
//   src-tauri/binaries/amber-agent-<target triple>[.exe]
// Runs before `tauri dev` / `tauri build`; pass --release for an optimized build.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const release = process.argv.includes('--release');

// `tauri build --target <triple>` passes the triple on; otherwise build for this machine.
const host = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)[1].trim();
const target = process.env.TAURI_ENV_TARGET_TRIPLE || host;
const crossTarget = target !== host;

const args = ['build', '-p', 'amber-agent', ...(release ? ['--release'] : []), ...(crossTarget ? ['--target', target] : [])];
console.log(`[build-agent] cargo ${args.join(' ')}`);
execFileSync('cargo', args, { cwd: root, stdio: 'inherit' });

const exe = target.includes('windows') ? '.exe' : '';
const built = join(root, 'target', ...(crossTarget ? [target] : []), release ? 'release' : 'debug', `amber-agent${exe}`);
const dest = join(root, 'src-tauri', 'binaries', `amber-agent-${target}${exe}`);
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(built, dest);
console.log(`[build-agent] ${dest}`);
