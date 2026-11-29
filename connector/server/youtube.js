// SSJ YouTube Transcript connector: reading YouTube directly from this computer.
// No third-party libraries. Needs Node.js 18+ (built-in fetch).
//
// This is the connector's own way in, used first because it needs no browser:
//   - transcripts: YouTube's player endpoint (the one its Android and iOS apps use) lists
//     the caption tracks, then the caption file is downloaded and cleaned;
//   - playlists, channels and search: the public YouTube page, then YouTube's "load more".
//
// YouTube sometimes answers this kind of request with "confirm you're not a bot". The
// connector never tries to get around that: it reports it, and the SSJ YouTube Transcript
// extension (which reads YouTube inside the user's own Chrome) takes over.

'use strict';

const C = require('./shared/captions');
const L = require('./shared/links');
const reader = require('./shared/yt-reader');

// The page reader's list parser works on plain data too; it needs the caption helpers.
reader.SSJCaptions = C;
const { harvest, chaptersFromDescription } = reader.__ssjYtTest;

const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
const TIMEOUT_MS = 20000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const WEB_CLIENT = { clientName: 'WEB', clientVersion: '2.20261125.00.00', hl: 'en', gl: 'US' };

// The app identities YouTube's own mobile apps send. Tried in order.
const PLAYER_CLIENTS = [
  {
    label: 'android',
    client: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 30, osName: 'Android', osVersion: '11' },
    userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',
  },
  {
    label: 'ios',
    client: { clientName: 'IOS', clientVersion: '20.10.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82' },
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  },
];

class YtError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'YtError';
    this.code = code || 'ERROR';
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// After YouTube asks this computer for a bot check, that kind of direct reading pauses for a
// while (videos and pages are checked separately: one can be blocked while the other works).
const blockedUntil = { player: 0, pages: 0 };
const BLOCK_PAUSE_MS = 10 * 60 * 1000;
const isPaused = (kind = 'player') => Date.now() < blockedUntil[kind];
function noteBlocked(kind = 'player') {
  blockedUntil[kind] = Date.now() + BLOCK_PAUSE_MS;
}

async function get(url, options = {}, retries = 2) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, Object.assign({}, options, { signal: AbortSignal.timeout(TIMEOUT_MS) }));
      if ((res.status === 429 || res.status >= 500) && i < retries) {
        await sleep(1500 * (i + 1));
        continue;
      }
      return res;
    } catch (e) {
      last = e;
      if (i < retries) await sleep(1000 * (i + 1));
    }
  }
  const why = last && last.name === 'TimeoutError' ? 'YouTube took too long to answer' : `network error (${last && last.message})`;
  throw new YtError(`Could not reach YouTube: ${why}. Check the internet connection and try again.`, 'NETWORK');
}

// ---------- Transcripts ----------

function playabilityError(st) {
  const s = st && st.status;
  const reason = (st && (C.textOf(st.reason) || (st.messages && st.messages[0]))) || '';
  if (s === 'LOGIN_REQUIRED' && /bot/i.test(reason)) {
    noteBlocked();
    return new YtError('YouTube asked this computer to "confirm you are not a bot", so it would not hand over the captions directly.', 'BOT_CHECK');
  }
  if (s === 'LOGIN_REQUIRED') return new YtError(`YouTube needs a signed-in account for this video (often age-restricted or private)${reason ? `: ${reason}` : ''}.`, 'LOGIN_REQUIRED');
  if (s === 'LIVE_STREAM_OFFLINE') return new YtError(`This live stream or premiere has not started yet${reason ? ` (${reason})` : ''}, so it has no captions.`, 'NOT_STARTED');
  return new YtError(`This video can't be played${reason ? `: ${reason}` : ' (removed, private or blocked in this country)'}.`, 'UNAVAILABLE');
}

async function callPlayer(videoId, profile) {
  const res = await get(PLAYER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': profile.userAgent, 'Accept-Language': 'en-US,en;q=0.9' },
    body: JSON.stringify({ context: { client: Object.assign({}, profile.client, { hl: 'en', gl: 'US' }) }, videoId, contentCheckOk: true, racyCheckOk: true }),
  });
  if (!res.ok) throw new YtError(`YouTube answered with HTTP ${res.status}.`, 'HTTP');
  try {
    return await res.json();
  } catch (e) {
    throw new YtError('YouTube sent back something unexpected.', 'PARSE');
  }
}

