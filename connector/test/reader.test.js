// Page reader tests in a simulated browser (jsdom), with page data shaped like YouTube's.
// jsdom is a TEST-ONLY tool and is not part of the connector or the extension. Run with:
//   JSDOM_PATH=/path/to/node_modules/jsdom node connector/test/reader.test.js
// Skips cleanly if jsdom is not available. The real reader is also tested in a real Chrome
// against a pretend YouTube by test/e2e/run.js.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let JSDOM;
try {
  ({ JSDOM } = require(process.env.JSDOM_PATH || 'jsdom'));
} catch (e) {
  console.log('jsdom not installed: page reader tests skipped.');
  process.exit(0);
}

const SHARED = path.join(__dirname, '..', 'server', 'shared');
const CODE = ['captions.js', 'yt-reader.js'].map((f) => fs.readFileSync(path.join(SHARED, f), 'utf8')).join('\n');

let passed = 0;
let failed = 0;
const queue = [];
const t = (name, fn) => queue.push([name, fn]);
const plain = (x) => JSON.parse(JSON.stringify(x)); // values from the simulated page's own realm

function page(url, html, data, fetchMap) {
  const dom = new JSDOM(`<!doctype html><html><body>${html || ''}</body></html>`, { url, runScripts: 'outside-only' });
  const w = dom.window;
  w.ytInitialData = data;
  w.ytcfg = { data_: { INNERTUBE_CONTEXT: { client: { clientName: 'WEB', clientVersion: '2.2026' } } } };
  w.fetch = async (u, init) => {
    const body = init && init.body ? JSON.parse(init.body) : {};
    const key = body.continuation || String(u);
    const r = fetchMap && fetchMap[key];
    return { ok: !!r, status: r ? 200 : 404, json: async () => r, text: async () => JSON.stringify(r || '') };
  };
  w.eval(CODE);
  return w;
}

const lockup = (id, title, channel, views, ago, dur) => ({
  lockupViewModel: {
    contentId: id,
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: dur } }] } }] } },
    metadata: { lockupMetadataViewModel: { title: { content: title }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: channel } }] }, { metadataParts: [{ text: { content: views } }, { text: { content: ago } }] }] } } } },
  },
});

t('search results: videos in order, ads left out, the next page followed', async () => {
  const data = {
    contents: [
      { adSlotRenderer: { inner: { videoRenderer: { videoId: 'adadadadada' } } } },
      lockup('aaaaaaaaaaa', 'First', 'Chan A', '1.2M views', '2 years ago', '10:01'),
      { videoRenderer: { videoId: 'bbbbbbbbbbb', title: { runs: [{ text: 'Second' }] }, ownerText: { runs: [{ text: 'Chan B' }] }, lengthText: { simpleText: '1:02:03' }, viewCountText: { simpleText: '900 views' }, publishedTimeText: { simpleText: '3 days ago' } } },
      { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'NEXT' } } } },
    ],
  };
  const w = page('https://www.youtube.com/results?search_query=x', '', data, {
    NEXT: { onResponseReceivedCommands: [{ appendContinuationItemsAction: { continuationItems: [lockup('ccccccccccc', 'Third', 'Chan C', '5K views', '1 week ago', '4:00')] } }] },
  });
  const r = await w.ssjYtList({ max: 10 });
  assert.strictEqual(r.status, 'ok');
  assert.deepStrictEqual(plain(r.videos.map((v) => v.id)), ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
  assert.deepStrictEqual(plain(r.videos[0]), { position: 1, id: 'aaaaaaaaaaa', title: 'First', channel: 'Chan A', duration: '10:01', views: '1.2M views', published: '2 years ago' });
  assert.strictEqual(r.videos[1].duration, '1:02:03');
  assert.strictEqual(r.title, 'x');
});

t('channel pages: counts without the word "views" still read as views', async () => {
  const lk = lockup('ddddddddddd', 'On a channel', '', '123K', '5 days ago', '8:00');
  lk.lockupViewModel.metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows = [{ metadataParts: [{ text: { content: '123K' } }, { text: { content: '5 days ago' } }] }];
  const w = page('https://www.youtube.com/@chan/videos', '', { contents: [lk], metadata: { channelMetadataRenderer: { title: 'The Channel', vanityChannelUrl: 'http://www.youtube.com/@chan' } } });
  const r = await w.ssjYtList({ max: 5 });
  assert.strictEqual(r.videos[0].views, '123K views');
  assert.strictEqual(r.videos[0].published, '5 days ago');
  assert.strictEqual(r.title, 'The Channel');
});

