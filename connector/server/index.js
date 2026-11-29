#!/usr/bin/env node
// SSJ YouTube Transcript connector: MCP server.
//
// Gives Claude YouTube transcripts (one video or a batch, any length), quotes with timestamp
// links, video details and chapters, playlists, channel videos, YouTube search and comments.
//
// Two ways in, and they back each other up:
//   1. Direct: this computer asks YouTube itself. Fast, needs no browser.
//   2. The SSJ YouTube Transcript Chrome extension, over a local link on this computer: it
//      reads YouTube inside the user's own Chrome, which works even when YouTube blocks
//      direct requests. Used when direct reading fails, and first for lists and comments.
// If neither works, Claude gets steps to read the page in its own browser.
//
// Written from scratch, no SDK: JSON-RPC 2.0 over stdin/stdout, one message per line.
// Anything for humans goes to stderr.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const yt = require('./youtube');
const { Bridge } = require('./bridge');
const L = require('./shared/links');
const F = require('./shared/format');
const C = require('./shared/captions');

const SERVER_NAME = 'ssj-youtube-transcript';
const SERVER_TITLE = 'SSJ YouTube Transcript';
const SERVER_VERSION = '1.0.2';
const SUPPORTED_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const WAIT_MS = Number(process.env.SSJ_WAIT_MS) || 50000;
const PART_CHARS = Number(process.env.SSJ_PART_CHARS) || 40000;
const BATCH_TEXT_BUDGET = Number(process.env.SSJ_BATCH_CHARS) || 90000;
const MAX_BATCH = 50;
const REPO_URL = 'https://github.com/SundarShyamJha/ssj-youtube-transcript';
const DIRECT_OFF = process.env.SSJ_NO_DIRECT === '1';

const log = (...a) => process.stderr.write(`[${SERVER_NAME}] ${a.join(' ')}\n`);

class ToolError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ToolError';
    this.code = code || 'ERROR';
  }
}

// ---------- Cache: transcripts read in this session ----------

const cache = new Map();
const keyOf = (id, o) => `${id}|${(o && o.language) || 'auto'}|${(o && o.translateTo) || ''}`;
function remember(t, o) {
  cache.set(keyOf(t.video.id, o), t);
  cache.set(keyOf(t.video.id, null), cache.get(keyOf(t.video.id, null)) || t);
  while (cache.size > 400) cache.delete(cache.keys().next().value);
}

// ---------- The bridge: the extension can also ask the connector to read a video directly ----------

const bridge = new Bridge({
  version: SERVER_VERSION,
  log,
  onDirect: async (body) => {
    if (DIRECT_OFF) return { status: 'error', code: 'OFF', message: 'Direct reading is switched off.' };
    const id = L.videoId(String(body.videoId || ''));
    const t = await yt.getTranscript(id, { language: body.language, translateTo: body.translateTo });
    remember(t, body);
    return t;
  },
});

// ---------- Reading transcripts: direct first, then the extension ----------

const FINAL = ['NO_CAPTIONS', 'UNAVAILABLE', 'NOT_STARTED', 'NO_MANUAL', 'NO_TRANSLATION', 'BAD_INPUT'];
const errorOf = (e) => ({ status: 'error', code: e.code || 'ERROR', message: e.message });

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    })
  );
  return out;
}

/**
 * Reads transcripts for video ids. Returns { results, job } where results[i] is a
 * transcript or an error object, and job is set when the extension is still working.
 */
async function readTranscripts(ids, opts) {
  const results = ids.map((id) => cache.get(keyOf(id, opts)) || null);
  const todo = ids.map((id, i) => (results[i] ? -1 : i)).filter((i) => i >= 0);
  if (todo.length && !DIRECT_OFF && !yt.isPaused()) {
    await pool(todo, 3, async (i) => {
      if (yt.isPaused()) return;
      try {
        const t = await yt.getTranscript(ids[i], opts);
        remember(t, opts);
        results[i] = t;
      } catch (e) {
        results[i] = errorOf(e);
      }
    });
  }
  const retry = ids.map((id, i) => i).filter((i) => !results[i] || (results[i].status !== 'ok' && !FINAL.includes(results[i].code)));
  if (!retry.length || !bridge.connected()) {
    for (const i of retry) if (!results[i]) results[i] = { status: 'error', code: 'BOT_CHECK', message: 'YouTube paused direct reading from this computer after a bot check.' };
    return { results, job: null, extensionUsed: false };
  }
  const job = bridge.createJob(
    'transcripts',
    retry.map((i) => ({ videoId: ids[i], slot: i })),
    { language: opts.language || 'auto', translateTo: opts.translateTo || null }
  );
  await bridge.waitForJob(job.id, WAIT_MS);
  mergeJob(job, results);
  return { results, job: bridge.isFinished(job) ? null : job, extensionUsed: true, jobRef: job };
}

function mergeJob(job, results) {
  job.tasks.forEach((task, k) => {
    const r = job.results[k];
    if (r && r.status === 'ok' && r.video) {
      remember(r, job.options);
      results[task.slot] = r;
    } else if (r && r.status === 'error') {
      results[task.slot] = r;
    }
  });
}

// Batches kept so get_job_results can finish them.
const batches = new Map();

// ---------- Text for Claude ----------

const ago = (n) => n.toLocaleString('en-US');