function details(data) {
  const d = data.videoDetails || {};
  const mf = (data.microformat && data.microformat.playerMicroformatRenderer) || {};
  const num = (x) => (x === undefined || x === null || x === '' ? null : Number(x));
  return {
    id: d.videoId,
    title: d.title || '',
    channel: d.author || '',
    channelId: d.channelId || '',
    channelUrl: mf.ownerProfileUrl || (d.channelId ? `https://www.youtube.com/channel/${d.channelId}` : ''),
    lengthSeconds: num(d.lengthSeconds),
    views: num(d.viewCount),
    published: mf.publishDate || mf.uploadDate || '',
    category: mf.category || '',
    isLive: !!d.isLive,
    wasLive: !!d.isLiveContent,
    keywords: Array.isArray(d.keywords) ? d.keywords.slice(0, 40) : [],
    description: String(d.shortDescription || '').slice(0, 6000),
  };
}

/** Video details and caption tracks, trying each app identity in turn. */
async function videoData(videoId) {
  if (isPaused()) throw new YtError('YouTube asked this computer for a bot check a few minutes ago, so direct reading is paused for now.', 'BOT_CHECK');
  let lastError = null;
  for (let i = 0; i < PLAYER_CLIENTS.length; i++) {
    try {
      const data = await callPlayer(videoId, PLAYER_CLIENTS[i]);
      const st = data.playabilityStatus || {};
      if (st.status !== 'OK') {
        lastError = playabilityError(st);
        if (lastError.code === 'UNAVAILABLE' || lastError.code === 'BOT_CHECK') break;
        if (i < PLAYER_CLIENTS.length - 1) await sleep(500);
        continue;
      }
      const renderer = data.captions && data.captions.playerCaptionsTracklistRenderer;
      const video = details(data);
      return { video, tracks: C.normalizeTracks(renderer), translations: C.normalizeTranslations(renderer), chapters: chaptersFromDescription(video.description) };
    } catch (e) {
      lastError = e instanceof YtError ? e : new YtError(e.message);
    }
  }
  throw lastError || new YtError('Could not load this video from YouTube.');
}

async function download(track, translateTo) {
  const base = track.baseUrl.replace(/&fmt=[^&]*/g, '');
  const tl = translateTo ? `&tlang=${encodeURIComponent(translateTo)}` : '';
  let lastStatus = null;
  for (const a of [
    { url: `${base}&fmt=json3${tl}`, parse: C.parseJson3 },
    { url: `${base}${tl}`, parse: C.parseXml },
  ]) {
    const res = await get(a.url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } });
    lastStatus = res.status;
    if (!res.ok) continue;
    const body = await res.text();
    if (!body.trim()) continue;
    try {
      const segs = a.parse(body);
      if (segs.length) return segs;
    } catch (e) {
      /* next format */
    }
  }
  if (lastStatus === 429) throw new YtError('YouTube is limiting caption downloads from this computer right now (HTTP 429).', 'RATE_LIMITED');
  throw new YtError('YouTube listed captions for this video but sent an empty file to this computer.', 'EMPTY');
}

/** The full transcript object (same shape as the extension's). */
async function getTranscript(videoId, opts = {}) {
  const info = await videoData(videoId);
  const pick = C.chooseTrack(info.tracks, { language: opts.language || 'auto', translateTo: opts.translateTo || null, allowAuto: opts.allowAuto !== false });
  const segments = await download(pick.track, pick.translateTo);
  return {
    status: 'ok',
    video: info.video,
    track: { lang: pick.track.lang, name: pick.track.name, auto: pick.track.auto, translatedTo: pick.translateTo || null, note: pick.note || null },
    tracks: info.tracks.map((t) => ({ lang: t.lang, name: t.name, auto: t.auto, translatable: t.translatable })),
    translations: info.translations,
    chapters: info.chapters,
    segments,
    source: 'direct',
    fetchedAt: Date.now(),
  };
}

async function getInfo(videoId) {
  const info = await videoData(videoId);
  return { status: 'ok', video: info.video, tracks: info.tracks.map((t) => ({ lang: t.lang, name: t.name, auto: t.auto, translatable: t.translatable })), translations: info.translations, chapters: info.chapters, source: 'direct' };
}

// ---------- Lists from public pages ----------

function initialData(html) {
  const marks = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];
  for (const mark of marks) {
    const i = html.indexOf(mark);
    if (i < 0) continue;
    const start = html.indexOf('{', i);
    // Walk to the matching brace (strings can hold braces, so track them).
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = start; j < html.length; j++) {
      const ch = html[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(start, j + 1));
          } catch (e) {
            return null;
          }
        }
      }
    }
  }
  return null;
}

/** The page's own session (client context and cookies), so "load more" asks look like the page's. */
function sessionOf(html, res) {
  let context = null;
  const i = html.indexOf('"INNERTUBE_CONTEXT":');
  if (i >= 0) {
    const start = html.indexOf('{', i);
    let depth = 0;
    for (let j = start; j < html.length && j < start + 20000; j++) {
      if (html[j] === '{') depth++;
      else if (html[j] === '}' && --depth === 0) {
        try {
          context = JSON.parse(html.slice(start, j + 1));
        } catch (e) {
          context = null;
        }
        break;
      }
    }
  }
  const set = res.headers && typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const cookie = ['CONSENT=YES+1', 'SOCS=CAI', ...set.map((c) => c.split(';')[0])].join('; ');
  return { context: context || { client: WEB_CLIENT }, cookie, referer: res.url };
}

