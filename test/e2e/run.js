// End-to-end tests: the real extension in a real Chrome, against the pretend YouTube in
// mock-youtube.js, plus the real connector talking to it over the local bridge.
// Needs Playwright and Chrome for Testing. Run as root (the mock listens on port 443):
//   node test/e2e/run.js
// Set SSJ_SERP_EXT to SSJ Serp Checker's extension folder to also test the two together.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { spawn, execSync } = require('child_process');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/opt/npm-tools/node_modules/playwright');

const ROOT = path.join(__dirname, '..', '..');
const EXT = process.env.SSJ_EXT || path.join(ROOT, 'extension');
const SERP_EXT = process.env.SSJ_SERP_EXT || '';
const SHOTS = path.join(__dirname, 'shots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const EXPECTED_ID = 'mlkjhkilfckmgiebhdbjfbocglbnodli';
fs.mkdirSync(SHOTS, { recursive: true });
// A throwaway certificate for the pretend YouTube (test only, never shipped).
if (!fs.existsSync(path.join(__dirname, 'cert.pem'))) {
  execSync('openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 30 -subj "/CN=www.youtube.com" -addext "subjectAltName=DNS:www.youtube.com,DNS:i.ytimg.com,DNS:consent.youtube.com"', { cwd: __dirname, stdio: 'ignore' });
}
const { start } = require('./mock-youtube');
const F = require('../../shared/format');
const { Bridge } = require('../../connector/server/bridge');

let passed = 0;
let failed = 0;
const only = process.env.SSJ_ONLY ? new RegExp(process.env.SSJ_ONLY, 'i') : null;
async function t(name, fn) {
  if (only && !only.test(name)) return;
  const t0 = Date.now();
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (e) {
    failed++;
    console.error(`  FAIL ${name}\n       ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n       ') : e}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, what = 'condition') {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
}

// ---------- A tiny MCP client for the connector ----------
function connector(env) {
  const child = spawn(process.execPath, [path.join(ROOT, 'connector', 'server', 'index.js')], { stdio: ['pipe', 'pipe', 'pipe'], env: Object.assign({}, process.env, env) });
  let buf = '';
  const waiting = new Map();
  let nextId = 1;
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      if (waiting.has(m.id)) {
        waiting.get(m.id)(m);
        waiting.delete(m.id);
      }
    }
  });
  child.stderr.on('data', (d) => process.env.SSJ_DEBUG && process.stderr.write(`[connector] ${d}`));
  const call = (method, params, ms = 120000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`timeout on ${method}`)), ms);
      waiting.set(id, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const tool = async (name, args, ms) => {
    const r = await call('tools/call', { name, arguments: args || {} }, ms);
    if (r.error) throw new Error(r.error.message);
    return { text: r.result.content[0].text, isError: r.result.isError };
  };
  return { child, call, tool, close: () => child.kill() };
}

(async () => {
  const mock = await start(443);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ssj-yt-e2e-'));
  const downloads = path.join(profile, 'Downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const exts = [EXT, SERP_EXT].filter(Boolean).join(',');
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME,
    headless: false,
    ignoreHTTPSErrors: true,
    acceptDownloads: true,
    downloadsPath: downloads,
    viewport: { width: 1360, height: 900 },
    args: [
      '--headless=new',
      `--disable-extensions-except=${exts}`,
      `--load-extension=${exts}`,
      '--host-resolver-rules=MAP www.youtube.com 127.0.0.1, MAP i.ytimg.com 127.0.0.1, MAP consent.youtube.com 127.0.0.1, MAP www.google.com 127.0.0.1',
      '--ignore-certificate-errors',
      '--no-proxy-server',
      '--no-first-run',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const workers = async () => {
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      const sws = ctx.serviceWorkers();
      const mine = sws.find((w) => w.url().includes(EXPECTED_ID));
      if (mine && (!SERP_EXT || sws.length >= 2)) return sws;
      await sleep(200);
    }
    return ctx.serviceWorkers();
  };
  const sws = await workers();
  const sw = sws.find((w) => w.url().includes(EXPECTED_ID));
  const serpSw = sws.find((w) => !w.url().includes(EXPECTED_ID));
  const extId = sw ? sw.url().split('/')[2] : null;
  const base = `chrome-extension://${extId}`;
  console.log(`extension loaded: ${extId}${serpSw ? ` (+ Serp Checker ${serpSw.url().split('/')[2]})` : ''}`);
  const evalSw = (fn, arg) => sw.evaluate(fn, arg);
  const tabOf = async (urlPart) => evalSw(async (u) => (await chrome.tabs.query({})).find((x) => (x.url || '').includes(u)), urlPart);

  await t('the extension keeps its fixed ID (so SSJ Serp Checker can reach it)', async () => {
    assert.strictEqual(extId, EXPECTED_ID);
  });

  // ---------- This video, in the side panel ----------
  const yt = await ctx.newPage();
  await yt.goto('https://www.youtube.com/watch?v=aaaaaaaaaaa');
  const ytTab = await until(() => tabOf('v=aaaaaaaaaaa'), 10000, 'the YouTube tab');
  // The panel stands beside the YouTube window; Playwright opens it in its own window.
  const panelWin = await evalSw(async () => (await chrome.windows.create({ url: 'about:blank', focused: false, width: 420, height: 900 })).id);
  await evalSw(async ([w, yw]) => chrome.tabs.create({ windowId: w, url: chrome.runtime.getURL(`sidepanel.html?window=${yw}`) }), [panelWin, ytTab.windowId]);
  const panel = await until(() => ctx.pages().find((p) => p.url().includes('sidepanel.html')), 10000, 'the panel page');
  await panel.setViewportSize({ width: 400, height: 900 });
  // The test records what the extension copies (a test browser has no clipboard to read back).
  const hookClipboard = (pg) => pg.evaluate(() => {
    window.__copied = { plain: '', html: '' };
    let cb = navigator.clipboard;
    if (!cb) {
      cb = {};
      Object.defineProperty(navigator, 'clipboard', { value: cb, configurable: true });
    }
    cb.writeText = async (x) => (window.__copied = { plain: x, html: '' });
    cb.write = async (items) => {
      const it = items[0];
      window.__copied = { plain: await (await it.getType('text/plain')).text(), html: it.types.includes('text/html') ? await (await it.getType('text/html')).text() : '' };
    };
  });
  const copied = (pg) => pg.evaluate(() => window.__copied);
  await panel.waitForLoadState('domcontentloaded');
  await hookClipboard(panel);

  await t('the in-page Transcript button sits next to the video title row', async () => {
    const where = await until(() => yt.evaluate(() => {
      const b = document.getElementById('ssj-transcript-btn');
      return b && b.parentElement.id === 'top-row' && b.nextElementSibling.id === 'actions' ? b.innerText.trim() : null;
    }), 8000, 'the button');
    assert.strictEqual(where, 'Transcript');
  });

  await t('a 90-minute webinar is read end to end in the side panel', async () => {
    await until(() => panel.$$eval('#tv .para', (x) => x.length > 50), 30000, 'paragraphs');
    const info = await panel.evaluate(() => ({
      title: document.querySelector('.tv-title').textContent,
      paras: document.querySelectorAll('#tv .para').length,
      spans: document.querySelectorAll('#tv .p-text [data-s]').length,
      chapters: [...document.querySelectorAll('.chap span')].map((x) => x.textContent),
      lastTime: [...document.querySelectorAll('#tv .p-time')].pop().textContent,
      heads: [...document.querySelectorAll('.tv-chap')].map((x) => x.textContent),
    }));
    assert.strictEqual(info.title, 'Pricing Webinar: How We Doubled Revenue');
    assert.strictEqual(info.spans, 1800, 'every caption line (90 min, one every 3 s)');
    assert.deepStrictEqual(info.chapters, ['Welcome', 'Pricing pages', 'Questions']);
    assert.deepStrictEqual(info.heads, ['Welcome', 'Pricing pages', 'Questions']);
    assert.ok(/^1:29:/.test(info.lastTime), info.lastTime);
    await panel.screenshot({ path: path.join(SHOTS, 'panel-video.png') });
  });

  await t('the player is left the way it was (captions off again)', async () => {
    const tr = await yt.evaluate(() => document.getElementById('movie_player').getOption('captions', 'track'));
    assert.ok(!tr || !tr.languageCode, JSON.stringify(tr));
  });

  await t('Copy puts the whole transcript on the clipboard, with links for documents', async () => {
    await panel.evaluate(() => (window.__copied = { plain: '', html: '' }));
    await panel.click('.tv-tools .btn-primary');
    const text = await until(async () => (await copied(panel)).plain, 5000, 'clipboard');
    assert.ok(text.startsWith('Pricing Webinar: How We Doubled Revenue'));
    assert.ok(text.includes('[1:29:'), 'reaches the end');
    assert.strictEqual(F.words(text.split('--- Transcript ---')[1].replace(/\[\d+(:\d{2})+\]|== [^=]+ ==/g, '')), mock.segmentsOf('aaaaaaaaaaa').reduce((n, s) => n + F.words(s.text), 0));
    const html = (await copied(panel)).html;
    assert.ok(html.includes('<a href="https://youtu.be/aaaaaaaaaaa?t=1200">20:00</a>') || html.includes('?t=1200'), 'timestamp links in the rich copy');
  });

  await t('search finds every match and steps through them', async () => {
    await panel.fill('.tv-search', 'line 1000 at');
    await until(() => panel.$eval('.tv-count', (x) => x.textContent === '1 of 1'), 5000, 'one match');
    await panel.fill('.tv-search', '');
    await until(() => panel.$eval('.tv-count', (x) => x.textContent === ''), 3000, 'search cleared');
    await panel.fill('.tv-search', 'seconds.');
    const c = await until(() => panel.$eval('.tv-count', (x) => (/of (\d+)/.exec(x.textContent) || [])[1]), 5000, 'matches');
    assert.strictEqual(Number(c), 225);
    await panel.press('.tv-search', 'Enter');
    assert.strictEqual(await panel.$eval('.tv-count', (x) => x.textContent), '2 of 225');
    await panel.fill('.tv-search', '');
  });

  await t('clicking a time plays the video from there, and the panel follows along', async () => {
    const btn = await panel.$$('#tv .p-time');
    await btn[40].click();
    const sec = await panel.$$eval('#tv .para', (x) => Number(x[40].dataset.start));
    const at = await until(() => yt.evaluate(() => document.getElementById('movie_player').getCurrentTime()), 5000, 'seek');
    assert.ok(at >= sec && at < sec + 5, `${at} vs ${sec}`);
    await until(() => panel.$$eval('#tv .para', (x) => x[40].classList.contains('now')), 6000, 'the playing paragraph is marked');
  });

  await t('selecting words copies a quote with its exact second and link', async () => {
    await yt.evaluate(() => document.getElementById('movie_player').pauseVideo());
    await panel.evaluate(() => document.querySelectorAll('#tv .p-text [data-s]')[500].scrollIntoView({ block: 'center' }));
    await sleep(1200);
    const r = await panel.evaluate(() => {
      const span = document.querySelectorAll('#tv .p-text [data-s]')[500];
      const range = document.createRange();
      range.setStart(span.firstChild, 0);
      range.setEnd(span.firstChild, span.firstChild.length - 1);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return { s: Number(span.dataset.s), text: span.textContent.trim() };
    });
    await until(() => panel.$eval('.sel-quote', (b) => !b.hidden), 3000, 'the Copy quote button');
    await panel.click('.sel-quote');
    const q = await until(async () => {
      const x = (await copied(panel)).plain;
      return x.startsWith('"pricing line 500') ? x : null;
    }, 4000, 'quote on the clipboard');
    assert.strictEqual(q, `"${r.text.replace(/\.$/, '')}" (Growth Lab, "Pricing Webinar: How We Doubled Revenue", ${F.clock(r.s)}) https://youtu.be/aaaaaaaaaaa?t=${r.s}`.replace('..', '.'));
  });

  await t('Download saves Markdown, text and SRT files in their own folder', async () => {
    await panel.evaluate(() => {
      window.__dl = [];
      const orig = chrome.downloads.download.bind(chrome.downloads);
      chrome.downloads.download = (o) => {
        window.__dl.push(o.filename);
        return orig(o);
      };
    });
    for (const fmt of ['md', 'txt', 'srt']) {
      await panel.click('.menu-wrap .btn');
      const [dl] = await Promise.all([ctx.waitForEvent('download', { timeout: 10000 }), panel.click(`.menu button:nth-child(${['md', 'txt', 'srt'].indexOf(fmt) + 1})`)]);
      const asked = (await panel.evaluate(() => window.__dl)).pop();
      assert.strictEqual(asked, `SSJ YouTube Transcripts/Pricing Webinar How We Doubled Revenue [aaaaaaaaaaa].${fmt}`);
      const body = fs.readFileSync(await dl.path(), 'utf8');
      if (fmt === 'md') assert.ok(body.startsWith('# Pricing Webinar') && body.includes('### Pricing pages') && body.includes('**[20:00](https://youtu.be/aaaaaaaaaaa?t=1200)**'));
      if (fmt === 'srt') assert.strictEqual(body.trim().split('\n\n').length, 1800);
    }
  });

  await t('a YouTube translation (Hindi) comes from the language menu', async () => {
    await panel.selectOption('.tv-lang', 'tr:hi');
    await until(() => panel.$$eval('#tv .p-text', (x) => x.length && x[0].textContent.startsWith('[hi]')), 30000, 'Hindi text');
    const meta = await panel.$eval('.tv-meta', (x) => x.textContent);
    assert.ok(meta.includes('machine-translated'), meta);
    await panel.selectOption('.tv-lang', 'lang:en');
    await until(() => panel.$$eval('#tv .p-text', (x) => x.length && !x[0].textContent.startsWith('[hi]')), 15000, 'English again');
  });

  await t('the panel follows the tab: a new video, then a page that is not a video', async () => {
    await yt.goto('https://www.youtube.com/watch?v=bbbbbbbbbbb');
    await until(() => panel.$eval('.tv-title', (x) => x.textContent === 'Rank Tracking in 12 Minutes').catch(() => false), 20000, 'second video');
    const chaps = await panel.$$eval('.chap span', (x) => x.map((y) => y.textContent));
    assert.deepStrictEqual(chaps, ['Intro', 'Picking keywords', 'Reading the report'], 'chapters from the description');
    await yt.goto('https://www.youtube.com/');
    await until(() => panel.$eval('#video-empty', (x) => !x.hidden), 8000, 'the empty state');
  });

  await t('a video whose player never starts is read from YouTube\'s transcript panel', async () => {
    await yt.goto('https://www.youtube.com/watch?v=panelonly01');
    await until(() => panel.$$eval('#tv .para', (x) => x.length > 2).catch(() => false), 30000, 'panel transcript');
    const n = await panel.$$eval('#tv .p-text [data-s]', (x) => x.length);
    assert.strictEqual(n, 96);
    const open = await yt.evaluate(() => document.getElementById('tpanel').getAttribute('visibility'));
    assert.strictEqual(open, 'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN', 'the transcript panel is closed again');
  });

  await t('clear messages for no captions, a bot check and a private video', async () => {
    for (const [id, title] of [['nocaptions1', 'No captions on this video'], ['botcheck001', 'YouTube wants a quick check'], ['private0001', 'This video is not available']]) {
      await yt.goto(`https://www.youtube.com/watch?v=${id}`);
      try {
        await until(() => panel.$eval('.err-box b', (x, want) => x.textContent === want, title).catch(() => false), 30000, `${id}: "${title}"`);
      } catch (e) {
        throw new Error(`${e.message}; the panel shows: ${JSON.stringify(await panel.$$eval('.err-box b', (x) => x.map((y) => [y.textContent, y.closest('[hidden]') ? 'hidden' : 'shown'])))}`);
      }
    }
    await panel.screenshot({ path: path.join(SHOTS, 'panel-error.png') });
  });

  await t('a pasted link is read in a muted background tab that closes afterwards', async () => {
    await yt.goto('https://www.youtube.com/');
    await until(() => panel.$eval('#video-empty', (x) => !x.hidden), 8000, 'empty state');
    const before = (await evalSw(() => chrome.tabs.query({}))).length;
    await panel.fill('#paste-link', 'https://youtu.be/ccccccccccc?si=share');
    await panel.click('#paste-go');
    await until(() => panel.$eval('.tv-title', (x) => x.textContent === 'Short Tip About Keywords').catch(() => false), 30000, 'pasted video');
    await until(async () => (await evalSw(() => chrome.tabs.query({}))).length === before, 5000, 'the reading tab to close');
    assert.ok(!(await panel.$eval('#pasted-bar', (x) => x.hidden)));
  });

  // ---------- Batches ----------
  await t('a batch of links and a playlist: every video read, clear notes for the rest', async () => {
    await panel.click('[data-view=batch]');
    await panel.fill('#batch-form textarea', [
      'https://www.youtube.com/watch?v=aaaaaaaaaaa',
      'https://youtu.be/nocaptions1',
      'https://www.youtube.com/watch?v=botcheck001',
      'https://www.youtube.com/playlist?list=PLtest00000000000001',
      'https://example.com/not-youtube',
    ].join('\n'));
    assert.ok((await panel.textContent('#batch-form .hint-row')).includes('3 video(s), 1 playlist(s)'));
    await panel.click('#batch-form .btn-block');
    // Reading tabs are tucked into a collapsed group.
    const group = await until(() => evalSw(async () => (await chrome.tabGroups.query({ title: 'SSJ Transcript' }))[0]), 15000, 'the tab group');
    assert.strictEqual(group.collapsed, true);
    const job = await until(async () => {
      const j = (await evalSw(async () => (await chrome.storage.local.get('ssj_jobs')).ssj_jobs))[0];
      return j && j.status === 'done' ? j : null;
    }, 120000, 'the batch to finish');
    const byId = Object.fromEntries(job.items.map((x) => [x.videoId, x]));
    assert.strictEqual(job.items.length, 6, 'playlist expanded, duplicates removed');
    for (const id of ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'panelonly01']) assert.strictEqual(byId[id].status, 'done', `${id}: ${byId[id].message}`);
    assert.strictEqual(byId.nocaptions1.code, 'NO_CAPTIONS');
    assert.strictEqual(byId.botcheck001.code, 'BOT_CHECK');
    assert.ok(job.notes.some((n) => n.includes('Test Playlist of Webinars')));
    assert.ok(job.notes.some((n) => n.includes('not YouTube')));
    await until(async () => !(await evalSw(async () => (await chrome.tabGroups.query({ title: 'SSJ Transcript' })).length)), 8000, 'reading tabs closed');
    await panel.waitForSelector('.job.open .it.done');
    await panel.screenshot({ path: path.join(SHOTS, 'panel-batch.png'), fullPage: true });
  });

  await t('a batch downloads as a .zip and as one Markdown file, and copies in one click', async () => {
    const zip = await Promise.all([ctx.waitForEvent('download', { timeout: 15000 }), panel.click('.job.open .job-acts button:nth-child(2)')]).then(([d]) => d);
    const zpath = await zip.path();
    const names = execSync(`python3 -c "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print('|'.join(z.namelist()))" ${zpath}`).toString().trim().split('|');
    assert.strictEqual(names.length, 4, names.join(', '));
    assert.ok(names.every((n) => n.endsWith('.md')));
    const one = await Promise.all([ctx.waitForEvent('download', { timeout: 15000 }), panel.click('.job.open .job-acts button:nth-child(3)')]).then(([d]) => d);
    const md = fs.readFileSync(await one.path(), 'utf8');
    assert.strictEqual((md.match(/^# /gm) || []).length, 5, 'an index plus four transcripts');
    await panel.evaluate(() => (window.__copied = { plain: '', html: '' }));
    await panel.click('.job.open .job-acts .btn-primary');
    const all = await until(async () => (await copied(panel)).plain, 4000, 'clipboard');
    assert.strictEqual((all.match(/==========/g) || []).length, 3);
  });

  await t('Retry failed reads only the failed videos again', async () => {
    await panel.click('.job.open .job-acts button:has-text("Retry failed")');
    const job = await until(async () => {
      const j = (await evalSw(async () => (await chrome.storage.local.get('ssj_jobs')).ssj_jobs))[0];
      return j && j.status === 'done' && j.finished ? j : null;
    }, 90000, 'the retry');
    assert.strictEqual(job.items.filter((x) => x.status === 'done').length, 4);
  });

  await t('the library keeps every transcript; open, search and delete work', async () => {
    await panel.click('[data-view=library]');
    await panel.waitForSelector('.lib-row');
    const lib = await evalSw(async () => (await chrome.storage.local.get('ssj_library')).ssj_library);
    const kinds = lib.map((e) => `${e.id}|${e.lang}|${e.translatedTo || ''}`);
    assert.strictEqual(new Set(kinds).size, kinds.length, `the same captions are listed once: ${kinds.join(', ')}`);
    assert.strictEqual(lib.length, 5, kinds.join(', '));
    assert.strictEqual(await panel.$$eval('.lib-row', (x) => x.length), 5);
    await panel.fill('.lib-search input', 'rank tracking');
    await until(() => panel.$$eval('.lib-row', (x) => x.length === 1), 3000, 'filtered');
    await panel.click('.lib-row .lib-title');
    await until(() => panel.$eval('.tv-title', (x) => x.textContent === 'Rank Tracking in 12 Minutes'), 5000, 'opened from the library');
    await panel.click('[data-view=library]');
    await panel.fill('.lib-search input', 'short tip');
    await until(() => panel.$$eval('.lib-row', (x) => x.length === 1 && x[0].textContent.includes('Short Tip')), 3000, 'filtered');
    await panel.click('.lib-row .lib-acts button:last-child');
    await until(async () => (await evalSw(async () => (await chrome.storage.local.get('ssj_library')).ssj_library)).length === 4, 3000, 'deleted');
    const left = await evalSw(async () => Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('tx:ccccccccccc')));
    assert.deepStrictEqual(left, [], `the transcript itself is gone too (left: ${left.join(', ')}; library: ${JSON.stringify(await evalSw(async () => (await chrome.storage.local.get('ssj_library')).ssj_library.map((e) => [e.key, e.aliases])))})`);
    await panel.fill('.lib-search input', '');
    await panel.screenshot({ path: path.join(SHOTS, 'panel-library.png') });
  });

  // ---------- The full page ----------
  await t('the full page reads a transcript with chapters beside it', async () => {
    const lib = await evalSw(async () => (await chrome.storage.local.get('ssj_library')).ssj_library);
    const key = lib.find((e) => e.id === 'aaaaaaaaaaa' && !e.translatedTo).key;
    const app = await ctx.newPage();
    await app.goto(`${base}/app.html#key=${encodeURIComponent(key)}`);
    await app.waitForSelector('.doc .para');
    assert.strictEqual(await app.$$eval('.side-chapters li', (x) => x.length), 3);
    assert.strictEqual(await app.$$eval('.doc .p-text [data-s]', (x) => x.length), 1800);
    await app.screenshot({ path: path.join(SHOTS, 'app-reader.png') });
    await app.goto(`${base}/app.html#batch`);
    await app.waitForSelector('.job');
    await app.screenshot({ path: path.join(SHOTS, 'app-batch.png') });
    await app.goto(`${base}/app.html#settings`);
    await app.waitForSelector('#settings-form');
    await app.click('#s-concurrency label:nth-child(2) span');
    await until(async () => (await evalSw(async () => (await chrome.storage.local.get('ssj_settings')).ssj_settings)).concurrency === 2, 3000, 'saved setting');
    await app.screenshot({ path: path.join(SHOTS, 'app-settings.png') });
    await app.goto(`${base}/app.html`);
    await app.waitForSelector('.recent-row');
    await app.screenshot({ path: path.join(SHOTS, 'app-start.png') });
    await app.close();
  });

  // ---------- Claude, through the connector ----------
  const port = 47625;
  const c = connector({ SSJ_NO_DIRECT: '1', SSJ_PORTS: String(port), SSJ_WAIT_MS: '90000' });
  await c.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });

  await t('the extension links to the connector by itself', async () => {
    await until(async () => !/not connected/i.test((await c.tool('extension_status')).text), 30000, 'the link');
    const b = await until(() => panel.evaluate(async () => (await chrome.storage.session.get('ssj_bridge')).ssj_bridge), 5000, 'status');
    assert.strictEqual(b.connected, true);
    assert.ok(await panel.$eval('#status', (x) => x.classList.contains('on')));
  });

  await t('Claude gets a batch of full transcripts read by the extension', async () => {
    const r = await c.tool('get_transcripts', { urls: ['https://youtu.be/bbbbbbbbbbb', 'https://youtu.be/ccccccccccc', 'nocaptions1'] }, 150000);
    assert.ok(r.text.startsWith('Transcripts: 2 of 3 read.'), r.text.slice(0, 300));
    assert.ok(r.text.includes('=== 1. Rank Tracking in 12 Minutes'));
    assert.ok(r.text.includes('ranking line 179'), 'the last line of the 12-minute video');
  });

  await t('Claude finds quotes with timestamp links', async () => {
    const r = await c.tool('find_in_transcripts', { urls: 'https://youtu.be/bbbbbbbbbbb', query: 'line 100 at' });
    assert.ok(r.text.includes('https://youtu.be/bbbbbbbbbbb?t=400'), r.text);
  });

  await t('Claude searches YouTube, lists a playlist and reads comments through the extension', async () => {
    const s = await c.tool('search_youtube', { query: 'rank tracker', max: 10 }, 60000);
    assert.ok(s.text.includes('1. Rank Tracking in 12 Minutes'), s.text);
    assert.ok(s.text.includes('emptycaps01'), 'second page of results');
    assert.ok(!s.text.includes('adadadadada'), 'no ads');
    const p = await c.tool('get_playlist_videos', { url: 'https://www.youtube.com/playlist?list=PLtest00000000000001' }, 60000);
    assert.ok(p.text.includes('(5 videos)'), p.text);
    const cm = await c.tool('get_comments', { url: 'https://youtu.be/aaaaaaaaaaa', max: 10 }, 60000);
    assert.ok(cm.text.includes('@TopTara') && cm.text.includes('@FifthFinn'), cm.text);
    const nw = await c.tool('get_comments', { url: 'https://youtu.be/aaaaaaaaaaa', sort: 'newest' }, 60000);
    assert.ok(nw.text.includes('@NewestNia') && !nw.text.includes('@TopTara'), nw.text);
    const info = await c.tool('get_video_info', { url: 'https://youtu.be/aaaaaaaaaaa' }, 60000);
    assert.ok(info.text.includes('Pricing pages') && info.text.includes('Growth Lab'), info.text);
  });
  c.close();
  await sleep(500);

  await t('when a video will not read in the browser, the extension asks the connector', async () => {
    const helper = new Bridge({
      version: '1.0.0',
      onDirect: async (body) => Object.assign(JSON.parse(JSON.stringify(require('../../connector/test/fixture-transcript.json'))), { video: { id: body.videoId, title: 'Read by the connector', channel: 'Direct', lengthSeconds: 60 } }),
    });
    await helper.start([port]);
    try {
      await until(() => panel.evaluate(async () => ((await chrome.storage.session.get('ssj_bridge')).ssj_bridge || {}).connected), 30000, 'link to the helper');
      const before = (await evalSw(async () => (await chrome.storage.local.get('ssj_jobs')).ssj_jobs))[0].id;
      await panel.click('[data-view=batch]');
      await panel.fill('#batch-form textarea', 'https://youtu.be/emptycaps01');
      await panel.click('#batch-form .btn-block');
      const job = await until(async () => {
        const j = (await evalSw(async () => (await chrome.storage.local.get('ssj_jobs')).ssj_jobs))[0];
        return j && j.id !== before && j.status === 'done' ? j : null;
      }, 90000, 'the batch');
      assert.strictEqual(job.items[0].status, 'done', job.items[0].message);
      assert.strictEqual(job.items[0].title, 'Read by the connector');
    } finally {
      helper.stop();
    }
  });

  // ---------- SSJ Serp Checker ----------
  if (serpSw) {
    await t('SSJ Serp Checker sends ranking videos here in one click', async () => {
      const serpId = serpSw.url().split('/')[2];
      const sp = await ctx.newPage();
      await sp.goto(`chrome-extension://${serpId}/app.html`);
      const r = await sp.evaluate(async (id) => chrome.runtime.sendMessage(id, { type: 'ssj-transcripts', title: 'Videos for "rank tracker"', links: ['https://www.youtube.com/watch?v=bbbbbbbbbbb', 'https://www.youtube.com/watch?v=ccccccccccc'] }), EXPECTED_ID);
      assert.ok(r && r.id, JSON.stringify(r));
      const app = await until(() => ctx.pages().find((p) => p.url().includes(`app.html#job=${r.id}`)), 8000, 'the batch page');
      await app.waitForSelector(`.job.open[data-job="${r.id}"]`);
      const job = await until(async () => {
        const j = (await evalSw(async () => (await chrome.storage.local.get('ssj_jobs')).ssj_jobs)).find((x) => x.id === r.id);
        return j && j.status === 'done' ? j : null;
      }, 60000, 'the Serp batch');
      assert.strictEqual(job.source, 'serp');
      assert.strictEqual(job.items.filter((x) => x.status === 'done').length, 2);
      await sp.close();
      await app.close();
    });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  await ctx.close();
  mock.close();
  fs.rmSync(profile, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
