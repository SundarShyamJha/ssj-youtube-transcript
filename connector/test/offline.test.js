// Offline tests: no internet or browser needed. Run with: node connector/test/offline.test.js
// Covers the shared code (links, captions, formats, zip), the local bridge, and the connector's
// MCP protocol, including a full batch handed to a pretend extension over the bridge.
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const L = require('../server/shared/links');
const C = require('../server/shared/captions');
const F = require('../server/shared/format');
const Z = require('../server/shared/zip');
const { Bridge, compareVersions } = require('../server/bridge');

let passed = 0;
let failed = 0;
const queue = [];
const t = (name, fn) => queue.push([name, fn]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A transcript object shaped like the reader's, `minutes` long with a caption every 4 s. */
function fake(id, minutes, opts) {
  const o = opts || {};
  const segs = [];
  for (let s = 0; s < minutes * 60; s += 4) segs.push({ start: s, dur: 4, text: `${o.word || 'word'} number ${s / 4}${s % 40 === 36 ? '.' : ''}` });
  return {
    status: 'ok',
    video: { id, title: o.title || `Video ${id}`, channel: o.channel || 'Test Channel', channelUrl: 'https://www.youtube.com/@test', lengthSeconds: minutes * 60, views: 1234, published: '2026-01-02T00:00:00Z' },
    track: { lang: 'en', name: 'English', auto: false, translatedTo: null, note: null },
    tracks: [{ lang: 'en', name: 'English', auto: false, translatable: true }],
    translations: [{ lang: 'hi', name: 'Hindi' }],
    chapters: o.chapters || [],
    segments: segs,
    source: 'page',
    fetchedAt: Date.UTC(2026, 10, 30),
  };
}

// ---------- Links ----------
queue.push(['Links', null]);
t('every kind of video link gives the id', () => {
  const id = 'dQw4w9WgXcQ';
  for (const u of [
    id,
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}&t=90s`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}?si=abc`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}?feature=share`,
    `https://www.youtube.com/embed/${id}`,
    `https://music.youtube.com/watch?v=${id}&list=RDAMVM${id}`,
    `www.youtube.com/watch?v=${id}`,
  ]) assert.strictEqual(L.videoId(u), id, u);
});
t('start time is read from t= in all its forms', () => {
  assert.strictEqual(L.parse('https://youtu.be/dQw4w9WgXcQ?t=95').start, 95);
  assert.strictEqual(L.parse('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m35s').start, 95);
  assert.strictEqual(L.parse('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1h2m3s').start, 3723);
});
t('playlists and channels are recognised', () => {
  assert.strictEqual(L.parse('https://www.youtube.com/playlist?list=PLabcdefghijklmnop').type, 'playlist');
  assert.strictEqual(L.parse('https://www.youtube.com/@mkbhd').path, '/@mkbhd');
  assert.strictEqual(L.parse('UCBJycsmduvYEL83R_U4JriQ').type, 'channel');
});
t('a pasted block is split, deduplicated and non-YouTube bits are listed', () => {
  const r = L.splitLinks('see https://youtu.be/dQw4w9WgXcQ and https://www.youtube.com/watch?v=dQw4w9WgXcQ\nhttps://example.com/x, https://youtu.be/9bZkp7q19f0');
  assert.deepStrictEqual(r.items.map((x) => x.id), ['dQw4w9WgXcQ', '9bZkp7q19f0']);
  assert.ok(r.ignored.some((x) => x.includes('example.com')));
});
t('bad input gives a clear error', () => {
  assert.throws(() => L.videoId('https://vimeo.com/123'), (e) => e.code === 'BAD_INPUT');
});
t('search address carries sort, country and language', () => {
  const u = new URL(L.searchUrl('rank tracker', { sort: 'views', country: 'IN', language: 'en' }));
  assert.strictEqual(u.searchParams.get('search_query'), 'rank tracker');
  assert.strictEqual(u.searchParams.get('sp'), 'CAMSAhAB');
  assert.strictEqual(u.searchParams.get('gl'), 'IN');
});

