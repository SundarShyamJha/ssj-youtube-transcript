// SSJ YouTube Transcript extension: background worker.
//
// Reads YouTube inside the user's own Chrome:
//   - the video in the tab you are on (from the side panel),
//   - batches of links and playlists, in a few muted background tabs that close when done,
//   - jobs sent by the SSJ YouTube Transcript connector for Claude (over a local link),
//   - video links sent by SSJ Serp Checker's "Transcripts" button.
// Every transcript is kept in a local library (this computer only) so it can be copied,
// downloaded or opened again without reading it twice.
//
// It never signs in, solves or gets around YouTube's checks: if YouTube asks "confirm you're
// not a bot", the item stops with a note and the user can retry after answering it.

/* global SSJLinks, SSJFormat */
importScripts('shared/links.js', 'shared/format.js');

const VERSION = chrome.runtime.getManifest().version;
const LIB_KEY = 'ssj_library';
const JOBS_KEY = 'ssj_jobs';
const SETTINGS_KEY = 'ssj_settings';
const MAX_LIBRARY = 400;
const MAX_JOBS = 25;
const MAX_BATCH = 200;
const READER_FILES = ['shared/captions.js', 'shared/yt-reader.js'];
const DEFAULT_SETTINGS = { concurrency: 3, format: 'md', timestamps: true, language: 'auto', translateTo: '', autoRead: true, showTabs: false };
const FINAL = ['NO_CAPTIONS', 'UNAVAILABLE', 'NOT_STARTED', 'NO_MANUAL', 'NO_TRANSLATION', 'BAD_INPUT', 'LOGIN_REQUIRED'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[SSJ]', ...a);
const newId = () => Math.random().toString(36).slice(2, 10);

// ---------- Storage (writes queued so two updates never overwrite each other) ----------

let chain = Promise.resolve();
const queued = (fn) => (chain = chain.then(fn, fn));

async function getSettings() {
  const got = await chrome.storage.local.get(SETTINGS_KEY);
  const s = Object.assign({}, DEFAULT_SETTINGS, got[SETTINGS_KEY] || {});
  s.concurrency = Math.max(1, Math.min(4, Number(s.concurrency) || 3));
  return s;
}

const txKey = (id, o) => `tx:${id}|${(o && o.language) || 'auto'}|${(o && o.translateTo) || ''}`;

/** Saves a transcript in the library (newest first) and returns its key. */
function saveTranscript(t, opts) {
  const key = txKey(t.video.id, opts);
  return queued(async () => {
    const got = await chrome.storage.local.get(LIB_KEY);
    let lib = Array.isArray(got[LIB_KEY]) ? got[LIB_KEY] : [];
    // The same captions asked for two ways ("auto" and "en", say) are one library entry.
    const lang = t.track ? t.track.name || t.track.lang : '';
    const translatedTo = t.track ? t.track.translatedTo : null;
    const same = (e) => e.key === key || (e.id === t.video.id && e.lang === lang && (e.translatedTo || null) === (translatedTo || null));
    const aliases = [...new Set(lib.filter(same).flatMap((e) => [e.key, ...(e.aliases || [])]))].filter((k) => k !== key);
    lib = lib.filter((e) => !same(e));
    lib.unshift({
      key,
      aliases,
      id: t.video.id,
      title: t.video.title,
      channel: t.video.channel,
      lengthSeconds: t.video.lengthSeconds,
      words: SSJFormat.wordCount(t),
      lines: t.segments.length,
      lang,
      translatedTo,
      savedAt: Date.now(),
    });
    const drop = lib.slice(MAX_LIBRARY).flatMap((e) => [e.key, ...(e.aliases || [])]);
    lib = lib.slice(0, MAX_LIBRARY);
    await chrome.storage.local.set({ [key]: t, [LIB_KEY]: lib });
    if (drop.length) await chrome.storage.local.remove(drop);
    return key;
  });
}

async function findSaved(id, opts) {
  const key = txKey(id, opts);
  const got = await chrome.storage.local.get(key);
  return got[key] || null;
}

async function readJobs() {
  const got = await chrome.storage.local.get(JOBS_KEY);
  return Array.isArray(got[JOBS_KEY]) ? got[JOBS_KEY] : [];
}

function updateJob(id, change) {
  return queued(async () => {
    const jobs = await readJobs();
    const i = jobs.findIndex((j) => j.id === id);
    if (i < 0) return null;
    const next = typeof change === 'function' ? change(jobs[i]) || jobs[i] : Object.assign(jobs[i], change);
    next.updated = Date.now();
    jobs[i] = next;
    await chrome.storage.local.set({ [JOBS_KEY]: jobs });
    return next;
  });
}

function addJob(job) {
  return queued(async () => {
    const jobs = await readJobs();
    jobs.unshift(job);
    while (jobs.length > MAX_JOBS) {
      const j = jobs.map((x) => ['queued', 'running'].includes(x.status)).lastIndexOf(false);
      if (j < 0) break;
      jobs.splice(j, 1);
    }
    await chrome.storage.local.set({ [JOBS_KEY]: jobs });
    return job;
  });
}

// ---------- Tabs that read YouTube ----------

async function tabAlive(tabId) {
  try {
    return !!(await chrome.tabs.get(tabId));
  } catch (e) {
    return false;
  }
}

async function workWindow() {
  try {
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    if (w && w.id != null) return w.id;
  } catch (e) {
    /* none */
  }
  const all = await chrome.windows.getAll({ windowTypes: ['normal'] });
  if (all.length) return all[0].id;
  return (await chrome.windows.create({ focused: false, type: 'normal' })).id;
}

let groupId = null;
const ownTabs = new Set(); // tabs this worker opened
/** Opens a muted background tab, tucked into a collapsed "SSJ Transcript" tab group. */
async function openWorkerTab(url, settings) {
  const windowId = await workWindow();
  const tab = await chrome.tabs.create({ windowId, url, active: false });
  ownTabs.add(tab.id);
  try {
    await chrome.tabs.update(tab.id, { muted: true, autoDiscardable: false });
  } catch (e) {
    /* older Chrome */
  }
  if (!settings.showTabs) {
    try {
      const existing = groupId !== null ? await chrome.tabGroups.get(groupId).catch(() => null) : null;
      if (existing && existing.windowId === windowId) await chrome.tabs.group({ tabIds: [tab.id], groupId });
      else {
        groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId } });
        await chrome.tabGroups.update(groupId, { title: 'SSJ Transcript', color: 'purple', collapsed: true });
      }
    } catch (e) {
      /* tab groups are a nicety */
    }
  }
  return tab.id;
}

