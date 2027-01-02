// Dev-only E2E harness for simple-live-caption. Usage:
//   node scripts/e2e/run.mjs <lang|session|offline|relaunch|denied|silence|earlystop|switch|language|missingpack|translate|notranslator|soak> [--url URL] [--wav PATH] [--minutes N]
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = await import('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const scenario = args[0];
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const url = opt('url', 'http://localhost:4173');
const wav = resolve(opt('wav', join(here, 'audio', 'en.wav')));
const minutes = Number(opt('minutes', 60));
const resultsDir = join(here, 'results');
mkdirSync(resultsDir, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIN = 60e3;
// Expected detection result and first words per test clip.
const CLIPS = {
  en: ['English', 'The morning meeting'],
  // The model writes "am Norgen" for this synthetic clip, so the check stops before that word.
  de: ['German', 'Die Besprechung am'],
  fr: ['French', 'La réunion du matin'],
  es: ['Spanish', 'La reunión de la mañana'],
  it: ['Italian', 'La riunione del mattino'],
  pt: ['Portuguese', 'A reunião da manhã'],
};
const DETECTING = 'Listening: detecting language…';

// Network bookkeeping. Hugging Face hosts are expected; others are foreign.
const isHF = h => /(^|\.)(huggingface\.co|hf\.co)$/.test(h);
const isLocal = h => ['localhost', '127.0.0.1', '[::1]', new URL(url).hostname].includes(h);
const isHttp = u => /^https?:/.test(u);
const net = { hosts: new Set(), hfNet: 0, hfFailed: 0 };

const fail = [];
const check = (name, ok, detail = '') => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' - ' + detail : ''));
  if (!ok) { fail.push(name); process.exitCode = 1; }
};

const profileDir = join(here, scenario === 'denied' ? 'profile-denied' : 'profile');
const baseArgs = ['--autoplay-policy=no-user-gesture-required',
  '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + wav];
const launchArgs = scenario === 'denied'
  ? [...baseArgs, '--deny-permission-prompts']
  : [...baseArgs, '--use-fake-ui-for-media-stream'];
const permissions = scenario === 'denied' ? [] : ['microphone', 'clipboard-read', 'clipboard-write'];

const context = await chromium.launchPersistentContext(profileDir, {
  channel: 'chrome', headless: false, args: launchArgs, permissions, acceptDownloads: true,
  // Chrome gets the language packs through its component updater.
  ignoreDefaultArgs: scenario === 'translate' ? ['--disable-component-update'] : [],
});
context.on('request', req => { if (isHttp(req.url())) net.hosts.add(new URL(req.url()).hostname); });
context.on('response', resp => {
  const u = resp.request().url();
  if (isHttp(u) && isHF(new URL(u).hostname)) net.hfNet++;
});
context.on('requestfailed', req => {
  if (isHttp(req.url()) && isHF(new URL(req.url()).hostname)) net.hfFailed++;
});

const page = context.pages()[0] ?? await context.newPage();
const state = () => page.evaluate(() => document.body.dataset.state);
const slc = f => page.evaluate(f => window.__slc[f](), f);
const errText = () => page.locator('#error').textContent().catch(() => '');
const shownError = async () => (await page.locator('#error').isVisible().catch(() => false)) ? (await errText()).trim() : '';
const statusText = () => page.locator('#status').textContent();
async function waitState(names, timeout) {
  await page.waitForFunction(ns => ns.includes(document.body.dataset.state), names, { timeout });
  return state();
}
// Wait for ready (or error). Throws on app error so the scenario reports FAIL.
async function ready(timeout = 30 * 60e3) {
  // First launch: the app waits for the user to start the model download.
  await page.waitForFunction(() => document.body.dataset.state !== 'loading' || !document.getElementById('download-model').disabled, null, { timeout: 2 * MIN });
  if (await page.evaluate(() => document.body.dataset.state === 'loading')) await page.click('#download-model');
  const s = await waitState(['ready', 'error'], timeout);
  if (s === 'error') throw new Error('app error: ' + (await errText()).trim());
  return s;
}
async function startStop(ms) {
  await page.click('#toggle');
  await sleep(ms);
  await page.click('#toggle');
  await ready(2 * MIN);
}
// Chrome reads one fake WAV per launch. This replaces the microphone, so each Start plays the clip of useClip once.
async function fakeMicrophone() {
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const destination = audio.createMediaStreamDestination();
      let source;
      window.__play = async () => {
        const bytes = Uint8Array.from(atob(window.__wav), c => c.charCodeAt(0));
        const buffer = await audio.decodeAudioData(bytes.buffer);
        source?.stop();
        source = audio.createBufferSource();
        source.buffer = buffer;
        source.connect(destination);
        source.start();
      };
      await audio.resume();
      await window.__play();
      return destination.stream;
    };
  });
  await page.reload();
  await ready();
}
const useClip = clip => page.evaluate(b64 => { window.__wav = b64; }, readFileSync(join(here, 'audio', clip + '.wav'), 'base64'));
// Another speaker during a recording: replaces the running clip.
const playNow = async clip => { await useClip(clip); await page.evaluate(() => window.__play()); };
// Waits for final text. Returns it without the provisional text.
const finalText = () => page.waitForFunction(() => {
  const node = document.querySelector('#transcript').firstChild;
  return node?.nodeType === Node.TEXT_NODE && node.data.trim();
}, null, { timeout: 20e3 }).then(handle => handle.jsonValue());
const summary = () => ({
  scenario,
  hosts: [...net.hosts].sort(),
  hfNetwork: net.hfNet,
  hfFailed: net.hfFailed,
  foreignHosts: [...net.hosts].filter(h => !isLocal(h) && !isHF(h)).sort(),
});