// ---------- Captions ----------
queue.push(['Captions', null]);
const tracks = C.normalizeTracks({
  captionTracks: [
    { baseUrl: 'https://www.youtube.com/api/timedtext?v=x&lang=en&kind=asr', languageCode: 'en', kind: 'asr', name: { simpleText: 'English (auto-generated)' }, isTranslatable: true, vssId: 'a.en' },
    { baseUrl: 'https://www.youtube.com/api/timedtext?v=x&lang=hi', languageCode: 'hi', name: { runs: [{ text: 'Hindi' }] }, isTranslatable: true, vssId: '.hi' },
  ],
  translationLanguages: [{ languageCode: 'fr', languageName: { simpleText: 'French' } }],
});
t('tracks are normalised (auto flag, names)', () => {
  assert.strictEqual(tracks.length, 2);
  assert.strictEqual(tracks[0].auto, true);
  assert.strictEqual(tracks[1].name, 'Hindi');
});
t('auto picks the creator captions first', () => assert.strictEqual(C.chooseTrack(tracks).track.lang, 'hi'));
t('a missing language falls back with a note', () => {
  const r = C.chooseTrack(tracks, { language: 'de' });
  assert.ok(r.note && r.note.includes('"de"'));
});
t('translation uses a translatable track', () => {
  const r = C.chooseTrack(tracks, { translateTo: 'fr' });
  assert.strictEqual(r.translateTo, 'fr');
  assert.ok(r.note.includes('Machine-translated'));
});
t('no tracks: NO_CAPTIONS', () => assert.throws(() => C.chooseTrack([]), (e) => e.code === 'NO_CAPTIONS'));
t('json3 captions become seconds and clean text', () => {
  const segs = C.parseJson3(JSON.stringify({ events: [{ tStartMs: 1500, dDurationMs: 2000, segs: [{ utf8: 'Hello ' }, { utf8: '&amp; welcome' }] }, { tStartMs: 3500, segs: [{ utf8: '\n' }] }, { tStartMs: 4000, dDurationMs: 1000, segs: [{ utf8: '[Music]' }] }] }));
  assert.strictEqual(segs[0].start, 1.5);
  assert.strictEqual(segs[0].text, 'Hello & welcome');
  assert.ok(segs.length >= 1);
});
t('xml captions are read too', () => {
  const segs = C.parseXml('<transcript><text start="0.5" dur="1.2">it&amp;#39;s here</text><text start="2" dur="1">next</text></transcript>');
  assert.strictEqual(segs.length, 2);
  assert.strictEqual(segs[0].text, "it's here");
});