async function closeTab(tabId) {
  try {
    await chrome.tabs.remove(tabId);
  } catch (e) {
    /* gone */
  }
}

/** Waits until the tab has loaded a page whose address contains `want`. */
async function waitLoaded(tabId, want, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    let t;
    try {
      t = await chrome.tabs.get(tabId);
    } catch (e) {
      return 'closed';
    }
    // Only the page itself counts: right after a navigation starts, the old page still says "complete".
    const url = t.url || '';
    if (t.status === 'complete' && !t.pendingUrl && (!want || url.includes(want) || /consent\.youtube\.com/.test(url))) return 'ok';
    await sleep(200);
  }
  return 'timeout';
}

async function inject(tabId, func, args) {
  await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: READER_FILES });
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args: args || [] });
  return r ? r.result : null;
}

async function runReader(tabId, name, opts) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await inject(tabId, (n, o) => window[n](o), [name, opts]);
      if (r) return r;
    } catch (e) {
      log('reader error', e && e.message);
    }
    await sleep(1200);
  }
  return { status: 'error', code: 'NOT_LOADED', message: 'The YouTube page did not answer.' };
}

/** Reads one video in a worker tab (navigating it there first). */
async function readVideoInTab(tabId, videoId, opts, opened) {
  // A tab just opened on this video is already on its way there.
  if (!opened) await chrome.tabs.update(tabId, { url: SSJLinks.watchUrl(videoId) });
  const st = await waitLoaded(tabId, videoId);
  if (st === 'closed') return { status: 'error', code: 'CLOSED', message: 'The reading tab was closed.' };
  return runReader(tabId, 'ssjYtTranscript', { videoId, language: opts.language || 'auto', translateTo: opts.translateTo || null, quiet: true });
}

// ---------- Asking the connector for help ----------

