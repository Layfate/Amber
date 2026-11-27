// Amber built-in terminal agent.
// Talks to any OpenAI-compatible endpoint (OpenRouter, Ollama) and can use tools
// on this computer: run shell commands, read / write / edit files, list folders.
// Runs inside a pty with ELECTRON_RUN_AS_NODE=1, so no separate Node install is needed.

const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const { spawn } = require('child_process');

const PROVIDER = process.env.AGENT_PROVIDER || 'openrouter';
const BASE_URL = (process.env.AGENT_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const API_KEY = process.env.AGENT_API_KEY || '';
let MODEL = process.env.AGENT_MODEL || '';
const FULL_ACCESS = process.env.AGENT_FULL_ACCESS === '1';
const NOTES_DIR = process.env.AGENT_NOTES_DIR || '';
const isWin = process.platform === 'win32';

/* ------------------------------------------------------------------ colors */
const c = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m', italic: '\x1b[3m',
  red: '\x1b[38;5;203m', green: '\x1b[38;5;114m', yellow: '\x1b[38;5;221m',
  blue: '\x1b[38;5;75m', amber: '\x1b[38;5;214m', cyan: '\x1b[38;5;80m', gray: '\x1b[38;5;244m',
};
const out = (s) => process.stdout.write(s);
const line = (s = '') => out(s + '\r\n');
const nl = (s) => s.replace(/\r?\n/g, '\r\n');

/* ------------------------------------------------------------------- tools */
const tools = [
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: `Run a shell command on the user's computer (${isWin ? 'Windows PowerShell' : 'bash'}). Returns stdout, stderr and exit code.`,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command to run.' },
          cwd: { type: 'string', description: 'Working directory (optional, defaults to current).' },
          timeout_seconds: { type: 'number', description: 'Timeout in seconds (default 120).' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file and return its contents.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a text file with the given content. Creates parent folders.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace an exact snippet of text in a file with new text. old_text must appear exactly once.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
        required: ['path', 'old_text', 'new_text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and folders in a directory.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
];

const resolveP = (p) => path.resolve(String(p || '.').replace(/^~(?=$|[\\/])/, os.homedir()));
const clip = (s, n = 20000) => (s.length > n ? s.slice(0, n) + `\n…[truncated ${s.length - n} chars]` : s);

function runCommand({ command, cwd, timeout_seconds }) {
  return new Promise((resolve) => {
    const file = isWin ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
    const args = isWin ? ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command] : ['-lc', command];
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.AGENT_API_KEY;
    const child = spawn(file, args, { cwd: cwd ? resolveP(cwd) : process.cwd(), env, windowsHide: true });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); stderr += `\n[timed out after ${timeout_seconds || 120}s]`; }, (timeout_seconds || 120) * 1000);
    child.stdout.on('data', (d) => { stdout += d; out(c.gray + nl(String(d)) + c.reset); });
    child.stderr.on('data', (d) => { stderr += d; out(c.red + nl(String(d)) + c.reset); });
    child.on('error', (e) => { clearTimeout(timer); resolve(`error: ${e.message}`); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(clip(`exit code: ${code}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`));
    });
  });
}

async function execTool(name, args) {
  switch (name) {
    case 'run_command': return runCommand(args);
    case 'read_file': return clip(fs.readFileSync(resolveP(args.path), 'utf8'), 60000);
    case 'write_file': {
      const p = resolveP(args.path);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, args.content ?? '', 'utf8');
      return `wrote ${Buffer.byteLength(args.content ?? '')} bytes to ${p}`;
    }
    case 'edit_file': {
      const p = resolveP(args.path);
      const src = fs.readFileSync(p, 'utf8');
      const count = src.split(args.old_text).length - 1;
      if (count !== 1) return `error: old_text found ${count} times (must be exactly 1)`;
      fs.writeFileSync(p, src.replace(args.old_text, () => args.new_text), 'utf8');
      return `edited ${p}`;
    }
    case 'list_dir': {
      const p = resolveP(args.path);
      return fs.readdirSync(p, { withFileTypes: true })
        .map((d) => (d.isDirectory() ? d.name + '/' : d.name)).join('\n') || '(empty)';
    }
    default: return `error: unknown tool ${name}`;
  }
}

function describeTool(name, a) {
  switch (name) {
    case 'run_command': return `${c.yellow}$${c.reset} ${a.command}${a.cwd ? c.gray + `  (in ${a.cwd})` + c.reset : ''}`;
    case 'read_file': return `${c.blue}read${c.reset} ${a.path}`;
    case 'write_file': return `${c.green}write${c.reset} ${a.path} ${c.gray}(${(a.content || '').length} chars)${c.reset}`;
    case 'edit_file': return `${c.green}edit${c.reset} ${a.path}`;
    case 'list_dir': return `${c.blue}ls${c.reset} ${a.path}`;
    default: return name;
  }
}
const needsApproval = (name) => !FULL_ACCESS && ['run_command', 'write_file', 'edit_file'].includes(name);