async function page(url, withSession) {
  if (isPaused('pages')) throw new YtError('YouTube asked this computer for a bot check a few minutes ago, so direct reading is paused for now.', 'BOT_CHECK');
  const res = await get(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1; SOCS=CAI' } });
  const html = await res.text();
  if (/consent\.youtube\.com/.test(res.url)) throw new YtError('YouTube sent a cookie consent page to this computer.', 'CONSENT');
  if (/confirm (that )?you.?re not a bot/i.test(html.slice(0, 200000)) && !/ytInitialData/.test(html)) {
    noteBlocked('pages');
    throw new YtError('YouTube asked this computer to "confirm you are not a bot".', 'BOT_CHECK');
  }
  const data = initialData(html);
  if (!data) throw new YtError('YouTube sent a page this connector could not read.', 'PARSE');
  return withSession ? { data, session: sessionOf(html, res) } : data;
}

async function moreItems(endpoint, token, session) {
  const s = session || { context: { client: WEB_CLIENT }, cookie: 'CONSENT=YES+1; SOCS=CAI' };
  const headers = { 'Content-Type': 'application/json', 'User-Agent': UA, Cookie: s.cookie, Origin: 'https://www.youtube.com', 'X-Youtube-Client-Name': '1' };
  if (s.context.client && s.context.client.clientVersion) headers['X-Youtube-Client-Version'] = s.context.client.clientVersion;
  if (s.context.client && s.context.client.visitorData) headers['X-Goog-Visitor-Id'] = s.context.client.visitorData;
  if (s.referer) headers.Referer = s.referer;
  const res = await get(`https://www.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ context: s.context, continuation: token }),
  });
  if (!res.ok) return null;
  return res.json();
}

async function collect(url, endpoint, max, sortChip) {
  const { data, session } = await page(url, true);
  let videos = [];
  let seen = new Set();
  let token = harvest(data.contents || data, videos, seen);
  if (sortChip) {
    let chip = null;
    const find = (x) => {
      if (!x || typeof x !== 'object' || chip) return;
      const c = x.chipViewModel || x.chipCloudChipRenderer;
      if (c && new RegExp(sortChip, 'i').test(C.textOf(c.text) || c.text || '')) {
        const m = JSON.stringify(c).match(/"token":"([^"]+)"/);
        if (m) chip = m[1];
        return;
      }
      for (const k in x) find(x[k]);
    };
    find(data);
    if (chip) {
      const j = await moreItems('browse', chip, session);
      if (j) {
        videos = [];
        seen = new Set();
        token = harvest(j.onResponseReceivedActions || j.onResponseReceivedCommands || j, videos, seen);
      }
    }
  }
  let rounds = 0;
  let stuck = false;
  while (token && videos.length < max && rounds < 60) {
    rounds++;
    const j = await moreItems(endpoint, token, session).catch(() => null);
    if (!j) break;
    const before = videos.length;
    const next = harvest(j.onResponseReceivedCommands || j.onResponseReceivedActions || j.onResponseReceivedEndpoints || j, videos, seen);
    if (videos.length === before) {
      // YouTube would not hand this computer the next batch: keep what came on the page.
      stuck = true;
      break;
    }
    token = next;
  }
  const md = data.metadata || {};
  const title =
    (md.playlistMetadataRenderer && md.playlistMetadataRenderer.title) ||
    (md.channelMetadataRenderer && md.channelMetadataRenderer.title) ||
    (data.header && data.header.pageHeaderRenderer && data.header.pageHeaderRenderer.pageTitle) ||
    '';
  const out = { status: 'ok', title, videos: videos.slice(0, max).map((v, i) => Object.assign({ position: i + 1 }, v)), more: !!token || videos.length > max, source: 'direct' };
  if (stuck && videos.length < max) out.note = `YouTube only gave this computer the first ${videos.length}. The SSJ YouTube Transcript extension reads the full list.`;
  return out;
}

const listPlaylist = (listId, max) => collect(L.playlistUrl(listId), 'browse', max);
const listChannel = (path, { tab = 'videos', sort = 'latest', max = 30 } = {}) => collect(L.channelUrl(path, tab), 'browse', max, sort === 'popular' || sort === 'oldest' ? sort : null);
const search = (query, { sort, country, language, max = 20 } = {}) => collect(L.searchUrl(query, { sort, country, language }), 'search', max);

module.exports = { YtError, getTranscript, getInfo, listPlaylist, listChannel, search, initialData, isPaused, noteBlocked, _resetPause: () => { blockedUntil.player = 0; blockedUntil.pages = 0; } };