let bridgePorts = [];
chrome.storage.session.get('ssj_bridge').then((g) => {
  if (g.ssj_bridge && Array.isArray(g.ssj_bridge.ports)) bridgePorts = g.ssj_bridge.ports;
}).catch(() => {});
/** When a video won't read in the browser, the connector (if installed) tries it directly. */
async function askConnector(videoId, opts) {
  for (const port of bridgePorts) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/direct`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SSJ': '1' },
        body: JSON.stringify({ videoId, language: opts.language, translateTo: opts.translateTo }),
        signal: AbortSignal.timeout(45000),
      });
      if (!r.ok) continue;
      const t = await r.json();
      if (t && t.status === 'ok' && Array.isArray(t.segments) && t.segments.length) return t;
    } catch (e) {
      /* try the next one */
    }
  }
  return null;
}

// ---------- Reading many videos (one pool for everything) ----------

/**
 * Reads videos with N worker tabs. onItem(index, result) is called for each one.
 * Saved transcripts are reused instantly; failures get one more try through the connector.
 */
async function readMany(videoIds, opts, onItem, shouldStop) {
  const settings = await getSettings();
  const n = Math.max(1, Math.min(settings.concurrency, videoIds.length));
  let next = 0;
  const workers = Array.from({ length: n }, async () => {
    let tabId = null;
    try {
      while (next < videoIds.length) {
        if (shouldStop && (await shouldStop())) break;
        const i = next++;
        const id = videoIds[i];
        let result = await findSaved(id, opts);
        if (!result) {
          let opened = false;
          if (tabId === null || !(await tabAlive(tabId))) {
            // Opened straight on the video (a blank tab first is slower and can stall).
            tabId = await openWorkerTab(SSJLinks.watchUrl(id), settings);
            opened = true;
          }
          await onItem(i, { status: 'running' });
          result = await readVideoInTab(tabId, id, opts, opened);
          if (result && result.status !== 'ok' && !FINAL.includes(result.code)) {
            const helped = await askConnector(id, opts);
            if (helped) result = Object.assign(helped, { source: 'connector' });
          }
          if (result && result.status === 'ok') result.key = await saveTranscript(result, opts);
        } else {
          result = Object.assign({}, result, { key: txKey(id, opts) });
        }
        await onItem(i, result || { status: 'error', code: 'ERROR', message: 'Nothing came back.' });
      }
    } finally {
      if (tabId !== null) await closeTab(tabId);
    }
  });
  await Promise.all(workers);
}

/** Playlists in a batch become their videos. */
async function expandPlaylist(listId, max) {
  const settings = await getSettings();
  const tabId = await openWorkerTab(SSJLinks.playlistUrl(listId), settings);
  try {
    await waitLoaded(tabId, listId);
    return await runReader(tabId, 'ssjYtList', { max });
  } finally {
    await closeTab(tabId);
  }
}

async function readList(url, opts) {
  const settings = await getSettings();
  const tabId = await openWorkerTab(url, settings);
  try {
    await waitLoaded(tabId, '');
    return await runReader(tabId, 'ssjYtList', opts);
  } finally {
    await closeTab(tabId);
  }
}

async function readOnWatchPage(videoId, name, opts) {
  const settings = await getSettings();
  const tabId = await openWorkerTab(SSJLinks.watchUrl(videoId), settings);
  try {
    await waitLoaded(tabId, videoId);
    return await runReader(tabId, name, Object.assign({ videoId }, opts));
  } finally {
    await closeTab(tabId);
  }
}

// ---------- Batch jobs (from the side panel, the full page, Serp Checker or Claude) ----------

const queue = [];
let running = null;

function enqueue(id) {
  if (!queue.includes(id) && running !== id) queue.push(id);
  pump();
}

async function pump() {
  if (running) return;
  const id = queue.shift();
  if (!id) return;
  running = id;
  try {
    await runJob(id);
  } catch (e) {
    log('job failed', e);
    await updateJob(id, { status: 'failed', message: String((e && e.message) || e).slice(0, 200) });
  } finally {
    running = null;
    pump();
  }
}

const itemFrom = (r) =>
  r && r.status === 'ok'
    ? { status: 'done', key: r.key, title: r.video.title, channel: r.video.channel, lengthSeconds: r.video.lengthSeconds, words: SSJFormat.wordCount(r), lang: r.track ? r.track.name : '', note: r.track && r.track.note ? r.track.note : '', message: '' }
    : r && r.status === 'running'
      ? { status: 'running' }
      : { status: 'failed', code: (r && r.code) || 'ERROR', message: (r && r.message) || 'Could not read this video.', title: r && r.video ? r.video.title : undefined, channel: r && r.video ? r.video.channel : undefined };

async function runJob(id) {
  let job = (await readJobs()).find((j) => j.id === id);
  if (!job || !['queued', 'running'].includes(job.status)) return;
  job = await updateJob(id, { status: 'running', message: '' });

  // 1. Playlists become their videos.
  if (job.playlists && job.playlists.length) {
    for (const p of job.playlists) {
      await updateJob(id, { message: `Opening playlist ${p}` });
      const r = await expandPlaylist(p, MAX_BATCH);
      await updateJob(id, (j) => {
        if (r && r.status === 'ok') {
          const have = new Set(j.items.map((x) => x.videoId));
          for (const v of r.videos) if (!have.has(v.id) && j.items.length < MAX_BATCH) j.items.push({ videoId: v.id, status: 'waiting', title: v.title, channel: v.channel });
          j.notes = (j.notes || []).concat(`Playlist "${r.title || p}": ${r.videos.length} video(s).`);
        } else j.notes = (j.notes || []).concat(`Playlist ${p} could not be read: ${(r && r.message) || 'no answer'}`);
        j.playlists = j.playlists.filter((x) => x !== p);
        return j;
      });
    }
    job = (await readJobs()).find((j) => j.id === id);
  }

  // 2. Read every video that is not done yet.
  const todo = job.items.map((it, i) => (it.status === 'done' ? -1 : i)).filter((i) => i >= 0);
  const ids = todo.map((i) => job.items[i].videoId);
  await updateJob(id, { message: '' });
  const opts = job.options || {};
  await readMany(
    ids,
    opts,
    async (k, r) => {
      const slot = todo[k];
      await updateJob(id, (j) => {
        j.items[slot] = Object.assign({ videoId: j.items[slot].videoId }, itemFrom(r));
        return j;
      });
      if (job.bridge && r.status !== 'running') await bridgeEvent(job.bridge, 'result', { index: job.bridge.slots ? job.bridge.slots[slot] : slot, data: slim(r) });
    },
    async () => ((await readJobs()).find((j) => j.id === id) || {}).status === 'cancelled'
  );

  const final = await updateJob(id, (j) => {
    if (j.status === 'cancelled') return j;
    const failed = j.items.filter((x) => x.status === 'failed').length;
    j.status = 'done';
    j.message = failed ? `${failed} could not be read.` : '';
    j.finished = Date.now();
    return j;
  });
  if (job.bridge) await bridgeEvent(job.bridge, 'done', { status: final && final.status === 'cancelled' ? 'stopped' : 'done' });
  else if (final && final.status === 'done' && final.items.length > 1) notifyDone(final);
}

/** A small system notice when a batch you started is finished (click it to open the batch). */
function notifyDone(j) {
  const done = j.items.filter((x) => x.status === 'done').length;
  try {
    chrome.notifications.create(`ssj-job-${j.id}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'Transcripts ready',
      message: `${done} of ${j.items.length} video(s) read${j.title ? `: ${j.title}` : ''}. Click to open.`,
      priority: 0,
    });
  } catch (e) {
    /* notifications are optional */
  }
}

