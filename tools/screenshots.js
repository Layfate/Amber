// Takes the README screenshots from the real app, rendered at 2x for sharp HD images.
//   npx electron tools/screenshots.js [shot ...]
// Uses demo notes in a throwaway folder (C:\Amber\Notes on Windows) and a temporary
// settings folder, so nothing from your own notes or settings appears.
// Shots: launcher, settings, claude (Claude Code answers a question about a note,
// captured in dark and light). Images go to assets/screenshots/.
const { app, BrowserWindow, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = process.platform === 'win32' ? 'C:\\Amber' : path.join(os.tmpdir(), 'Amber');
const NOTES = path.join(ROOT, 'Notes');
const OUT = path.join(__dirname, '..', 'assets', 'screenshots');
const W = 1440, H = 900;
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('-') && !a.endsWith('.js'));
const want = (s) => !wanted.length || wanted.includes(s);

app.commandLine.appendSwitch('force-device-scale-factor', '2');
app.commandLine.appendSwitch('high-dpi-support', '1');

// ------------------------------------------------------------------ demo data
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(path.join(NOTES, 'assets'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'userData'), { recursive: true });
app.setPath('userData', path.join(ROOT, 'userData'));
fs.writeFileSync(path.join(ROOT, 'userData', 'settings.json'), JSON.stringify({
  notesDir: NOTES, theme: 'dark', fullAccess: true, split: 0.5, fontSize: 13,
}));

const NOTE_FILES = {
  'Trip to Lisbon': `Trip to Lisbon — 4 days in May

Flights
- Out: Fri 7 May, 07:40 → 10:15
- Back: Tue 11 May, 18:05 → 21:30

Where to stay
Alfama or Príncipe Real. Want somewhere walkable with a view; budget around €140 a night.

Things we want to do
- Tram 28 early in the morning before the crowds
- Pastéis de Belém + Jerónimos Monastery
- Day trip to Sintra (Pena Palace, Quinta da Regaleira)
- Sunset at Miradouro da Senhora do Monte
- LX Factory on Sunday
- Fado night in Alfama
- Time Out Market for lunch one day
- Cascais beach if the weather is good

Open questions
- Car for Sintra, or train?
- Do we need to book Pena Palace tickets ahead?
`,
  'Weekly planning': `Week 21

Must do
- Finish the onboarding redesign review
- Reply to Sam about the Q3 roadmap
- Book dentist

Should do
- Clean up the photo backup
- Read two chapters of "The Design of Everyday Things"

Notes
Energy was low on Wednesday — try moving deep work to mornings.
`,
  'Recipe ideas': `Recipe ideas

Miso butter pasta
Spaghetti, white miso, butter, garlic, black pepper, lots of parmesan. 15 minutes.

Crispy chickpea bowl
Roast chickpeas with smoked paprika, rice, cucumber, yogurt-tahini sauce.

Shakshuka for Sunday
`,
  'Reading list': `Reading list

- Four Thousand Weeks — Oliver Burkeman
- The Pragmatic Programmer
- Piranesi — Susanna Clarke
- Thinking in Systems — Donella Meadows
`,
  'Side project ideas': `Side project ideas

1. A tiny habit tracker that lives in the menu bar
2. Turn voice memos into tidy notes automatically
3. Weekend: a plant-watering reminder with a soil sensor
`,
  'Meeting — design review': `Design review, Tuesday

Attendees: Maya, Jon, Priya

- New empty states approved
- Dark mode contrast on secondary text needs another pass
- Ship the settings redesign behind a flag first

Action items
- Jon: update the color tokens
- Priya: write the release note
`,
};
let t0 = Date.now();
for (const [name, body] of Object.entries(NOTE_FILES).reverse()) {
  const f = path.join(NOTES, name + '.md');
  fs.writeFileSync(f, body);
  t0 -= 3600e3;
  fs.utimesSync(f, new Date(t0), new Date(t0));
}
const now = new Date();
fs.utimesSync(path.join(NOTES, 'Trip to Lisbon.md'), now, now);

