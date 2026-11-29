// Makes the README pictures: real screenshots of the extension reading the pretend YouTube
// (with believable talk instead of numbered lines), then the banner and the how-it-works
// graphic from docs/graphics/*.html. Run as root: node test/e2e/docs-shots.js
'use strict';
process.env.SSJ_DOCS = '1';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/opt/npm-tools/node_modules/playwright');
const { start } = require('./mock-youtube');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'extension');
const DOCS = path.join(ROOT, 'docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(200);
  }
  throw new Error('timed out');
}

(async () => {
  const mock = await start(443);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ssj-docs-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: false,
    ignoreHTTPSErrors: true,
    deviceScaleFactor: 2,
    viewport: { width: 1360, height: 900 },
    args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--host-resolver-rules=MAP www.youtube.com 127.0.0.1, MAP i.ytimg.com 127.0.0.1', '--ignore-certificate-errors', '--no-proxy-server', '--no-first-run'],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const base = `chrome-extension://${sw.url().split('/')[2]}`;

  const yt = await ctx.newPage();
  await yt.goto('https://www.youtube.com/watch?v=aaaaaaaaaaa');
  const ytTab = await until(() => sw.evaluate(async () => (await chrome.tabs.query({})).find((x) => (x.url || '').includes('v=aaaaaaaaaaa'))));
  const win = await sw.evaluate(async () => (await chrome.windows.create({ url: 'about:blank', focused: false })).id);
  await sw.evaluate(async ([w, yw]) => chrome.tabs.create({ windowId: w, url: chrome.runtime.getURL(`sidepanel.html?window=${yw}`) }), [win, ytTab.windowId]);
  const panel = await until(async () => ctx.pages().find((p) => p.url().includes('sidepanel.html')));
  await panel.setViewportSize({ width: 400, height: 860 });
  await until(() => panel.$$eval('#tv .para', (x) => x.length > 20));
  await yt.evaluate(() => document.getElementById('movie_player').pauseVideo());

  // This video: a search, the playing paragraph and a selected quote.
  await panel.fill('.tv-search', 'pricing page');
  await sleep(700);
  await panel.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelectorAll('#tv .para')[0].classList.add('now');
  });
  await sleep(400);
  await panel.evaluate(() => {
    const spans = document.querySelectorAll('#tv .para')[0].querySelectorAll('[data-s]');
    const r = document.createRange();
    r.setStart(spans[5].firstChild, 0);
    r.setEnd(spans[7].firstChild, spans[7].firstChild.length - 1);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await sleep(500);
  await panel.screenshot({ path: path.join(DOCS, 'side-panel.png') });

  // Batch: two links and a playlist.
  await panel.evaluate(() => window.getSelection().removeAllRanges());
  await panel.click('[data-view=batch]');
  await panel.fill('#batch-form textarea', 'https://www.youtube.com/watch?v=aaaaaaaaaaa\nhttps://youtu.be/nocaptions1\nhttps://www.youtube.com/playlist?list=PLtest00000000000001');
  await panel.click('#batch-form .btn-block');
  await until(async () => {
    const j = (await sw.evaluate(async () => (await chrome.storage.local.get('ssj_jobs')).ssj_jobs))[0];
    return j && j.status === 'done';
  }, 120000);
  await sleep(2600);
  await panel.evaluate(() => document.querySelector('.sec-title').scrollIntoView());
  await panel.setViewportSize({ width: 400, height: 760 });
  await sleep(300);
  await panel.screenshot({ path: path.join(DOCS, 'batch.png') });

  // The full page reading view.
  const lib = await sw.evaluate(async () => (await chrome.storage.local.get('ssj_library')).ssj_library);
  const app = await ctx.newPage();
  await app.goto(`${base}/app.html#key=${encodeURIComponent(lib.find((e) => e.id === 'aaaaaaaaaaa').key)}`);
  await app.waitForSelector('.doc .para');
  await sleep(500);
  await app.screenshot({ path: path.join(DOCS, 'reader.png') });
  await app.goto(`${base}/app.html`);
  await app.waitForSelector('.recent-row');
  await sleep(400);
  await app.screenshot({ path: path.join(DOCS, 'start.png') });

  // Graphics made from HTML, using the screenshots above.
  for (const [file, out, w, h] of [['banner.html', 'banner.png', 1600, 800], ['how.html', 'how-it-works.png', 1600, 560]]) {
    const g = await ctx.newPage();
    await g.setViewportSize({ width: w, height: h });
    await g.goto(`file://${path.join(DOCS, 'graphics', file)}`);
    await sleep(800);
    await g.screenshot({ path: path.join(DOCS, out) });
    await g.close();
  }
  console.log('docs pictures written');
  await ctx.close();
  mock.close();
  fs.rmSync(profile, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