chrome.notifications.onClicked.addListener((nid) => {
  if (!nid.startsWith('ssj-job-')) return;
  chrome.tabs.create({ url: chrome.runtime.getURL(`app.html#job=${nid.slice(8)}`) });
  chrome.notifications.clear(nid);
});

/** What goes back to the connector: the whole transcript, without the library key. */
function slim(r) {
  if (!r || r.status !== 'ok') return r;
  const o = Object.assign({}, r);
  delete o.key;
  return o;
}

async function startBatch(input, source, extra) {
  const { items, ignored } = SSJLinks.splitLinks(input.links || '');
  const videos = items.filter((x) => x.type === 'video').slice(0, MAX_BATCH);
  const playlists = items.filter((x) => x.type === 'playlist').map((x) => x.id);
  if (!videos.length && !playlists.length) return { error: `No YouTube video or playlist links found${ignored.length ? ` (not YouTube: ${ignored.slice(0, 3).join(', ')})` : ''}.` };
  const job = {
    id: newId(),
    created: Date.now(),
    updated: Date.now(),
    source,
    title: (extra && extra.title) || '',
    status: 'queued',
    message: '',
    options: { language: input.language || 'auto', translateTo: input.translateTo || null },
    items: videos.map((v) => ({ videoId: v.id, status: 'waiting' })),
    playlists,
    notes: [
      ...(items.some((x) => x.type === 'channel') ? ['Channel links are skipped here: open the channel and paste the videos you want.'] : []),
      ...(ignored.length ? [`Skipped ${ignored.length} item(s) that are not YouTube links.`] : []),
    ],
  };
  await addJob(job);
  enqueue(job.id);
  return { id: job.id };
}