// ---------- Formats ----------
queue.push(['Formats', null]);
t('clock and SRT time', () => {
  assert.strictEqual(F.clock(75), '1:15');
  assert.strictEqual(F.clock(3723), '1:02:03');
  assert.strictEqual(F.srtTime(62.345), '00:01:02,345');
});
t('a 90-minute webinar keeps every caption line', () => {
  const tr = fake('aaaaaaaaaaa', 90);
  const text = F.toText(tr, { timestamps: false, header: false });
  assert.strictEqual(F.words(text), F.wordCount(tr));
  assert.strictEqual(tr.segments.length, 1350);
  const paras = F.paragraphs(tr);
  assert.ok(paras.every((p, i) => i === 0 || p.start - paras[i - 1].start <= 84), 'paragraphs stay under 80 s');
});
t('chapters start new paragraphs and headings', () => {
  const tr = fake('bbbbbbbbbbb', 6, { chapters: [{ start: 0, title: 'Intro' }, { start: 132, title: 'Pricing' }] });
  const md = F.toMarkdown(tr);
  assert.ok(md.includes('## Chapters'));
  assert.ok(md.includes('- [2:12](https://youtu.be/bbbbbbbbbbb?t=132) Pricing'));
  assert.ok(md.includes('### Pricing'));
  assert.ok(/\*\*\[2:12\]\(https:\/\/youtu\.be\/bbbbbbbbbbb\?t=132\)\*\*/.test(md), 'a paragraph starts exactly at the chapter');
});
t('SRT is numbered and its times never go backwards', () => {
  const srt = F.toSrt(fake('ccccccccccc', 3));
  const blocks = srt.trim().split('\n\n');
  assert.strictEqual(blocks.length, 45);
  assert.ok(blocks[0].startsWith('1\n00:00:00,000 --> 00:00:04,000'));
});
t('file names are safe on every system', () => {
  const tr = fake('ddddddddddd', 1, { title: 'What: is "this"? <a/b> | c*  ' });
  const n = F.fileName(tr, 'md');
  assert.ok(!/[\\/:*?"<>|]/.test(n), n);
  assert.ok(n.endsWith('[ddddddddddd].md'));
});
t('long text splits into parts without losing a character', () => {
  const body = F.toText(fake('eeeeeeeeeee', 120), { header: false });
  const parts = F.chunk(body, 10000);
  assert.ok(parts.length > 2);
  assert.strictEqual(parts.join(''), body);
  assert.ok(parts.every((p) => p.length <= 10000));
});
t('quotes carry the channel, title, time and link', () => {
  const q = F.quote(fake('fffffffffff', 1, { title: 'Big Talk', channel: 'Jane' }), 125, '"we doubled revenue"');
  assert.strictEqual(q, '"we doubled revenue" (Jane, "Big Talk", 2:05) https://youtu.be/fffffffffff?t=125');
});
t('find gets phrases split across two captions', () => {
  const tr = fake('ggggggggggg', 1);
  tr.segments[3].text = 'the free';
  tr.segments[4].text = 'plan is great';
  const hits = F.find(tr, 'free plan|number 10');
  assert.ok(hits.some((h) => h.start === 12 && h.term === 'free plan'));
  assert.ok(hits.some((h) => h.term === 'number 10'));
});

// ---------- Zip ----------
queue.push(['Zip', null]);
t('the zip opens and holds every file (names with accents too)', () => {
  const zip = Z.makeZip([{ name: 'Café talk [x].md', data: '# héllo\n' }, { name: 'b.txt', data: 'x'.repeat(10000) }, { name: 'b.txt', data: 'dup' }]);
  const file = path.join(os.tmpdir(), `ssj-test-${Date.now()}.zip`);
  fs.writeFileSync(file, Buffer.from(zip));
  const out = execFileSync('python3', ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print("|".join(n+":"+str(len(z.read(n))) for n in z.namelist()))', file]).toString().trim();
  fs.unlinkSync(file);
  assert.strictEqual(out, 'Café talk [x].md:9|b.txt:10000|b (2).txt:3');
});

// ---------- Bridge ----------
queue.push(['Bridge', null]);
function req(port, method, p, body, headers) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: Object.assign({ Host: `127.0.0.1:${port}`, 'X-SSJ': '1', 'Content-Type': 'application/json' }, headers || {}) }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ code: res.statusCode, body: d ? JSON.parse(d) : {} }));
    });
    r.on('error', (e) => resolve({ code: 0, body: { error: e.message } }));
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}
t('extension, connector, reader and package share one version', () => {
  const v = require('../../package.json').version;
  assert.strictEqual(require('../manifest.json').version, v, 'connector/manifest.json');
  assert.strictEqual(require('../../extension/manifest.json').version, v, 'extension/manifest.json');
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8').includes(`SERVER_VERSION = '${v}'`), 'SERVER_VERSION in connector/server/index.js');
  assert.ok(fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'yt-reader.js'), 'utf8').includes(`VERSION = '${v}'`), 'VERSION in shared/yt-reader.js');
});
t('versions compare as numbers', () => {
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.strictEqual(compareVersions('1.0', '1.0.0'), 0);
});
t('only extensions on this computer may talk to it', async () => {
  const b = new Bridge({ version: '1.0.0' });
  const port = await b.start([47691]);
  try {
    assert.strictEqual((await req(port, 'GET', '/hello')).body.app, 'ssj-youtube-transcript');
    assert.strictEqual((await req(port, 'GET', '/hello', null, { Origin: 'https://evil.example' })).code, 403);
    assert.strictEqual((await req(port, 'GET', '/hello', null, { Host: 'evil.example:47691' })).code, 403);
    assert.strictEqual((await req(port, 'GET', '/hello', null, { 'X-SSJ': '' })).code, 403);
    assert.strictEqual((await req(port, 'GET', '/hello', null, { Origin: 'chrome-extension://abc' })).code, 200);
  } finally {
    b.stop();
  }
});
t('work goes to the newest copy of the extension, never to an outdated one', async () => {
  const b = new Bridge({ version: '1.0.0' });
  const port = await b.start([47692]);
  try {
    const oldPoll = req(port, 'GET', '/poll?client=old&v=0.9.0&b=chrome');
    const newPoll = req(port, 'GET', '/poll?client=new&v=1.0.1&b=chrome');
    await sleep(100);
    const job = b.createJob('transcripts', [{ videoId: 'aaaaaaaaaaa', slot: 0 }], {});
    const got = await newPoll;
    assert.strictEqual(got.body.job.id, job.id);
    assert.strictEqual(b.status().copies.length, 2);
    b.stop();
    await oldPoll;
  } finally {
    b.stop();
  }
});
t('an outdated extension alone gets no work and is reported', async () => {
  const b = new Bridge({ version: '1.0.0' });
  const port = await b.start([47693]);
  try {
    const p = req(port, 'GET', '/poll?client=old&v=0.5.0&b=chrome');
    await sleep(80);
    assert.strictEqual(b.connected(), false);
    assert.strictEqual(b.outdated(), true);
    b.stop();
    await p;
  } finally {
    b.stop();
  }
});
t('results and done events finish a job; unknown jobs are refused', async () => {
  const b = new Bridge({ version: '1.0.0' });
  const port = await b.start([47694]);
  try {
    const job = b.createJob('transcripts', [{ videoId: 'aaaaaaaaaaa' }, { videoId: 'bbbbbbbbbbb' }], {});
    const waiting = b.waitForJob(job.id, 5000);
    assert.strictEqual((await req(port, 'POST', '/event', { job: job.id, type: 'result', index: 1, data: { status: 'ok', video: { id: 'b' } } })).code, 200);
    assert.strictEqual((await req(port, 'POST', '/event', { job: 'nope', type: 'done' })).code, 404);
    await req(port, 'POST', '/event', { job: job.id, type: 'done', status: 'done' });
    const done = await waiting;
    assert.strictEqual(done.status, 'done');
    assert.strictEqual(done.results[0], null);
    assert.strictEqual(done.results[1].status, 'ok');
  } finally {
    b.stop();
  }
});
t('the extension can ask the connector to read a video (/direct)', async () => {
  const b = new Bridge({ version: '1.0.0', onDirect: async (body) => ({ status: 'ok', echo: body.videoId }) });
  const port = await b.start([47695]);
  try {
    const r = await req(port, 'POST', '/direct', { videoId: 'aaaaaaaaaaa' }, { Origin: 'chrome-extension://abc' });
    assert.strictEqual(r.body.echo, 'aaaaaaaaaaa');
  } finally {
    b.stop();
  }
});