t('playlists: every page of a long playlist, up to the limit', async () => {
  const pvr = (n) => ({ playlistVideoRenderer: { videoId: `vid${String(n).padStart(8, '0')}`, title: { runs: [{ text: `Video ${n}` }] }, shortBylineText: { runs: [{ text: 'Ch' }] }, lengthText: { simpleText: '3:00' }, videoInfo: { runs: [{ text: '10K views' }, { text: ' • ' }, { text: '1 year ago' }] } } });
  const cont = (tok) => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: tok } } } });
  const data = { contents: [...Array.from({ length: 100 }, (_, i) => pvr(i)), cont('P2')], metadata: { playlistMetadataRenderer: { title: 'Big list' } } };
  const map = {
    P2: { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [...Array.from({ length: 100 }, (_, i) => pvr(100 + i)), cont('P3')] } }] },
    P3: { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: Array.from({ length: 32 }, (_, i) => pvr(200 + i)) } }] },
  };
  const w = page('https://www.youtube.com/playlist?list=PLx', '', data, map);
  const all = await w.ssjYtList({ max: 1000 });
  assert.strictEqual(all.videos.length, 232);
  assert.strictEqual(all.more, false);
  assert.strictEqual(all.videos[0].views, '10K views');
  const some = await page('https://www.youtube.com/playlist?list=PLx', '', data, map).ssjYtList({ max: 150 });
  assert.strictEqual(some.videos.length, 150);
  assert.strictEqual(some.more, true);
});

t('chapters written in a description are found (and nonsense is not)', () => {
  const w = page('https://www.youtube.com/watch?v=aaaaaaaaaaa', '', {});
  const T = w.__ssjYtTest;
  const ch = T.chaptersFromDescription('0:00 Start\n2:30 - The middle\n1:05:00 End');
  assert.deepStrictEqual(plain(ch.map((c) => c.start)), [0, 150, 3900]);
  assert.strictEqual(ch[1].title, 'The middle');
  assert.deepStrictEqual([...T.chaptersFromDescription('Watch at 1:30 and 2:00')], []);
  assert.deepStrictEqual([...T.chaptersFromDescription('0:10 a\n0:20 b\n0:30 c')], [], 'must start at 0:00');
});

t('the caption address keeps the player\'s token and picks the right language', () => {
  const w = page('https://www.youtube.com/watch?v=aaaaaaaaaaa', '', {});
  const seen = 'https://www.youtube.com/api/timedtext?v=aaaaaaaaaaa&lang=en&kind=asr&pot=TOKEN&c=WEB&cver=2&fmt=srv3';
  const u = new URL(w.__ssjYtTest.captionUrl(seen, { lang: 'hi', auto: false, baseUrl: 'https://www.youtube.com/api/timedtext?v=aaaaaaaaaaa&lang=hi&signature=S' }, 'fr'));
  assert.strictEqual(u.searchParams.get('lang'), 'hi');
  assert.strictEqual(u.searchParams.get('pot'), 'TOKEN');
  assert.strictEqual(u.searchParams.get('signature'), 'S');
  assert.strictEqual(u.searchParams.get('tlang'), 'fr');
  assert.strictEqual(u.searchParams.get('fmt'), 'json3');
  const same = new URL(w.__ssjYtTest.captionUrl(seen, { lang: 'en', auto: true }, null));
  assert.strictEqual(same.searchParams.get('kind'), 'asr');
  assert.strictEqual(same.searchParams.get('tlang'), null);
});

t('a bot check page is reported, never worked around', async () => {
  const w = page('https://www.youtube.com/watch?v=aaaaaaaaaaa', '<h1>Sign in to confirm you\'re not a bot</h1>', {});
  Object.defineProperty(w.document.body, 'innerText', { get: () => "Sign in to confirm you're not a bot" });
  const r = await w.ssjYtTranscript({ videoId: 'aaaaaaaaaaa', timeoutMs: 1000 });
  assert.strictEqual(r.code, 'BOT_CHECK');
});

t('comments: top comments across pages, replies left out', async () => {
  const data = { contents: { x: [{ itemSectionRenderer: { sectionIdentifier: 'comment-item-section', contents: [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'C1' } } } }] } }] } };
  const c = (name, level) => ({ payload: { commentEntityPayload: { properties: { content: { content: `${name} text` }, publishedTime: '1 day ago', replyLevel: level || 0 }, author: { displayName: `@${name}` }, toolbar: { likeCountNotliked: '5', replyCount: '1' } } } });
  const map = {
    C1: { onResponseReceivedEndpoints: [{ reloadContinuationItemsCommand: { continuationItems: [{ x: 1 }, { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'C2' } } } }] } }], frameworkUpdates: { entityBatchUpdate: { mutations: [c('a'), c('reply', 1), c('b')] } } },
    C2: { onResponseReceivedEndpoints: [{ appendContinuationItemsAction: { continuationItems: [{ x: 1 }] } }], frameworkUpdates: { entityBatchUpdate: { mutations: [c('d')] } } },
  };
  const w = page('https://www.youtube.com/watch?v=aaaaaaaaaaa', '<div id="movie_player"></div>', data, map);
  const p = w.document.getElementById('movie_player');
  p.getPlayerResponse = () => ({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'aaaaaaaaaaa' } });
  const r = await w.ssjYtComments({ videoId: 'aaaaaaaaaaa', max: 10 });
  assert.deepStrictEqual(plain(r.comments.map((x) => x.author)), ['@a', '@b', '@d']);
});

(async () => {
  for (const [name, fn] of queue) {
    try {
      await fn();
      passed++;
      console.log(`  ok  ${name}`);
    } catch (e) {
      failed++;
      console.error(`  FAIL ${name}\n       ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n       ') : e}`);
    }
  }
  console.log(`\n${passed} reader checks passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