// ---------- The connector link (kept alive in an offscreen page) ----------

async function bridgeEvent(b, type, extra) {
  if (!b) return;
  try {
    await fetch(`http://127.0.0.1:${b.port}/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SSJ': '1' },
      body: JSON.stringify(Object.assign({ job: b.job, type }, extra || {})),
    });
  } catch (e) {
    log('connector not reachable for', type);
  }
}

/** A job Claude sent through the connector. */
async function startFromBridge(port, job) {
  const b = { port, job: job.id };
  const opts = job.options || {};
  if (job.kind === 'transcripts') {
    const tasks = (job.tasks || []).filter((t) => SSJLinks.ID_RE.test(String(t.videoId || '')));
    const known = (await readJobs()).find((j) => j.bridge && j.bridge.job === job.id);
    if (known) return known.id;
    const local = {
      id: newId(),
      created: Date.now(),
      updated: Date.now(),
      source: 'claude',
      title: 'Asked by Claude',
      status: 'queued',
      message: '',
      options: { language: opts.language || 'auto', translateTo: opts.translateTo || null },
      items: tasks.map((t) => ({ videoId: t.videoId, status: 'waiting' })),
      playlists: [],
      notes: [],
      bridge: Object.assign(b, { slots: tasks.map((t) => t.index) }),
    };
    await addJob(local);
    enqueue(local.id);
    return local.id;
  }
  // Lists, comments and details: one page each, straight away.
  (async () => {
    const task = (job.tasks || [])[0] || {};
    let r;
    try {
      if (job.kind === 'list') {
        if (!/^https:\/\/www\.youtube\.com\//.test(String(task.url || ''))) r = { status: 'error', code: 'BAD_INPUT', message: 'Only YouTube pages can be read.' };
        else r = await readList(task.url, { max: opts.max, sort: opts.sort });
      } else if (job.kind === 'comments') r = await readOnWatchPage(task.videoId, 'ssjYtComments', { max: opts.max, sort: opts.sort });
      else if (job.kind === 'info') r = await readOnWatchPage(task.videoId, 'ssjYtInfo', {});
      else r = { status: 'error', code: 'UNKNOWN', message: `Unknown job kind ${job.kind}` };
    } catch (e) {
      r = { status: 'error', code: 'ERROR', message: String((e && e.message) || e) };
    }
    await bridgeEvent(b, 'result', { index: 0, data: r });
    await bridgeEvent(b, 'done', { status: 'done' });
  })();
  return null;
}

async function ensureOffscreen() {
  try {
    const have = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (have.length) return;
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Keeps the local connection to the SSJ YouTube Transcript connector on this computer, so Claude can ask for transcripts.',
    });
  } catch (e) {
    if (!/single offscreen/i.test(String(e && e.message))) log('offscreen', e && e.message);
  }
}

async function clientId() {
  const got = await chrome.storage.local.get('ssj_client');
  if (got.ssj_client) return got.ssj_client;
  const id = newId() + newId();
  await chrome.storage.local.set({ ssj_client: id });
  return id;
}

// ---------- The video in the tab you're on ----------

async function activeTab(windowId) {
  const [tab] = await chrome.tabs.query(Number.isInteger(windowId) ? { active: true, windowId } : { active: true, lastFocusedWindow: true });
  return tab || null;
}

function videoOfTab(tab) {
  if (!tab || !tab.url) return null;
  try {
    return SSJLinks.videoId(tab.url);
  } catch (e) {
    return null;
  }
}

async function readCurrent(msg) {
  const tab = msg.tabId ? await chrome.tabs.get(msg.tabId).catch(() => null) : await activeTab(msg.windowId);
  const id = videoOfTab(tab);
  if (!id) return { status: 'error', code: 'NOT_VIDEO', message: 'Open a YouTube video in this tab first.' };
  const opts = { language: msg.language || 'auto', translateTo: msg.translateTo || null };
  if (!msg.fresh) {
    const saved = await findSaved(id, opts);
    if (saved) return Object.assign({}, saved, { key: txKey(id, opts), tabId: tab.id, cached: true });
  }
  let r = await runReader(tab.id, 'ssjYtTranscript', { videoId: id, language: opts.language, translateTo: opts.translateTo });
  if (r && r.status !== 'ok' && !FINAL.includes(r.code)) {
    const helped = await askConnector(id, opts);
    if (helped) r = Object.assign(helped, { source: 'connector' });
  }
  if (r && r.status === 'ok') r.key = await saveTranscript(r, opts);
  return Object.assign(r || { status: 'error', code: 'ERROR', message: 'Nothing came back.' }, { tabId: tab.id });
}

async function infoCurrent(msg) {
  const tab = await activeTab(msg.windowId);
  const id = videoOfTab(tab);
  if (!id) return { status: 'none', url: tab ? tab.url : '' };
  const r = await runReader(tab.id, 'ssjYtInfo', { videoId: id, timeoutMs: 8000 });
  return Object.assign(r || {}, { tabId: tab.id, videoId: id });
}

/** Reads a video that is not open anywhere (pasted into the side panel). */
async function readPasted(msg) {
  let id;
  try {
    id = SSJLinks.videoId(msg.link);
  } catch (e) {
    return { status: 'error', code: 'BAD_INPUT', message: e.message };
  }
  const opts = { language: msg.language || 'auto', translateTo: msg.translateTo || null };
  const saved = !msg.fresh && (await findSaved(id, opts));
  if (saved) return Object.assign({}, saved, { key: txKey(id, opts), cached: true });
  let result = null;
  await readMany([id], opts, async (i, r) => {
    if (r.status !== 'running') result = r;
  });
  return result || { status: 'error', code: 'ERROR', message: 'Nothing came back.' };
}

// ---------- Messages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg && msg.type) {
      case 'read-current':
        return readCurrent(msg);
      case 'info-current':
        return infoCurrent(msg);
      case 'read-pasted':
        return readPasted(msg);
      case 'seek': {
        const tabId = msg.tabId || (await activeTab(msg.windowId) || {}).id;
        if (!tabId) return { error: 'No tab.' };
        await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: (sec) => {
            const p = document.getElementById('movie_player');
            if (p && p.seekTo) {
              p.seekTo(sec, true);
              if (p.playVideo) p.playVideo();
              return true;
            }
            return false;
          },
          args: [Math.max(0, Number(msg.seconds) || 0)],
        });
        return { ok: true };
      }
      case 'now': {
        const tabId = msg.tabId;
        if (!tabId) return { t: null };
        try {
          const [r] = await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            func: () => {
              const p = document.getElementById('movie_player');
              const id = p && p.getVideoData ? p.getVideoData().video_id : null;
              return p && p.getCurrentTime ? { t: p.getCurrentTime(), id, playing: p.getPlayerState && p.getPlayerState() === 1 } : { t: null };
            },
          });
          return r ? r.result : { t: null };
        } catch (e) {
          return { t: null };
        }
      }
      case 'start-batch':
        return startBatch(msg.input || {}, msg.source || 'you');
      case 'cancel-job':
        await updateJob(msg.id, (j) => {
          if (['queued', 'running'].includes(j.status)) {
            j.status = 'cancelled';
            j.message = 'Stopped.';
          }
          return j;
        });
        return { ok: true };
      case 'retry-job': {
        const j = await updateJob(msg.id, (x) => {
          x.items = x.items.map((it) => (it.status === 'failed' ? { videoId: it.videoId, status: 'waiting' } : it));
          x.status = 'queued';
          x.message = '';
          return x;
        });
        if (j) enqueue(j.id);
        return { ok: true };
      }
      case 'delete-job':
        await queued(async () => {
          const jobs = (await readJobs()).filter((j) => j.id !== msg.id || ['queued', 'running'].includes(j.status));
          await chrome.storage.local.set({ [JOBS_KEY]: jobs });
        });
        return { ok: true };
      case 'delete-transcript':
        await queued(async () => {
          const got = await chrome.storage.local.get(LIB_KEY);
          const all = got[LIB_KEY] || [];
          const gone = all.filter((e) => e.key === msg.key);
          await chrome.storage.local.set({ [LIB_KEY]: all.filter((e) => e.key !== msg.key) });
          await chrome.storage.local.remove([msg.key, ...gone.flatMap((e) => e.aliases || [])]);
        });
        return { ok: true };
      case 'clear-library':
        await queued(async () => {
          const got = await chrome.storage.local.get(LIB_KEY);
          await chrome.storage.local.remove((got[LIB_KEY] || []).flatMap((e) => [e.key, ...(e.aliases || [])]));
          await chrome.storage.local.set({ [LIB_KEY]: [] });
        });
        return { ok: true };
      case 'open-panel':
        try {
          await chrome.sidePanel.open({ tabId: sender.tab.id });
          return { ok: true };
        } catch (e) {
          return { error: String((e && e.message) || e) };
        }
      case 'bridge-job':
        return { id: await startFromBridge(msg.port, msg.job) };
      case 'bridge-status':
        bridgePorts = msg.ports || [];
        await chrome.storage.session.set({ ssj_bridge: { ports: bridgePorts, connected: bridgePorts.length > 0, at: Date.now() } });
        return { ok: true };
      case 'hello':
        return { version: VERSION, client: await clientId() };
      default:
        return { error: 'unknown message' };
    }
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ status: 'error', error: String((e && e.message) || e), message: String((e && e.message) || e) }));
  return true;
});

// SSJ Serp Checker (another extension) can send its ranking video links here.
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (!msg || msg.type !== 'ssj-transcripts') return { error: 'unknown message' };
    const links = (Array.isArray(msg.links) ? msg.links : []).filter((l) => typeof l === 'string').slice(0, MAX_BATCH);
    const r = await startBatch({ links }, 'serp', { title: String(msg.title || 'From SSJ Serp Checker').slice(0, 120) });
    if (r.id) await chrome.tabs.create({ url: chrome.runtime.getURL(`app.html#job=${r.id}`) });
    return Object.assign({ app: 'ssj-youtube-transcript', version: VERSION }, r);
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ error: String((e && e.message) || e) }));
  return true;
});