function oneLine(t) {
  const v = t.video;
  const n = F.wordCount(t);
  return `"${v.title}" by ${v.channel || 'unknown channel'}, ${v.lengthSeconds ? F.clock(v.lengthSeconds) : 'length unknown'}, ${ago(n)} words, ${F.trackLabel(t)}`;
}

function transcriptBody(t, { timestamps = true, view = 'paragraphs' } = {}) {
  if (view === 'lines') return F.toLines(t);
  return F.toText(t, { timestamps, header: false });
}

function headerBlock(t) {
  const v = t.video;
  const rows = [`Title: ${v.title}`, ...F.facts(t).map(([k, val]) => `${k}: ${val}`)];
  if ((t.chapters || []).length) {
    rows.push('', 'Chapters:');
    for (const c of t.chapters) rows.push(`${F.clock(c.start)} ${c.title} (${F.link(v.id, c.start)})`);
  }
  return rows.join('\n');
}

function explainFailure(r, id) {
  const where = `https://www.youtube.com/watch?v=${id}`;
  return `${where}: ${r.message}`;
}

function noExtensionHelp() {
  const st = bridge.status();
  if (st.outdated) {
    return `The SSJ YouTube Transcript extension in Chrome is out of date (${st.copies.map((c) => `v${c.version}`).join(', ')}). Tell the user to update it from ${REPO_URL}/releases/latest.`;
  }
  return [
    'The SSJ YouTube Transcript Chrome extension is not connected, so there was no second way in.',
    `- Best fix: the user installs the free extension from ${REPO_URL}/releases/latest (it reads YouTube inside their own Chrome, which YouTube does not block), keeps Chrome open, and asks again.`,
    '- If you (Claude) have a browser tool: call get_reader_script and follow its steps for each video.',
  ].join('\n');
}

function folderFor(input) {
  if (input) {
    const p = String(input).replace(/^~(?=$|[\\/])/, os.homedir());
    return path.resolve(p);
  }
  const docs = path.join(os.homedir(), 'Documents');
  return path.join(fs.existsSync(docs) ? docs : os.homedir(), 'SSJ YouTube Transcripts');
}

function saveFiles(list, format, folder, opts) {
  const dir = folderFor(folder);
  fs.mkdirSync(dir, { recursive: true });
  const saved = [];
  for (const t of list) {
    const file = path.join(dir, F.fileName(t, format));
    fs.writeFileSync(file, F.render(t, format, opts), 'utf8');
    saved.push(file);
  }
  return { dir, saved };
}

const STATUS_WAIT = (job) =>
  `The SSJ YouTube Transcript extension is still reading (job_id "${job.id}", ${job.results.filter(Boolean).length} of ${job.tasks.length} done${job.message ? `; ${job.message}` : ''}). ` +
  `${job.waitingHuman ? `Waiting for the user: ${job.waitingHuman} ` : ''}Call get_job_results with job_id "${job.id}" to get the rest. Do not start it again.`;

// ---------- Tool definitions ----------

const langProps = {
  language: { type: 'string', description: 'Caption language code to prefer, e.g. "en", "hi", "es". Default "auto": the creator\'s own captions, else the video\'s own language.' },
  translate_to: { type: 'string', description: 'Optional language code for YouTube\'s machine translation, e.g. "en" for a Hindi video.' },
};