// ------------------------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let win;
const js = (code) => win.webContents.executeJavaScript(code);
async function waitFor(code, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(code).catch(() => false)) return true; await sleep(250); }
  throw new Error('timed out waiting for: ' + code);
}
async function shot(name) {
  await sleep(600);
  const img = await win.webContents.capturePage();
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, name + '.png');
  fs.writeFileSync(file, img.toPNG({ scaleFactor: 2 }));
  const s = img.getSize(2);
  console.log(`[shot] ${file} ${s.width}x${s.height}`);
}
// Text currently on the active terminal's screen.
const termText = `(() => { const t = tabs.get(activeKey); if (!t) return ''; const b = t.term.buffer.active; let s = '';
  for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) || '') + '\\n'; return s; })()`;
async function waitForTerm(re, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const s = await js(termText); if (re.test(s)) return s; await sleep(500); }
  const s = await js(termText);
  throw new Error(`terminal never matched ${re}:\n${s.slice(-1500)}`);
}
async function setTheme(t) {
  await js(`setTheme('${t}')`);
  await sleep(800);
}
async function resetUi() {
  await js(`for (const k of [...tabs.keys()]) closeTab(k); document.querySelector('#settingsModal').hidden = true; 0`);
}

// ---------------------------------------------------------------------- run
app.on('browser-window-created', (_e, w) => {
  win = w;
  w.once('ready-to-show', () => {});
  w.webContents.once('did-finish-load', () => main().catch((e) => { console.error('[shot] FAILED', e); app.exit(1); }));
});

async function main() {
  win.setBounds({ x: 0, y: 0, width: W, height: H });
  await waitFor(`typeof notes !== 'undefined' && notes.current === 'Trip to Lisbon'`);
  await sleep(1000);

  if (wanted.includes('probe')) {
    await js(`openTab('shell'); 0`);
    await sleep(4000);
    console.log('[probe]', JSON.stringify(win.getContentBounds()), await js(`JSON.stringify({ inner: innerWidth, dpr: devicePixelRatio,
      stack: termStack.clientWidth, screen: document.querySelector('.term-host:not([hidden]) .xterm-screen')?.getBoundingClientRect().width,
      cols: tabs.get(activeKey).term.cols })`));
  }

  if (want('launcher')) {
    await setTheme('dark');
    await shot('launcher');
  }

  if (want('settings')) {
    await setTheme('light');
    await js(`openSettings(); 0`);
    await shot('settings');
    await resetUi();
  }

  if (want('claude')) {
    await setTheme('dark');
    await js(`openTab('claude'); 0`);
    // Claude Code may ask to trust the folder first; Enter accepts the highlighted "Yes".
    const first = await waitForTerm(/Enter to confirm|\? for shortcuts|bypass permissions on/i, 60000);
    if (/Yes, I trust this folder/i.test(first)) {
      // The highlighted default is "No, exit": move down to "Yes, I trust this folder" (the throwaway demo folder).
      const pick = /❯\s*Yes, I trust/.test(first) ? '\\r' : '\\x1b[B';
      await js(`api.term.write(tabs.get(activeKey).ptyId, '${pick}'); 0`);
      await waitForTerm(/❯\s*Yes, I trust/, 10000);
      await js(`api.term.write(tabs.get(activeKey).ptyId, '\\r'); 0`);
    }
    await waitForTerm(/\? for shortcuts|bypass permissions on/i, 60000);
    await sleep(1500);
    await js(`sendToTerminal('Look at my note "Trip to Lisbon.md" and plan the 4 days for me: add a "Day by day" section to the note that groups the activities by area, and answer the open questions briefly at the end of the note.', true); 0`);
    // Wait for Claude to edit the note and finish its reply.
    await waitFor(`editor.value.includes('Day by day') || editor.value.includes('Day 1')`, 240000);
    await waitForTerm(/(\? for shortcuts|bypass permissions on)[\s\S]*$/i, 240000);
    let last = '', stable = 0;
    while (stable < 6) { await sleep(1000); const s = await js(termText); stable = s === last ? stable + 1 : 0; last = s; }
    await js(`editor.scrollTop = 0; 0`);
    await shot('claude-dark');
    await setTheme('light');
    await sleep(1500);
    await shot('claude-light');
  }

  await resetUi();
  app.exit(0);
}

process.on('exit', () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {} });
require('../src/main.js');