/* --------------------------------------------------------------------- chat */
function systemPrompt() {
  return [
    `You are an AI agent running inside "Amber", a notepad app with a built-in terminal.`,
    `You have tools that act directly on the user's computer: run shell commands, read, write and edit files, list folders.`,
    `Platform: ${os.platform()} ${os.release()} (${isWin ? 'PowerShell' : 'bash'}). User home: ${os.homedir()}.`,
    `Current working directory: ${process.cwd()}.`,
    NOTES_DIR ? `The user's notes are Markdown files in: ${NOTES_DIR} (one .md file per note; editing them updates the notepad live).` : '',
    `Today is ${new Date().toDateString()}.`,
    `Be concise. Use tools when they help instead of guessing. Explain briefly what you did.`,
  ].filter(Boolean).join('\n');
}

let messages = [{ role: 'system', content: systemPrompt() }];
let toolsEnabled = true;
let abort = null;

async function streamCompletion() {
  abort = new AbortController();
  const body = { model: MODEL, messages, stream: true };
  if (toolsEnabled) body.tools = tools;
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` };
  if (PROVIDER === 'openrouter') { headers['HTTP-Referer'] = 'https://github.com/amber-notes'; headers['X-Title'] = 'Amber'; }

  const res = await fetch(BASE_URL + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal: abort.signal });
  if (!res.ok) {
    const text = await res.text();
    if (toolsEnabled && res.status === 400 && /tool/i.test(text)) {
      toolsEnabled = false;
      line(`${c.yellow}! ${MODEL} doesn't support tools — continuing as plain chat (no computer access).${c.reset}`);
      return streamCompletion();
    }
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 600)}`);
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', content = '', inReasoning = false, started = false;
  const calls = [];

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const raw = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!raw.startsWith('data:')) continue;
      const data = raw.slice(5).trim();
      if (data === '[DONE]') continue;
      let j; try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
      const d = j.choices?.[0]?.delta;
      if (!d) continue;
      const reasoning = d.reasoning || d.reasoning_content;
      if (reasoning) {
        if (!inReasoning) { out(c.gray + c.italic); inReasoning = true; }
        out(nl(reasoning));
      }
      if (d.content) {
        if (inReasoning) { out(c.reset + '\r\n'); inReasoning = false; }
        if (!started) { started = true; }
        content += d.content;
        out(nl(d.content));
      }
      for (const tc of d.tool_calls || []) {
        const k = tc.index ?? calls.length;
        calls[k] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) calls[k].id = tc.id;
        if (tc.function?.name) calls[k].function.name += tc.function.name;
        if (tc.function?.arguments) calls[k].function.arguments += tc.function.arguments;
      }
    }
  }
  if (inReasoning) out(c.reset);
  if (content && !content.endsWith('\n')) line();
  abort = null;
  const msg = { role: 'assistant', content: content || null };
  const valid = calls.filter(Boolean).map((tc, n) => ({ ...tc, id: tc.id || `call_${Date.now()}_${n}` }));
  if (valid.length) msg.tool_calls = valid;
  return msg;
}

async function turn(userText) {
  messages.push({ role: 'user', content: userText });
  for (let step = 0; step < 40; step++) {
    out(c.amber + '● ' + c.reset);
    const msg = await streamCompletion();
    messages.push(msg);
    if (!msg.tool_calls) return;
    for (const tc of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(tc.function.arguments || '{}'); } catch {}
      line(`  ${c.gray}↳${c.reset} ${describeTool(tc.function.name, args)}`);
      let result;
      if (needsApproval(tc.function.name)) {
        const ok = await ask(`    ${c.yellow}allow? [y/N] ${c.reset}`);
        if (!/^y(es)?$/i.test(ok.trim())) {
          messages.push({ role: 'tool', tool_call_id: tc.id, content: 'The user denied this action.' });
          continue;
        }
      }
      try { result = await execTool(tc.function.name, args); } catch (e) { result = `error: ${e.message}`; }
      if (tc.function.name !== 'run_command') {
        const preview = String(result).split('\n').slice(0, 3).join(' · ').slice(0, 140);
        line(`    ${c.gray}${preview}${c.reset}`);
      }
      messages.push({ role: 'tool', tool_call_id: tc.id, content: String(result) });
    }
  }
  line(`${c.yellow}! stopped after 40 steps${c.reset}`);
}

/* ---------------------------------------------------------------------- repl */
// Bracketed paste: the terminal wraps pasted text in ESC[200~ … ESC[201~. Newlines
// inside a paste become a visible ↵ marker so the whole paste is one message.
const PASTE_NL = '↵';
const { Transform } = require('stream');
let inPaste = false, carry = '';
const input = new Transform({
  transform(chunk, _enc, cb) {
    let s = carry + chunk.toString('utf8');
    carry = '';
    const partial = s.match(/\x1b(\[(2(0([01])?)?)?)?$/);
    if (partial) { carry = partial[0]; s = s.slice(0, -carry.length); }
    let res = '';
    for (let i = 0; i < s.length; i++) {
      if (s.startsWith('\x1b[200~', i)) { inPaste = true; i += 5; continue; }
      if (s.startsWith('\x1b[201~', i)) { inPaste = false; i += 5; continue; }
      const ch = s[i];
      if (inPaste && (ch === '\r' || ch === '\n')) { if (ch === '\r' && s[i + 1] === '\n') i++; res += PASTE_NL; continue; }
      res += ch;
    }
    cb(null, res);
  },
});
input.isTTY = true;
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.pipe(input);
out('\x1b[?2004h');
process.on('exit', () => out('\x1b[?2004l'));

const rl = readline.createInterface({ input, output: process.stdout, terminal: true, historySize: 200 });
let busy = false;
let asking = null;

function ask(q) {
  return new Promise((resolve) => { asking = resolve; out(q); });
}
const prompt = () => { rl.setPrompt(`${c.cyan}❯${c.reset} `); rl.prompt(); };

function banner() {
  const name = PROVIDER === 'openrouter' ? 'OpenRouter' : 'Ollama';
  line();
  line(`  ${c.bold}${c.amber}◆ Amber Agent${c.reset}  ${c.gray}·${c.reset} ${name} ${c.gray}·${c.reset} ${c.cyan}${MODEL || '(no model)'}${c.reset}`);
  line(`  ${c.gray}cwd ${process.cwd()}${c.reset}`);
  line(FULL_ACCESS
    ? `  ${c.red}● full access${c.reset}${c.gray} — commands and file edits run without asking${c.reset}`
    : `  ${c.green}● safe mode${c.reset}${c.gray} — asks before running commands or editing files${c.reset}`);
  line(`  ${c.gray}/help for commands · Ctrl+C to stop a reply${c.reset}`);
  line();
}

async function handle(text) {
  const t = text.trim();
  if (!t) return;
  if (t === '/exit' || t === '/quit') process.exit(0);
  if (t === '/help') {
    line(`  ${c.cyan}/clear${c.reset}          start a new conversation`);
    line(`  ${c.cyan}/model <id>${c.reset}     switch model (e.g. /model openai/gpt-4o)`);
    line(`  ${c.cyan}/exit${c.reset}           quit the agent`);
    return;
  }
  if (t === '/clear') { messages = [{ role: 'system', content: systemPrompt() }]; out('\x1bc'); banner(); return; }
  if (t.startsWith('/model')) {
    const m = t.slice(6).trim();
    if (m) { MODEL = m; toolsEnabled = true; }
    line(`  model: ${c.cyan}${MODEL}${c.reset}`);
    return;
  }
  busy = true;
  try { await turn(text); }
  catch (e) {
    if (e.name === 'AbortError') line(`\r\n${c.gray}(stopped)${c.reset}`);
    else {
      line(`\r\n${c.red}✖ ${e.message}${c.reset}`);
      if (/fetch failed|ECONNREFUSED/i.test(e.message) && PROVIDER === 'ollama')
        line(`${c.gray}  Is Ollama running? Install from https://ollama.com, then: ollama pull ${MODEL}${c.reset}`);
    }
  } finally { busy = false; abort = null; }
}

rl.on('line', async (text) => {
  text = text.split(PASTE_NL).join('\n');
  if (asking) { const r = asking; asking = null; r(text); return; }
  if (busy) return;
  await handle(text);
  line();
  prompt();
});

rl.on('SIGINT', () => {
  if (abort) { abort.abort(); return; }
  if (asking) { const r = asking; asking = null; line(); r('n'); return; }
  line(`${c.gray}  (type /exit to quit)${c.reset}`);
  prompt();
});

banner();
if (!API_KEY && PROVIDER === 'openrouter') {
  line(`  ${c.yellow}No OpenRouter API key set.${c.reset} Open ${c.bold}Settings${c.reset} (gear icon) and paste your key from https://openrouter.ai/keys`);
  line();
}
prompt();