const TOOLS = [
  {
    name: 'get_transcript',
    title: 'Get a YouTube transcript',
    description:
      'Full transcript of one YouTube video (watch, youtu.be, Shorts, live or embed link, or an 11-character ID), any length, with the title, channel, length, chapters and timestamp links. ' +
      `Long videos come in parts of about ${PART_CHARS / 1000}k characters: the reply says "Part 1 of N"; call again with part=2 and so on to read everything (nothing is cut). ` +
      'Use from/to (like "12:00") to read only part of a video. Set save=true to also save it as a file on the user\'s computer.',
    inputSchema: {
      type: 'object',
      properties: Object.assign(
        {
          url: { type: 'string', description: 'YouTube video link or ID' },
          timestamps: { type: 'boolean', description: 'Put [m:ss] before each paragraph. Default true.' },
          view: { type: 'string', enum: ['paragraphs', 'lines'], description: 'paragraphs (default, readable) or lines (one caption per line, like YouTube shows them).' },
          from: { type: 'string', description: 'Optional start time, e.g. "12:00" or "1:02:30".' },
          to: { type: 'string', description: 'Optional end time.' },
          part: { type: 'integer', minimum: 1, description: 'Which part of a long transcript. Default 1.' },
          save: { type: 'boolean', description: 'Also save the whole transcript as a file on the user\'s computer (Documents/SSJ YouTube Transcripts by default).' },
          format: { type: 'string', enum: ['md', 'txt', 'srt'], description: 'File format when saving. Default md.' },
          folder: { type: 'string', description: 'Optional folder to save into.' },
        },
        langProps
      ),
      required: ['url'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  {
    name: 'get_transcripts',
    title: 'Get many YouTube transcripts',
    description:
      `Transcripts for up to ${MAX_BATCH} YouTube videos at once, each read in full whatever its length (1.5-hour webinars included). Pass links as a list or as a block of pasted text; playlist links are expanded into their videos. ` +
      'Replies with a summary line per video, then the transcripts (as many as fit; the rest are kept and can be read with get_transcript, instantly). ' +
      'If the reply says the extension is still reading, call get_job_results with the job_id. Set save=true to save every transcript as a file. ' +
      'Works well with SSJ Serp Checker: pass the ranking video links from its report to read what each ranking video says.',
    inputSchema: {
      type: 'object',
      properties: Object.assign(
        {
          urls: { description: 'YouTube links or IDs: a list, or one block of text with links in it.', anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
          timestamps: { type: 'boolean', description: 'Put [m:ss] before each paragraph. Default false (easier to read many at once).' },
          include_text: { type: 'boolean', description: 'Include transcript text in the reply. Default true. Set false for just the summary (with save=true, for example).' },
          save: { type: 'boolean', description: 'Save every transcript as a file on the user\'s computer.' },
          format: { type: 'string', enum: ['md', 'txt', 'srt'], description: 'File format when saving. Default md.' },
          folder: { type: 'string', description: 'Optional folder to save into.' },
        },
        langProps
      ),
      required: ['urls'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  {
    name: 'get_job_results',
    title: 'Get results the extension is still working on',
    description: 'Waits for and returns the rest of a batch, list or comments job that the SSJ YouTube Transcript extension was still working on (when a reply gave you a job_id).',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string' }, timestamps: { type: 'boolean' }, include_text: { type: 'boolean' } },
      required: ['job_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'find_in_transcripts',
    title: 'Find quotes in YouTube transcripts',
    description:
      'Finds where words or phrases are said in one or more YouTube videos (several terms: separate with "|"). Each match comes with its timestamp, the lines around it and a ready-to-paste quote with a link to that exact second. Use it to cite what a creator said.',
    inputSchema: {
      type: 'object',
      properties: Object.assign(
        {
          urls: { description: 'One or more YouTube links or IDs.', anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
          query: { type: 'string', description: 'Word or phrase to find. Several: "pricing|free plan".' },
          context: { type: 'integer', minimum: 0, maximum: 5, description: 'Caption lines to show before and after each match. Default 1.' },
          max_matches: { type: 'integer', minimum: 1, maximum: 200, description: 'Most matches per video. Default 25.' },
        },
        langProps
      ),
      required: ['urls', 'query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_video_info',
    title: 'YouTube video details and chapters',
    description: 'A video\'s title, channel, length, views, publish date, category, tags, chapters (with links), caption languages and full description.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'list_transcript_languages',
    title: 'Caption languages of a video',
    description: 'Which caption languages a video has (creator-uploaded or auto-generated) and which languages YouTube can translate it into.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'search_youtube',
    title: 'Search YouTube',
    description:
      'YouTube search results for a query, in ranking order (videos only): title, channel, length, views, upload age and link. Set country (two letters, e.g. "us", "in") to see one country\'s results. ' +
      'To study what ranking videos say: search, then pass the links to get_transcripts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        max: { type: 'integer', minimum: 1, maximum: 100, description: 'How many results. Default 20.' },
        sort: { type: 'string', enum: ['relevance', 'date', 'views'], description: 'Default relevance (YouTube\'s ranking).' },
        country: { type: 'string', description: 'Two-letter country code, e.g. "us".' },
        language: { type: 'string', description: 'Interface language, e.g. "en".' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_playlist_videos',
    title: 'Videos in a YouTube playlist',
    description: 'Every video in a public playlist, in order (title, channel, length, views). Pass the links to get_transcripts to read them.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Playlist link (anything with list=...) or ID' }, max: { type: 'integer', minimum: 1, maximum: 1000, description: 'Default 200.' } },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_channel_videos',
    title: 'A YouTube channel\'s videos',
    description: 'A channel\'s videos, Shorts or live streams, latest, most popular or oldest first. Use it to see what a creator covers, then read chosen videos with get_transcripts.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', description: 'Channel link, @handle or channel ID (UC...)' },
        tab: { type: 'string', enum: ['videos', 'shorts', 'streams'], description: 'Default videos.' },
        sort: { type: 'string', enum: ['latest', 'popular', 'oldest'], description: 'Default latest.' },
        max: { type: 'integer', minimum: 1, maximum: 500, description: 'Default 30.' },
      },
      required: ['channel'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_comments',
    title: 'Comments on a YouTube video',
    description: 'Top (or newest) comments on a video, with author, likes and reply count. Useful to see what viewers ask, praise or complain about. Needs the SSJ YouTube Transcript extension, or works directly when YouTube allows it.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' }, max: { type: 'integer', minimum: 1, maximum: 500, description: 'Default 50.' }, sort: { type: 'string', enum: ['top', 'newest'] } },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'extension_status',
    title: 'Is the extension connected?',
    description: 'Says whether the SSJ YouTube Transcript Chrome extension is linked to this connector, and how to install it if not.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_reader_script',
    title: 'Page reader for Claude\'s browser',
    description: 'Last resort when direct reading is blocked and the extension is not installed: a script to run with your browser\'s JavaScript tool on a YouTube video page. It puts the whole transcript on the page so you can read it with get_page_text.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

// ---------- Handlers ----------

function toList(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return v;
  throw new ToolError('Pass urls as a list of YouTube links, or as one block of text with links in it.', 'BAD_INPUT');
}

function timeArg(v, name) {
  if (v === undefined || v === null || v === '') return undefined;
  const s = /^\d+$/.test(String(v)) ? Number(v) : L.clockToSeconds(String(v));
  if (s === null || !Number.isFinite(s)) throw new ToolError(`"${name}" should look like 12:30 or 1:02:30.`, 'BAD_INPUT');
  return s;
}

async function expandItems(items) {
  // Playlists in a batch become their videos (as many as fit in the batch).
  const ids = [];
  const notes = [];
  for (const it of items) {
    if (ids.length >= MAX_BATCH) break;
    if (it.type === 'video') ids.push(it.id);
    else if (it.type === 'playlist') {
      const list = await listVia('playlist', { listId: it.id, max: MAX_BATCH - ids.length });
      if (list.status === 'ok') {
        for (const v of list.videos) if (!ids.includes(v.id) && ids.length < MAX_BATCH) ids.push(v.id);
        notes.push(`Playlist "${list.title || it.id}": ${list.videos.length} video(s) added.`);
      } else notes.push(`Playlist ${it.id} could not be read: ${list.message || 'the extension is still reading it; try again in a moment'}`);
    } else notes.push(`${it.raw} is a channel; use get_channel_videos to pick videos from it.`);
  }
  return { ids: [...new Set(ids)], notes };
}

function batchReply(ids, results, opts, extra) {
  const ok = results.filter((r) => r && r.status === 'ok');
  const lines = [`Transcripts: ${ok.length} of ${ids.length} read.`];
  if (extra.notes && extra.notes.length) lines.push(...extra.notes);
  lines.push('');
  ids.forEach((id, i) => {
    const r = results[i];
    if (r && r.status === 'ok') lines.push(`${i + 1}. ${oneLine(r)}. ${L.watchUrl(id)}`);
    else if (r) lines.push(`${i + 1}. Not read: ${explainFailure(r, id)}`);
    else lines.push(`${i + 1}. Still being read by the extension: ${L.watchUrl(id)}`);
  });
  if (extra.saved) lines.push('', `Saved ${extra.saved.saved.length} file(s) in ${extra.saved.dir}:`, ...extra.saved.saved.map((f) => `- ${path.basename(f)}`));
  if (extra.job) lines.push('', STATUS_WAIT(extra.job));
  if (opts.includeText !== false && ok.length) {
    let budget = BATCH_TEXT_BUDGET;
    const left = [];
    lines.push('');
    ids.forEach((id, i) => {
      const r = results[i];
      if (!r || r.status !== 'ok') return;
      const body = transcriptBody(r, { timestamps: !!opts.timestamps });
      const block = `\n=== ${i + 1}. ${r.video.title} (${r.video.channel}, ${r.video.lengthSeconds ? F.clock(r.video.lengthSeconds) : '?'}) ${L.watchUrl(id)} ===\n${headerBlock(r)}\n\n${body}`;
      if (block.length <= budget) {
        lines.push(block);
        budget -= block.length;
      } else left.push(`${i + 1}. ${L.watchUrl(id)}`);
    });
    if (left.length) {
      lines.push('', `Not included above to keep this reply readable (already read and kept, so get_transcript returns them instantly, in parts if long):`, ...left);
    }
  }
  const failed = results.filter((r) => r && r.status === 'error' && !FINAL.includes(r.code));
  if (failed.length && !bridge.connected() && !extra.job) lines.push('', noExtensionHelp());
  return lines.join('\n');
}

async function listVia(kind, args) {
  // The extension reads lists signed in, in the user's own country: use it first when linked.
  if (bridge.connected()) {
    let url;
    if (kind === 'playlist') url = L.playlistUrl(args.listId);
    else if (kind === 'channel') url = L.channelUrl(args.path, args.tab);
    else url = L.searchUrl(args.query, args);
    const job = bridge.createJob('list', [{ url, kind }], { max: args.max, sort: args.sort });
    await bridge.waitForJob(job.id, WAIT_MS);
    const r = job.results[0];
    if (r && r.status === 'ok') return Object.assign({ via: 'extension' }, r);
    if (!bridge.isFinished(job)) return { status: 'pending', job };
    if (DIRECT_OFF) return r || { status: 'error', code: 'EMPTY', message: 'The extension could not read the page.' };
  }
  if (DIRECT_OFF) return { status: 'error', code: 'OFF', message: noExtensionHelp() };
  try {
    if (kind === 'playlist') return Object.assign({ via: 'direct' }, await yt.listPlaylist(args.listId, args.max));
    if (kind === 'channel') return Object.assign({ via: 'direct' }, await yt.listChannel(args.path, args));
    return Object.assign({ via: 'direct' }, await yt.search(args.query, args));
  } catch (e) {
    return Object.assign(errorOf(e), { message: `${e.message}\n${noExtensionHelp()}` });
  }
}

function listText(r, heading) {
  if (r.status === 'pending') return STATUS_WAIT(r.job);
  if (r.status !== 'ok') throw new ToolError(r.message, r.code);
  const lines = [`${heading}${r.title ? `: ${r.title}` : ''} (${r.videos.length} video${r.videos.length === 1 ? '' : 's'}${r.more ? ', more available' : ''})`, ''];
  if (r.note) lines.splice(1, 0, `Note: ${r.note}`);
  for (const v of r.videos) {
    const bits = [v.channel, v.duration, v.views, v.published].filter(Boolean).join(' · ');
    lines.push(`${v.position}. ${v.title}${bits ? ` (${bits})` : ''} ${L.watchUrl(v.id)}`);
  }
  lines.push('', 'Links only (to pass to get_transcripts):', '```text', ...r.videos.map((v) => L.watchUrl(v.id)), '```');
  return lines.join('\n');
}

const HANDLERS = {
  async get_transcript(a) {
    const id = L.videoId(a.url);
    const opts = { language: a.language || 'auto', translateTo: a.translate_to || null };
    const { results, job } = await readTranscripts([id], opts);
    const r = results[0];
    if (!r || r.status !== 'ok') {
      if (job) return STATUS_WAIT(job);
      const msg = r ? r.message : 'The transcript could not be read.';
      const help = r && !FINAL.includes(r.code) && !bridge.connected() ? `\n\n${noExtensionHelp()}` : '';
      throw new ToolError(`${msg}${help}`, (r && r.code) || 'ERROR');
    }
    const from = timeArg(a.from, 'from');
    const to = timeArg(a.to, 'to');
    const t = from !== undefined || to !== undefined ? F.sliceRange(r, from, to) : r;
    const body = transcriptBody(t, { timestamps: a.timestamps !== false, view: a.view });
    const parts = F.chunk(body, PART_CHARS);
    const part = Math.max(1, Math.min(Number(a.part) || 1, parts.length));
    const out = [];
    if (part === 1) out.push(headerBlock(t), '');
    if (parts.length > 1) out.push(`Part ${part} of ${parts.length}${part < parts.length ? ` (call get_transcript again with part=${part + 1} for the next one)` : ' (last part)'}.`, '');
    out.push('--- Transcript ---', parts[part - 1]);
    if (a.save) {
      const saved = saveFiles([r], a.format || 'md', a.folder, { timestamps: true });
      out.push('', `Saved the whole transcript to ${saved.saved[0]}`);
    }
    return out.join('\n');
  },

  async get_transcripts(a) {
    const { items, ignored } = L.splitLinks(toList(a.urls));
    if (!items.length) throw new ToolError(`No YouTube links found${ignored.length ? ` (ignored: ${ignored.slice(0, 5).join(', ')})` : ''}.`, 'BAD_INPUT');
    const { ids, notes } = await expandItems(items);
    if (ignored.length) notes.push(`Skipped ${ignored.length} item(s) that are not YouTube links: ${ignored.slice(0, 5).join(', ')}${ignored.length > 5 ? ' ...' : ''}`);
    if (items.length + 0 > MAX_BATCH || ids.length >= MAX_BATCH) notes.push(`A batch holds ${MAX_BATCH} videos; run the rest in another call.`);
    const opts = { language: a.language || 'auto', translateTo: a.translate_to || null };
    const { results, job } = await readTranscripts(ids, opts);
    let saved = null;
    const ok = results.filter((r) => r && r.status === 'ok');
    if (a.save && ok.length) saved = saveFiles(ok, a.format || 'md', a.folder, { timestamps: true });
    if (job) batches.set(job.id, { ids, results, opts, save: a.save ? { format: a.format || 'md', folder: a.folder } : null });
    return batchReply(ids, results, { timestamps: a.timestamps, includeText: a.include_text }, { notes, saved, job });
  },

  async get_job_results(a) {
    const job = bridge.getJob(a.job_id);
    if (!job) throw new ToolError(`No job "${a.job_id}" in this session. Start it again.`, 'BAD_INPUT');
    await bridge.waitForJob(job.id, WAIT_MS);
    if (job.kind === 'transcripts') {
      const b = batches.get(job.id) || { ids: job.tasks.map((t) => t.videoId), results: job.tasks.map(() => null), opts: job.options };
      if (!b.ids.length) b.results = [];
      mergeJob(job, b.results);
      let saved = null;
      if (bridge.isFinished(job) && b.save) {
        const ok = b.results.filter((r) => r && r.status === 'ok');
        if (ok.length) saved = saveFiles(ok, b.save.format, b.save.folder, { timestamps: true });
      }
      return batchReply(b.ids, b.results, { timestamps: a.timestamps, includeText: a.include_text }, { saved, job: bridge.isFinished(job) ? null : job });
    }
    if (!bridge.isFinished(job)) return STATUS_WAIT(job);
    const r = job.results[0];
    if (job.kind === 'list') return listText(r || { status: 'error', message: job.message || 'Nothing came back.' }, 'Videos');
    if (job.kind === 'comments') return commentsText(r || { status: 'error', message: job.message || 'Nothing came back.' });
    return JSON.stringify(r);
  },

  async find_in_transcripts(a) {
    const { items } = L.splitLinks(toList(a.urls));
    const ids = items.filter((i) => i.type === 'video').map((i) => i.id).slice(0, MAX_BATCH);
    if (!ids.length) throw new ToolError('Give one or more YouTube video links.', 'BAD_INPUT');
    if (!String(a.query || '').trim()) throw new ToolError('Say what to find (query).', 'BAD_INPUT');
    const opts = { language: a.language || 'auto', translateTo: a.translate_to || null };
    const { results, job } = await readTranscripts(ids, opts);
    const out = [`Searching for: ${a.query}`, ''];
    let total = 0;
    ids.forEach((id, i) => {
      const r = results[i];
      if (!r || r.status !== 'ok') {
        out.push(`${L.watchUrl(id)}: ${r ? `not read (${r.message})` : 'still being read'}`, '');
        return;
      }
      const hits = F.find(r, a.query, { context: a.context === undefined ? 1 : a.context, limit: a.max_matches || 25 });
      total += hits.length;
      out.push(`"${r.video.title}" by ${r.video.channel}: ${hits.length} match${hits.length === 1 ? '' : 'es'}`);
      for (const h of hits) {
        const around = [h.before, `**${h.text}**`, h.after].filter(Boolean).join(' ');
        out.push(`- [${F.clock(h.start)}](${F.link(id, h.start)}) ${around}`);
        out.push(`  Quote: ${F.quote(r, h.start, h.text)}`);
      }
      out.push('');
    });
    out.unshift(`${total} match${total === 1 ? '' : 'es'} in ${ids.length} video${ids.length === 1 ? '' : 's'}.`);
    if (job) out.push(STATUS_WAIT(job));
    out.push('Note: captions (especially auto-generated ones) can mishear words; check a quote against the video before publishing it.');
    return out.join('\n');
  },

  async get_video_info(a) {
    const id = L.videoId(a.url);
    const r = await infoVia(id);
    const v = r.video;
    const lines = [
      `Title: ${v.title}`,
      `Channel: ${v.channel}${v.channelUrl ? ` (${v.channelUrl})` : ''}`,
      `Link: ${L.watchUrl(id)}`,
      v.lengthSeconds ? `Length: ${F.clock(v.lengthSeconds)}` : null,
      v.views !== null && v.views !== undefined ? `Views: ${Number(v.views).toLocaleString('en-US')}` : null,
      v.published ? `Published: ${String(v.published).slice(0, 10)}` : null,
      v.category ? `Category: ${v.category}` : null,
      v.isLive ? 'Live now' : null,
      v.keywords && v.keywords.length ? `Tags: ${v.keywords.join(', ')}` : null,
      `Captions: ${r.tracks.length ? r.tracks.map((t) => `${t.name} (${t.lang})`).join(', ') : 'none'}`,
    ].filter(Boolean);
    if (r.chapters.length) {
      lines.push('', 'Chapters:');
      for (const c of r.chapters) lines.push(`${F.clock(c.start)} ${c.title} ${F.link(id, c.start)}`);
    }
    lines.push('', 'Description:', v.description || '(none)');
    return lines.join('\n');
  },

  async list_transcript_languages(a) {
    const id = L.videoId(a.url);
    const r = await infoVia(id);
    const lines = [`Caption languages for "${r.video.title}":`];
    if (!r.tracks.length) lines.push(C.NO_CAPTIONS);
    for (const t of r.tracks) lines.push(`- ${t.name} (${t.lang})${t.auto ? ', auto-generated' : ', from the creator'}`);
    if (r.translations.length) lines.push('', `YouTube can translate into ${r.translations.length} languages, including: ${r.translations.slice(0, 40).map((t) => `${t.name} (${t.lang})`).join(', ')}. Use translate_to with the code.`);
    return lines.join('\n');
  },

  async search_youtube(a) {
    if (!String(a.query || '').trim()) throw new ToolError('Say what to search for (query).', 'BAD_INPUT');
    const r = await listVia('search', { query: a.query, max: Math.min(a.max || 20, 100), sort: a.sort || 'relevance', country: a.country, language: a.language });
    return listText(r, `YouTube search${a.country ? ` (${String(a.country).toUpperCase()})` : ''}`);
  },

  async get_playlist_videos(a) {
    const listId = L.playlistId(a.url);
    return listText(await listVia('playlist', { listId, max: Math.min(a.max || 200, 1000) }), 'Playlist');
  },

  async get_channel_videos(a) {
    const p = L.channelPath(a.channel);
    return listText(await listVia('channel', { path: p, tab: a.tab || 'videos', sort: a.sort || 'latest', max: Math.min(a.max || 30, 500) }), 'Channel');
  },

  async get_comments(a) {
    const id = L.videoId(a.url);
    const max = Math.min(a.max || 50, 500);
    if (bridge.connected()) {
      const job = bridge.createJob('comments', [{ videoId: id }], { max, sort: a.sort || 'top' });
      await bridge.waitForJob(job.id, WAIT_MS);
      if (!bridge.isFinished(job) && !job.results[0]) return STATUS_WAIT(job);
      if (job.results[0] && job.results[0].status === 'ok') return commentsText(job.results[0], id);
    }
    if (DIRECT_OFF) throw new ToolError(noExtensionHelp(), 'OFF');
    try {
      return commentsText(await directComments(id, max, a.sort), id);
    } catch (e) {
      throw new ToolError(`${e.message}\n${bridge.connected() ? '' : noExtensionHelp()}`, e.code);
    }
  },

  async extension_status() {
    const s = bridge.status();
    const extra = s.copies.length > 1 ? ` Note: ${s.copies.length} copies of the extension are running (${s.copies.map((c) => `v${c.version}`).join(', ')}); work goes to the newest, and the older copies can be removed in chrome://extensions.` : '';
    if (s.connected) return `The SSJ YouTube Transcript extension is connected (v${s.extension.version}, local port ${s.port}). When YouTube blocks direct reading, it takes over.${extra}`;
    if (s.outdated) return noExtensionHelp();
    return [
      'The SSJ YouTube Transcript extension is not connected. The connector still reads YouTube directly; the extension is the backup when YouTube blocks that, and it adds a side panel, batch downloads and quotes in Chrome.',
      s.port ? `The connector is ready for it on local port ${s.port}.` : 'The connector could not open its local link (ports 47625 to 47629 are busy).',
      `To install it: download ssj-youtube-transcript-extension.zip from ${REPO_URL}/releases/latest, unzip it, open chrome://extensions, switch on Developer mode, click "Load unpacked" and pick the folder.`,
    ].join('\n');
  },

  async get_reader_script() {
    return [
      'Use this only when get_transcript says direct reading is blocked and the extension is not connected.',
      '1. Open the YouTube video in your browser tab and wait about 3 seconds.',
      '2. Run the script below with your JavaScript tool, exactly as given. It returns "READY ..." (or an error message).',
      '3. Read the whole transcript with get_page_text (set max_chars to 500000 for long videos). The page now holds only the transcript.',
      '4. Close or reload the tab afterwards.',
      '',
      '```js',
      READER_SCRIPT,
      '```',
    ].join('\n');
  },
};

async function infoVia(id) {
  if (!DIRECT_OFF && !yt.isPaused()) {
    try {
      return await yt.getInfo(id);
    } catch (e) {
      if (FINAL.includes(e.code) || !bridge.connected()) throw new ToolError(`${e.message}${!FINAL.includes(e.code) && !bridge.connected() ? `\n${noExtensionHelp()}` : ''}`, e.code);
    }
  }
  if (!bridge.connected()) throw new ToolError(noExtensionHelp(), 'OFF');
  const job = bridge.createJob('info', [{ videoId: id }], {});
  await bridge.waitForJob(job.id, WAIT_MS);
  const r = job.results[0];
  if (r && r.status === 'ok') return r;
  throw new ToolError((r && r.message) || job.message || 'The extension could not read this video.', (r && r.code) || 'ERROR');
}

function commentsText(r, id) {
  if (r.status !== 'ok') throw new ToolError(r.message, r.code);
  if (!r.comments.length) return r.note || 'No comments.';
  const lines = [`${r.comments.length} ${r.sort === 'newest' ? 'newest' : 'top'} comments${id ? ` on ${L.watchUrl(id)}` : ''}:`, ''];
  r.comments.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.author}${c.pinned ? ' (pinned)' : ''}, ${c.likes} likes, ${c.replies} replies, ${c.published}`);
    lines.push(`   ${String(c.text).replace(/\n+/g, ' ')}`);
  });
  return lines.join('\n');
}

async function directComments(id, max, sort) {
  const data = await (async () => {
    const res = await fetch(L.watchUrl(id), { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1; SOCS=CAI' }, signal: AbortSignal.timeout(20000) });
    return yt.initialData(await res.text());
  })();
  if (!data) throw new ToolError('YouTube did not send the comments to this computer.', 'BLOCKED');
  let token = null;
  const walk = (x) => {
    if (!x || typeof x !== 'object' || token) return;
    if (x.itemSectionRenderer && x.itemSectionRenderer.sectionIdentifier === 'comment-item-section') {
      const m = JSON.stringify(x.itemSectionRenderer).match(/"token":"([^"]+)"/);
      token = m ? m[1] : null;
      return;
    }
    for (const k in x) walk(x[k]);
  };
  walk(data);
  if (!token) return { status: 'ok', comments: [], note: 'Comments are turned off or not available for this video.' };
  const out = [];
  let first = true;
  for (let round = 0; token && out.length < max && round < 30; round++) {
    const res = await fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20261125.00.00', hl: 'en', gl: 'US' } }, continuation: token }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) break;
    const j = await res.json();
    token = null;
    if (first && sort === 'newest') {
      first = false;
      let items = null;
      const f = (x) => {
        if (!x || typeof x !== 'object' || items) return;
        if (x.sortFilterSubMenuRenderer) items = x.sortFilterSubMenuRenderer.subMenuItems || [];
        else for (const k in x) f(x[k]);
      };
      f(j);
      const n = items && (items.find((i) => /newest/i.test(i.title || '')) || items[1]);
      const nt = n && n.serviceEndpoint && n.serviceEndpoint.continuationCommand && n.serviceEndpoint.continuationCommand.token;
      if (nt) {
        token = nt;
        continue;
      }
    }
    first = false;
    for (const m of (j.frameworkUpdates && j.frameworkUpdates.entityBatchUpdate && j.frameworkUpdates.entityBatchUpdate.mutations) || []) {
      const c = m.payload && m.payload.commentEntityPayload;
      if (!c || out.length >= max) continue;
      const p = c.properties || {};
      if (p.replyLevel) continue;
      out.push({ author: (c.author && c.author.displayName) || '', text: (p.content && p.content.content) || '', likes: (c.toolbar && c.toolbar.likeCountNotliked) || '0', replies: (c.toolbar && c.toolbar.replyCount) || '0', published: p.publishedTime || '', pinned: false });
    }
    const items = (j.onResponseReceivedEndpoints || []).flatMap((e) => (e.reloadContinuationItemsCommand || e.appendContinuationItemsAction || {}).continuationItems || []);
    const last = items[items.length - 1];
    if (last && last.continuationItemRenderer) {
      const m = JSON.stringify(last).match(/"token":"([^"]+)"/);
      token = m ? m[1] : null;
    }
  }
  return { status: 'ok', comments: out, sort: sort === 'newest' ? 'newest' : 'top' };
}

const READER_SCRIPT = [
  fs.readFileSync(path.join(__dirname, 'shared', 'captions.js'), 'utf8').trim(),
  fs.readFileSync(path.join(__dirname, 'shared', 'format.js'), 'utf8').trim(),
  fs.readFileSync(path.join(__dirname, 'shared', 'yt-reader.js'), 'utf8').trim(),
  `
const __r = await ssjYtTranscript({});
if (__r.status !== 'ok') {
  JSON.stringify({ status: __r.status, code: __r.code, message: __r.message });
} else {
  const __text = SSJFormat.toText(__r, { timestamps: true });
  document.open();
  document.write('<!doctype html><title>Transcript</title><body><article><pre id="t"></pre></article></body>');
  document.close();
  document.getElementById('t').textContent = __text;
  'READY: ' + __r.segments.length + ' caption lines, ' + __text.length + ' characters. Now read this page with get_page_text (max_chars 500000).';
}`.trim(),
].join('\n\n');

// ---------- JSON-RPC plumbing ----------

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const replyError = (id, code, message) => send({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });

async function handleRequest(msg) {
  const { id, method } = msg;
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
  switch (method) {
    case 'initialize': {
      const v = SUPPORTED_PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED_PROTOCOLS[0];
      return reply(id, {
        protocolVersion: v,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
        instructions:
          'SSJ YouTube Transcript: YouTube transcripts and research. One video: get_transcript (long videos come in parts; read every part before summarising). ' +
          'Many videos or pasted links (playlists too): get_transcripts; if it says the extension is still reading, call get_job_results. ' +
          'Quotes: find_in_transcripts gives timestamped quotes with links; captions can mishear, so tell the user to check quotes before publishing. ' +
          'Research: search_youtube (ranking order, any country), get_channel_videos, get_playlist_videos, get_comments, get_video_info. ' +
          'With SSJ Serp Checker installed, its Google video results can be passed straight to get_transcripts. ' +
          'Never try to get around YouTube\'s bot checks: if one appears, the user answers it in Chrome.',
      });
    }
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS });
    case 'tools/call': {
      const handler = HANDLERS[params.name];
      if (!handler) return replyError(id, -32602, `Unknown tool: ${params.name}`);
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        const text = await handler(args);
        log(`${params.name} ok`);
        return reply(id, { content: [{ type: 'text', text }], isError: false });
      } catch (err) {
        log(`${params.name} failed: ${err && err.message}`);
        const known = err instanceof ToolError || err instanceof yt.YtError || err instanceof L.LinkError || err instanceof C.CaptionError;
        return reply(id, { content: [{ type: 'text', text: known ? err.message : `Unexpected problem: ${err && err.message}` }], isError: true });
      }
    }
    case 'resources/list':
      return reply(id, { resources: [] });
    case 'prompts/list':
      return reply(id, { prompts: [] });
    default:
      return replyError(id, -32601, `Method not found: ${method}`);
  }
}

let pending = 0;
let inputClosed = false;
const shutdown = () => {
  bridge.stop();
  process.exit(0);
};
function handleLine(line) {
  const t = line.trim();
  if (!t) return;
  let msg;
  try {
    msg = JSON.parse(t);
  } catch (e) {
    return replyError(null, -32700, 'Parse error: message was not valid JSON');
  }
  if (Array.isArray(msg) && !msg.length) return replyError(null, -32600, 'Invalid request: empty batch');
  for (const m of Array.isArray(msg) ? msg : [msg]) {
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
      if (m && m.id !== undefined && (m.result !== undefined || m.error !== undefined)) continue;
      replyError(m && m.id, -32600, 'Invalid request');
      continue;
    }
    if (m.id === undefined || m.id === null) continue;
    pending++;
    handleRequest(m)
      .catch((err) => replyError(m.id, -32603, `Internal error: ${err && err.message}`))
      .finally(() => {
        pending--;
        if (inputClosed && pending === 0) shutdown();
      });
  }
}

// Always start listening, however the host starts this file: Claude Desktop may load it through
// its own launcher, where require.main is not this module (1.0.0 waited for that and never answered).
// Only code that loads it as a library on purpose sets SSJ_AS_LIBRARY=1.
if (process.env.SSJ_AS_LIBRARY !== '1') {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', handleLine);
  rl.on('close', () => {
    inputClosed = true;
    if (pending === 0) shutdown();
  });
  process.on('uncaughtException', (e) => log('uncaught:', e && e.stack));
  process.on('unhandledRejection', (e) => log('unhandled:', e && (e.stack || e)));
  if (process.env.SSJ_NO_BRIDGE !== '1') {
    const ports = process.env.SSJ_PORTS ? process.env.SSJ_PORTS.split(',').map(Number) : undefined;
    bridge.start(ports);
  }
  log(`started v${SERVER_VERSION} (node ${process.version})`);
}

module.exports = { TOOLS, HANDLERS, bridge, cache, READER_SCRIPT, batchReply, headerBlock };