// ---------- Start-up ----------

/** Reading tabs left over from before the worker restarted are closed first. */
async function closeLeftoverTabs() {
  try {
    const groups = await chrome.tabGroups.query({ title: 'SSJ Transcript' });
    for (const g of groups) {
      const tabs = await chrome.tabs.query({ groupId: g.id });
      for (const t of tabs) if (!ownTabs.has(t.id)) await closeTab(t.id);
    }
  } catch (e) {
    /* nothing to tidy */
  }
}

async function resumeUnfinished() {
  if (running || queue.length) return;
  await closeLeftoverTabs();
  const jobs = await readJobs();
  for (const j of jobs.slice().reverse()) {
    if (['queued', 'running'].includes(j.status)) {
      if (j.bridge) {
        // Claude's request ended with the old worker; the connector will ask again.
        await updateJob(j.id, { status: 'cancelled', message: 'Interrupted.' });
        continue;
      }
      await updateJob(j.id, (x) => {
        x.status = 'queued';
        x.items = x.items.map((it) => (it.status === 'running' ? { videoId: it.videoId, status: 'waiting' } : it));
        return x;
      });
      enqueue(j.id);
    }
  }
}

function panelOnClick() {
  try {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  } catch (e) {
    /* older Chrome */
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('ssj-keepalive', { periodInMinutes: 1 });
  panelOnClick();
  ensureOffscreen();
});
chrome.runtime.onStartup.addListener(() => {
  panelOnClick();
  ensureOffscreen();
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'ssj-keepalive') ensureOffscreen();
});

panelOnClick();
ensureOffscreen();
resumeUnfinished();