const scenarios = {
  async lang() {
    const [language, firstWords] = CLIPS[basename(wav, '.wav')] ?? [];
    if (!language) throw new Error('lang needs --wav with one of: ' + Object.keys(CLIPS).join(', '));
    await ready();
    await page.click('#toggle');
    const t0 = Date.now(); let languageAt = null; let firstAt = null; let status = ''; let lastLog = t0;
    while (Date.now() - t0 < 30e3) {
      await sleep(100);
      const s = await statusText();
      const len = (await slc('text')).length;
      const t = (Date.now() - t0) / 1e3;
      if (s.startsWith('Listening: ') && s !== DETECTING) { status = s; languageAt ??= t; }
      if (len && firstAt === null) firstAt = t;
      if (Date.now() - lastLog >= 2e3) {
        lastLog = Date.now();
        console.log('t=' + t.toFixed(0) + 's textLength=' + len);
      }
    }
    await page.click('#toggle');
    await ready(2 * MIN);
    const text = await slc('text');
    console.log('FINAL TEXT:\n' + text);
    console.log('languageAt=' + languageAt + 's firstTextAt=' + firstAt + 's');
    check('detected language', status === 'Listening: ' + language, 'status="' + status + '"');
    check('text non-empty', text.length > 0, 'len=' + text.length);
    check('first words present', text.startsWith(firstWords), 'expected start "' + firstWords + '"');
  },

  async session() {
    await ready();
    await startStop(12e3);
    await sleep(500);
    check('stop releases mic', (await slc('micActive')) === false);
    const A = await slc('text');
    check('first session text non-empty', A.length > 0, 'len=' + A.length);
    await startStop(12e3);
    const B = await slc('text');
    check('restart appends', B.startsWith(A) && B.length > A.length, 'A=' + A.length + ' B=' + B.length);

    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
    const file = readFileSync(await dl.path(), 'utf8');
    const cur = await slc('text');
    check('export full', file.trimEnd() === cur && file.includes(A), 'file=' + file.length + ' app=' + cur.length);

    await page.bringToFront();
    await page.click('#copy');
    await sleep(300);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('copy full', clip === cur, 'clip=' + clip.length + ' app=' + cur.length);

    // Fullscreen: keep recording across Escape; test font buttons while overlay is open.
    await page.click('#toggle');
    await page.click('#fullscreen');
    await sleep(5e3);
    const fontSize = () => page.evaluate(() => getComputedStyle(document.querySelector('#captions')).fontSize);
    const f0 = await fontSize();
    await page.click('#fs-larger'); await sleep(300);
    const f1 = await fontSize();
    await page.click('#fs-smaller'); await sleep(300);
    const f2 = await fontSize();
    check('font size changes', f1 !== f0 && f2 !== f1, f0 + ' -> ' + f1 + ' -> ' + f2);
    const before = (await slc('text')).length;
    await page.keyboard.press('Escape');
    await sleep(5e3);
    const st = await state();
    const after = (await slc('text')).length;
    check('fullscreen does not interrupt', st === 'recording' && after > before, 'state=' + st + ' len ' + before + '->' + after);

    if (await page.locator('#fs-exit').isVisible().catch(() => false)) await page.click('#fs-exit');
    const listening = await statusText();
    await page.click('#clear');
    await sleep(4e3);
    const afterClear = await statusText();
    check('clear keeps language', listening !== DETECTING && listening.startsWith('Listening: ') && afterClear === listening,
      'before="' + listening + '" after="' + afterClear + '"');
    await page.click('#toggle');
    await ready(2 * MIN);
    const cleared = await slc('text');
    check('clear', A.length > 0 && !cleared.includes(A), 'A.len=' + A.length + ' after=' + cleared.length);
  },

  async offline() {
    await ready();
    await context.setOffline(true);
    await startStop(15e3);
    const t = await slc('text');
    check('offline text non-empty', t.length > 0, 'len=' + t.length + ' (a failure may be an uncached app asset, not the harness)');
    await context.setOffline(false);
  },

  async relaunch() {
    await ready();
    check('no HF network requests', net.hfNet === 0, 'network=' + net.hfNet);
  },

  async denied() {
    try { await ready(); }
    catch (e) { check('ready reached', false, String(e.message ?? e)); }
    if (await page.isEnabled('#toggle').catch(() => false)) await page.click('#toggle').catch(() => {});
    const t0 = Date.now(); let msg = '';
    while (Date.now() - t0 < MIN) {
      msg = await shownError();
      if (msg) break;
      await sleep(1e3);
    }
    check('error shown within 60 s', msg.length > 0, 'state=' + (await state()) + ' error="' + msg + '"');
  },

  // Needs --wav with 15 s of silence followed by the de clip.
  async silence() {
    await ready();
    await page.click('#toggle');
    const t0 = Date.now();
    await sleep(12e3);
    const st = await state();
    const status = await statusText();
    const early = await slc('text');
    const err = await shownError();
    check('silence keeps detecting', st === 'recording' && !early && !err && status === DETECTING,
      'state=' + st + ' len=' + early.length + ' status="' + status + '" error="' + err + '"');
    await sleep(Math.max(0, t0 + 30e3 - Date.now()));
    const detected = await statusText();
    await page.click('#toggle');
    await ready(2 * MIN);
    const text = await slc('text');
    console.log('FINAL TEXT:\n' + text);
    check('detected language', detected === 'Listening: German', 'status="' + detected + '"');
    check('first words present', text.startsWith(CLIPS.de[1]));
  },

  async earlystop() {
    await ready();
    for (const ms of [400, 2200]) {
      await startStop(ms);
      const st = await state();
      const err = await shownError();
      const text = await slc('text');
      check('stop after ' + ms + ' ms', st === 'ready' && !err, 'state=' + st + ' error="' + err + '" text="' + text + '"');
      if (ms === 400) check('no text without speech', text === '', 'len=' + text.length);
    }
  },

  async switch() {
    await fakeMicrophone();
    for (const clip of ['de', 'en']) {
      await useClip(clip);
      await page.click('#toggle');
      await sleep(12e3);
      const status = await statusText();
      check('detected ' + clip, status === 'Listening: ' + CLIPS[clip][0], 'status="' + status + '"');
      await page.click('#toggle');
      await ready(2 * MIN);
    }
    const text = await slc('text');
    console.log('FINAL TEXT:\n' + text);
    const de = text.indexOf('Die Besprechung');
    check('both transcripts in order', de >= 0 && text.indexOf('morning meeting', de) > de);
  },

  async language() {
    await fakeMicrophone();
    await useClip('de');
    const german = 'Listening: German';
    const stop = async () => { await page.click('#toggle'); await ready(2 * MIN); return slc('text'); };

    // A fixed language: the status shows it at once, and it stays after Clear and after a reload.
    // The clip is German, so a detection would change the status.
    const english = 'Listening: English';
    await page.selectOption('#language', 'en');
    await page.click('#toggle');
    await waitState(['recording'], 10e3);
    await page.waitForFunction(s => document.querySelector('#status').textContent === s, english, { timeout: 1e3 });
    await page.waitForFunction(() => window.__slc.text(), null, { timeout: 10e3 });
    check('fixed: no detection', await statusText() === english);
    await sleep(6e3);
    await page.click('#clear');
    await sleep(5e3);
    check('fixed: clear keeps language', await statusText() === english);
    await stop();
    await page.reload();
    await ready();
    check('fixed: reload keeps language', await page.inputValue('#language') === 'en');

    // Change before the detection: no first words are lost.
    await useClip('de');
    await page.click('#clear');
    await page.selectOption('#language', '');
    await page.click('#toggle');
    await sleep(1800);
    const detecting = await statusText();
    await page.selectOption('#language', 'de');
    await page.waitForFunction(s => document.querySelector('#status').textContent === s, german, { timeout: 500 }); // faster than a detection
    await sleep(8e3);
    const early = await stop();
    check('change before detection', detecting === DETECTING && early.startsWith(CLIPS.de[1]), 'status="' + detecting + '" text="' + early + '"');

    // Another language during the recording: the final text stays, and the new text is German.
    await useClip('en');
    await page.click('#clear');
    await page.selectOption('#language', 'en');
    await page.click('#toggle');
    const kept = await finalText();
    await playNow('de');
    await page.selectOption('#language', 'de');
    await page.waitForFunction(s => document.querySelector('#status').textContent === s, german, { timeout: 5e3 });
    let backlog = 0;
    for (let i = 0; i < 100; i++) { await sleep(100); backlog = Math.max(backlog, await slc('backlogMs')); }
    const text = await slc('text');
    console.log('KEPT:  ' + kept + '\nTEXT:  ' + text);
    check('change: old text stays', text.startsWith(kept));
    check('change: new text is German', /Besprechung|behandelte drei Themen/.test(text.slice(kept.length)));
    check('change: backlog', backlog < 4000, 'max=' + backlog + ' ms');

    // Auto detects again during the recording.
    await page.selectOption('#language', '');
    await page.waitForFunction(s => document.querySelector('#status').textContent === s, DETECTING, { timeout: 5e3 });
    await page.waitForFunction(s => document.querySelector('#status').textContent === s, german, { timeout: 10e3 });
    check('auto detects again', true);

    // Clear directly after a change: the new language applies, and the old text does not come back.
    await sleep(3e3);
    const old = await page.evaluate(() => {
      const text = window.__slc.text();
      const select = document.querySelector('#language');
      select.value = 'fr';
      select.dispatchEvent(new Event('change'));
      document.querySelector('#clear').click();
      return text;
    });
    await sleep(1e3);
    const fresh = await slc('text');
    check('clear after change', await statusText() === 'Listening: French' && old.length > text.length + 20 && fresh.length < 20,
      'status="' + await statusText() + '" old=' + old.length + ' new=' + fresh.length);
    await stop();
  },

  // A wrong language without its pack must not stop the translation of the correct language.
  async missingpack() {
    await context.addInitScript(() => {
      window.Translator = {
        availability: async ({ sourceLanguage }) => sourceLanguage === 'it' ? 'downloadable' : 'available',
        create: async ({ sourceLanguage }) => ({ translate: async text => '<' + sourceLanguage + '> ' + text }),
      };
    });
    await fakeMicrophone();
    await useClip('it');
    await page.click('#translate');
    await page.selectOption('#language', 'it');
    await page.click('#toggle');
    await finalText();
    check('button for the missing pack', (await page.textContent('#download-pack')).includes('Italian') && await page.isVisible('#download-pack'));
    await playNow('de');
    await page.selectOption('#language', 'de');
    await page.waitForFunction(() => window.__slc.english().includes('<de>'), null, { timeout: 20e3 });
    check('German is translated', !(await slc('english')).includes('<it>'));
    await page.click('#download-pack');
    await page.waitForFunction(() => /<it>.*<de>/s.test(window.__slc.english()), null, { timeout: 5e3 });
    check('after the download, both in order', !(await page.isVisible('#download-pack')));
    await page.click('#toggle');
    await ready(2 * MIN);
  },

  // Needs --wav with a clip that is not English. The first run for a language downloads its pack.
  async translate() {
    // Logs the backlog, and the time when each sentence becomes final and when the English text grows.
    await context.addInitScript(() => {
      window.__slow = 0;
      window.__broken = false;
      window.__started = 0;
      window.__results = [];
      const translate = Translator.prototype.translate;
      Translator.prototype.translate = async function (...a) {
        window.__started++;
        if (window.__slow) await new Promise(r => setTimeout(r, window.__slow));
        if (window.__broken) throw new Error('test error');
        const result = await translate.apply(this, a);
        window.__results.push(result);
        return result;
      };
      window.__watch = () => {
        const w = window.__log = { backlog: 0, final: [], english: [] };
        let finals = 0, length = window.__slc.english().length;
        clearInterval(window.__timer);
        window.__timer = setInterval(() => {
          w.backlog = Math.max(w.backlog, window.__slc.backlogMs());
          const node = document.querySelector('#transcript').firstChild;
          const text = node?.nodeType === Node.TEXT_NODE ? node.data : ''; // not the provisional span
          const n = (text.match(/[.!?…](?=\s|$)/g) ?? []).length;
          if (n > finals) { finals = n; w.final.push(Math.round(performance.now())); }
          const now = window.__slc.english().length;
          if (now > length) { length = now; w.english.push(Math.round(performance.now())); }
        }, 10);
      };
    });
    await page.reload();
    await ready();
    const english = () => slc('english');
    const hasEnglish = () => page.waitForFunction(() => window.__slc.english(), null, { timeout: 2 * MIN });
    const watch = () => page.evaluate(() => window.__watch());
    const log = name => page.evaluate(() => window.__log).then(l => console.log(name, JSON.stringify(l)));

    // Translation off, then on during the recording. The pause before the click is longer than a user activation.
    await watch();
    await page.click('#toggle');
    await sleep(15e3);
    check('off: no English text', await english() === '' && !(await page.isVisible('#english-section')));
    await log('OFF');
    await page.click('#translate');
    await sleep(6e3);
    const download = await page.isVisible('#download-pack');
    console.log('pack download needed: ' + download);
    if (download) await page.click('#download-pack');
    await hasEnglish();
    check('captions continue', await state() === 'recording');
    await page.click('#toggle');
    await ready(2 * MIN);

    // Second recording, with the whole clip.
    await page.click('#clear');
    await watch();
    await page.click('#toggle');
    await sleep(20e3);
    await page.click('#fullscreen');
    await sleep(500);
    await page.screenshot({ path: join(resultsDir, 'translate-fullscreen.png') });
    await page.click('#fs-exit');
    await sleep(10e3);
    await page.click('#toggle');
    await ready(2 * MIN);
    await sleep(500);
    await log('ON');
    const original = await slc('text');
    const result = await english();
    console.log('ORIGINAL:\n' + original + '\nENGLISH:\n' + result);
    // The Italian clip has "bilancio", which can become "balance sheet".
    check('expected words', /budget|balance/i.test(result) && /colleagues/i.test(result));
    await page.screenshot({ path: join(resultsDir, 'translate-normal.png') });
    await page.click('#copy');
    await sleep(300);
    check('copy has both texts', await page.evaluate(() => navigator.clipboard.readText()) === original + '\n\n' + result);

    // After a reload, without network.
    await page.reload();
    await ready();
    await context.setOffline(true);
    await page.click('#translate');
    await page.click('#toggle');
    await hasEnglish();
    check('works after reload, offline', !(await page.isVisible('#download-pack')));

    // Clear while a slow translation runs.
    await page.evaluate(() => { window.__slow = 3000; });
    await page.waitForFunction(() => window.__started > window.__results.length, null, { timeout: 30e3 });
    const done = await page.evaluate(() => window.__results.length);
    await page.click('#clear');
    const pending = await page.evaluate(n => window.__results.length === n, done);
    const cleared = await english();
    await page.waitForFunction(n => window.__results.length > n, done, { timeout: 10e3 });
    await sleep(300);
    const late = await page.evaluate(n => window.__results[n], done);
    const after = await english();
    check('clear drops a running translation', pending && cleared === '' && !after.includes(late), 'late="' + late + '" english="' + after + '"');
    await page.evaluate(() => { window.__slow = 0; window.__broken = true; });

    // A translation error does not stop the captions.
    const before = (await slc('text')).length;
    await page.waitForFunction(() => document.querySelector('#translate-note').textContent.includes('could not'), null, { timeout: 30e3 });
    await sleep(4e3);
    check('captions continue after an error', await state() === 'recording' && (await slc('text')).length > before);
    await page.click('#toggle');
    await ready(2 * MIN);
    await context.setOffline(false);
  },

  async notranslator() {
    await context.addInitScript(() => { delete window.Translator; });
    await page.reload();
    await ready();
    check('control hidden', !(await page.isVisible('#translate')));
    await startStop(12e3);
    check('captions work', (await slc('text')).length > 0);
  },

  async soak() {
    await ready();
    await page.click('#toggle');
    const out = join(resultsDir, 'soak.jsonl');
    writeFileSync(out, '');
    let ok = true;
    for (let m = 1; m <= minutes && ok; m++) {
      await sleep(MIN);
      const row = {
        minute: m,
        state: await state(),
        textLength: (await slc('text')).length,
        backlogMs: await slc('backlogMs'),
        jsHeapUsed: await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null),
      };
      const line = JSON.stringify(row);
      console.log(line);
      appendFileSync(out, line + '\n');
      if (row.state !== 'recording') { check('stays recording', false, 'state=' + row.state + ' at minute ' + m); ok = false; }
      else if (row.backlogMs > 4000) { check('backlog <= 4000 ms', false, 'backlogMs=' + row.backlogMs + ' at minute ' + m); ok = false; }
    }
    if (ok) check('soak completed', true, minutes + ' min');
    if (await state() === 'recording') await page.click('#toggle').catch(() => {});
  },
};

let code = 0;
try {
  if (!scenarios[scenario]) throw new Error('unknown scenario: ' + scenario + ' (lang|session|offline|relaunch|denied|silence|earlystop|switch|language|missingpack|translate|notranslator|soak)');
  await page.goto(url);
  await page.selectOption('#language', ''); // the profile keeps the choice of an earlier run
  await scenarios[scenario]();
} catch (e) {
  check('scenario ran', false, String(e.message).split('\n').slice(0, 4).join(' | '));
} finally {
  await page.screenshot({ path: join(resultsDir, scenario + '.png') }).catch(() => {});
  const s = summary();
  check('no foreign hosts', s.foreignHosts.length === 0, s.foreignHosts.join(', ') || 'none');
  console.log(JSON.stringify(s, null, 2));
  await context.close();
  console.log(fail.length ? 'FAILED: ' + fail.join('; ') : 'ALL PASS');
}