// ---------- The connector over MCP ----------
queue.push(['Connector (MCP)', null]);
function connector(env) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { stdio: ['pipe', 'pipe', 'pipe'], env: Object.assign({}, process.env, env) });
  let buf = '';
  const waiting = new Map();
  let id = 1;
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
  child.stderr.on('data', (d) => process.env.SSJ_DEBUG && process.stderr.write(d));
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const n = id++;
      const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 30000);
      waiting.set(n, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
    });
  const tool = async (name, args) => {
    const r = await call('tools/call', { name, arguments: args || {} });
    return { text: r.result.content[0].text, isError: r.result.isError };
  };
  return { call, tool, close: () => child.kill() };
}

t('initialize and the tool list', async () => {
  const c = connector({ SSJ_NO_BRIDGE: '1', SSJ_NO_DIRECT: '1' });
  try {
    const init = await c.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.strictEqual(init.result.serverInfo.name, 'ssj-youtube-transcript');
    assert.strictEqual(init.result.protocolVersion, '2025-06-18');
    const list = await c.call('tools/list', {});
    const names = list.result.tools.map((x) => x.name);
    assert.deepStrictEqual(names, ['get_transcript', 'get_transcripts', 'get_job_results', 'find_in_transcripts', 'get_video_info', 'list_transcript_languages', 'search_youtube', 'get_playlist_videos', 'get_channel_videos', 'get_comments', 'extension_status', 'get_reader_script']);
    const manifest = require('../manifest.json');
    assert.deepStrictEqual(manifest.tools.map((x) => x.name).sort(), [...names].sort(), 'manifest lists the same tools');
    for (const tl of list.result.tools) {
      assert.ok(tl.description && !tl.description.includes('—'), `${tl.name} has a description without em dashes`);
      assert.strictEqual(tl.inputSchema.type, 'object');
    }
    const bad = await c.call('nope/method', {});
    assert.strictEqual(bad.error.code, -32601);
  } finally {
    c.close();
  }
});
t('answers when a host starts it through its own launcher (not as the main module)', async () => {
  const wrapper = path.join(os.tmpdir(), `ssj-launcher-${process.pid}.js`);
  fs.writeFileSync(wrapper, `require(${JSON.stringify(path.join(__dirname, '..', 'server', 'index.js'))});`);
  const out = await new Promise((resolve) => {
    const child = spawn(process.execPath, [wrapper], { stdio: ['pipe', 'pipe', 'ignore'], env: Object.assign({}, process.env, { SSJ_NO_BRIDGE: '1' }) });
    let buf = '';
    const timer = setTimeout(() => {
      child.kill();
      resolve(buf);
    }, 5000);
    child.stdout.on('data', (d) => {
      buf += d;
      if (buf.includes('\n')) {
        clearTimeout(timer);
        child.kill();
        resolve(buf);
      }
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'host', version: '1' } } })}\n`);
  });
  fs.unlinkSync(wrapper);
  assert.ok(out.includes('"serverInfo"'), `no answer: ${out}`);
});
t('bad links and missing extension give clear, helpful errors', async () => {
  const c = connector({ SSJ_NO_BRIDGE: '1', SSJ_NO_DIRECT: '1' });
  try {
    const r = await c.tool('get_transcript', { url: 'https://vimeo.com/1' });
    assert.strictEqual(r.isError, true);
    assert.ok(/YouTube/.test(r.text));
    const r2 = await c.tool('get_transcript', { url: 'dQw4w9WgXcQ' });
    assert.strictEqual(r2.isError, true);
    assert.ok(r2.text.includes('releases/latest'), r2.text);
    const s = await c.tool('extension_status', {});
    assert.ok(/not connected|not linked/i.test(s.text), s.text);
    const rs = await c.tool('get_reader_script', {});
    assert.ok(rs.text.includes('ssjYtTranscript') && rs.text.includes('get_page_text'));
  } finally {
    c.close();
  }
});
t('a batch read by the extension over the bridge comes back whole, with quotes', async () => {
  const port = 47696;
  const c = connector({ SSJ_NO_DIRECT: '1', SSJ_PORTS: String(port), SSJ_WAIT_MS: '15000', SSJ_PART_CHARS: '8000' });
  let stop = false;
  const served = [];
  try {
    await c.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    await sleep(400);
    // A pretend extension: polls, "reads" each video, sends results back.
    (async () => {
      while (!stop) {
        const r = await req(port, 'GET', '/poll?client=fake&v=1.0.0&b=chrome', null, { Origin: 'chrome-extension://fake' });
        const job = r.body && r.body.job;
        if (!job) {
          await sleep(100);
          continue;
        }
        served.push(job);
        for (const task of job.tasks) {
          const data = task.videoId === 'nocaptions1' ? { status: 'error', code: 'NO_CAPTIONS', message: C.NO_CAPTIONS } : fake(task.videoId, 90, { title: `Webinar ${task.videoId}`, word: 'pricing' });
          await req(port, 'POST', '/event', { job: job.id, type: 'result', index: task.index, data }, { Origin: 'chrome-extension://fake' });
        }
        await req(port, 'POST', '/event', { job: job.id, type: 'done', status: 'done' }, { Origin: 'chrome-extension://fake' });
      }
    })();
    await sleep(300);
    const st = await c.tool('extension_status', {});
    assert.ok(/connected|linked/i.test(st.text) && !/not connected/i.test(st.text), st.text);
    const r = await c.tool('get_transcripts', { urls: 'https://youtu.be/aaaaaaaaaaa\nhttps://youtu.be/bbbbbbbbbbb https://youtu.be/nocaptions1 https://example.com' });
    assert.strictEqual(r.isError, false);
    assert.ok(r.text.startsWith('Transcripts: 2 of 3 read.'), r.text.slice(0, 200));
    assert.ok(r.text.includes('Skipped 1 item(s)'));
    assert.ok(r.text.includes('no captions'));
    assert.ok(r.text.length < 100000, 'the reply stays within its budget');
    // A 90-minute transcript in full, in parts.
    const p1 = await c.tool('get_transcript', { url: 'aaaaaaaaaaa' });
    const m = /Part 1 of (\d+)/.exec(p1.text);
    assert.ok(m, 'long transcripts come in parts');
    let all = p1.text.split('--- Transcript ---\n')[1];
    for (let n = 2; n <= Number(m[1]); n++) all += (await c.tool('get_transcript', { url: 'aaaaaaaaaaa', part: n })).text.split('--- Transcript ---\n')[1];
    assert.strictEqual(F.words(all.replace(/\[\d+:\d{2}(:\d{2})?\]/g, '')), 1350 * 3, 'every word of every part is there');
    assert.strictEqual(served.length, 1, 'the second call used the kept copy');
    const f = await c.tool('find_in_transcripts', { urls: ['aaaaaaaaaaa'], query: 'number 900' });
    assert.ok(f.text.includes('https://youtu.be/aaaaaaaaaaa?t=3600'), f.text);
    const range = await c.tool('get_transcript', { url: 'aaaaaaaaaaa', from: '10:00', to: '11:00' });
    assert.ok(range.text.includes('[10:00]') && !range.text.includes('[11:04]'));
    // Saving files.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssj-save-'));
    const sv = await c.tool('get_transcripts', { urls: ['aaaaaaaaaaa', 'bbbbbbbbbbb'], save: true, format: 'srt', folder: dir, include_text: false });
    assert.ok(sv.text.includes('Saved 2 file(s)'));
    assert.strictEqual(fs.readdirSync(dir).filter((x) => x.endsWith('.srt')).length, 2);
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    stop = true;
    c.close();
  }
});

(async () => {
  for (const [name, fn] of queue) {
    if (!fn) {
      console.log(name);
      continue;
    }
    try {
      await fn();
      passed++;
      console.log(`  ok  ${name}`);
    } catch (e) {
      failed++;
      console.error(`  FAIL ${name}\n       ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n       ') : e}`);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
