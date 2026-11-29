// A pretend YouTube for end-to-end tests. Served over HTTPS on this machine; the test Chrome
// is told www.youtube.com and i.ytimg.com live here. It copies what the page reader relies on:
// a player object with YouTube's caption calls, caption files that only download with the
// player's token (like YouTube's), the "Show transcript" panel, ytInitialData for lists,
// continuation pages, comments, a bot check page and an unavailable video.
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');

const MIN = 60;
// id -> video
const VIDEOS = {
  aaaaaaaaaaa: { title: 'Pricing Webinar: How We Doubled Revenue', channel: 'Growth Lab', minutes: 90, every: 3, tracks: [['en', false, 'English'], ['es', true, 'Spanish (auto-generated)']], chapters: [[0, 'Welcome'], [20 * MIN, 'Pricing pages'], [55 * MIN, 'Questions']], word: 'pricing' },
  bbbbbbbbbbb: { title: 'Rank Tracking in 12 Minutes', channel: 'SEO Daily', minutes: 12, every: 4, tracks: [['en', true, 'English (auto-generated)']], descChapters: true, word: 'ranking' },
  ccccccccccc: { title: 'Short Tip About Keywords', channel: 'SEO Daily', minutes: 2, every: 4, tracks: [['en', false, 'English']], word: 'keyword' },
  panelonly01: { title: 'A Video Whose Player Never Starts', channel: 'Background Tabs', minutes: 8, every: 5, tracks: [['en', false, 'English']], panelOnly: true, word: 'panel' },
  emptycaps01: { title: 'Captions Listed But Never Sent', channel: 'Flaky', minutes: 3, every: 5, tracks: [['en', false, 'English']], empty: true, word: 'never' },
  nocaptions1: { title: 'Music Video With No Captions', channel: 'Quiet', minutes: 4, tracks: [] },
  private0001: { unavailable: true },
};

const log = [];

// For the README pictures (SSJ_DOCS=1): believable talk instead of numbered lines.
const TALK = `Welcome everyone, and thanks for joining us today. We are going to talk about pricing, and how a small change to our pricing page doubled revenue in six months. I will share the numbers, the mistakes we made and what we would do differently. So the first thing we looked at was where people dropped off. Most visitors reached the pricing page and then left within ten seconds. When we asked them why, the answer was simple. They could not tell which plan was meant for them. We had five plans, and the differences were hidden in a long table. So we cut it down to three plans and named each one after the customer it serves. Starter for solo founders, Team for small teams, and Scale for companies with a procurement process. That one change lifted trial signups by thirty one percent. The second change was the free plan. We used to give away almost everything for free. People were happy, but very few of them ever upgraded. We moved two features that teams rely on into the paid plans, and we kept the free plan generous for individuals. Upgrades went from two percent to just over five percent. Now, a lot of you asked about annual billing. We show monthly prices by default, with a clear switch for annual. Annual plans now make up forty percent of new revenue, and churn on those accounts is far lower. The last thing I want to share is about talking to customers. Every price change we made started with ten customer calls. Not surveys, real conversations. If you take one thing from today, it is this: your pricing page is a conversation, so write it the way your best customer talks. Let's move on to your questions.`.split(/\s+/);

function segmentsOf(id) {
  const v = VIDEOS[id];
  const out = [];
  if (process.env.SSJ_DOCS && v.word) {
    for (let s = 0, n = 0; s < v.minutes * MIN; s += v.every, n++) {
      const from = (n * 7) % TALK.length;
      out.push({ s, text: TALK.slice(from, from + 7).join(' ') });
    }
    return out;
  }
  for (let s = 0, n = 0; s < v.minutes * MIN; s += v.every, n++) out.push({ s, text: `${v.word} line ${n} at ${s} seconds${n % 8 === 7 ? '.' : ''}` });
  return out;
}

function json3(id, tlang) {
  const v = VIDEOS[id];
  return JSON.stringify({
    wireMagic: 'pb3',
    events: segmentsOf(id).map((x) => ({ tStartMs: x.s * 1000, dDurationMs: v.every * 1000, segs: [{ utf8: tlang ? `[${tlang}] ${x.text}` : x.text }] })),
  });
}

function playerResponse(id) {
  const v = VIDEOS[id];
  if (!v) return { playabilityStatus: { status: 'ERROR', reason: 'Video unavailable' }, videoDetails: { videoId: id } };
  if (v.unavailable) return { playabilityStatus: { status: 'UNPLAYABLE', reason: 'This video is private' }, videoDetails: { videoId: id } };
  const desc = v.descChapters ? 'In this video:\n0:00 Intro\n3:10 Picking keywords\n7:45 Reading the report\nThanks for watching' : `About ${v.title}.`;
  return {
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId: id, title: v.title, author: v.channel, channelId: 'UCtesttesttesttesttest01', lengthSeconds: String(v.minutes * MIN), viewCount: '123456', shortDescription: desc, keywords: ['test'], isLiveContent: false },
    microformat: { playerMicroformatRenderer: { publishDate: '2026-03-04T10:00:00-07:00', category: 'Education', ownerProfileUrl: 'http://www.youtube.com/@testchannel' } },
    captions: v.tracks.length
      ? {
          playerCaptionsTracklistRenderer: {
            captionTracks: v.tracks.map(([lang, auto, name]) => ({
              baseUrl: `https://www.youtube.com/api/timedtext?v=${id}&caps=asr&xoaf=5&hl=en&ip=0.0.0.0&ipbits=0&expire=9999999999&sparams=ip,ipbits,expire,v,caps,xoaf&signature=TEST&key=yt8&lang=${lang}${auto ? '&kind=asr' : ''}`,
              name: { simpleText: name },
              vssId: `${auto ? 'a' : ''}.${lang}`,
              languageCode: lang,
              kind: auto ? 'asr' : undefined,
              isTranslatable: true,
            })),
            translationLanguages: [['hi', 'Hindi'], ['fr', 'French'], ['de', 'German']].map(([c, n]) => ({ languageCode: c, languageName: { simpleText: n } })),
          },
        }
      : undefined,
  };
}

function watchData(id) {
  const v = VIDEOS[id] || {};
  const chapters = (v.chapters || []).map(([s, title]) => ({ chapterRenderer: { title: { simpleText: title }, timeRangeStartMillis: s * 1000 } }));
  return {
    currentVideoEndpoint: { watchEndpoint: { videoId: id } },
    contents: {
      twoColumnWatchNextResults: {
        results: { results: { contents: [{ itemSectionRenderer: { sectionIdentifier: 'comment-item-section', contents: [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: `CMT1-${id}` } } } }] } }] } },
      },
    },
    playerOverlays: chapters.length ? { playerOverlayRenderer: { decoratedPlayerBarRenderer: { decoratedPlayerBarRenderer: { playerBar: { multiMarkersPlayerBarRenderer: { markersMap: [{ key: 'DESCRIPTION_CHAPTERS', value: { chapters } }] } } } } } } : undefined,
  };
}

const CFG = { INNERTUBE_CONTEXT: { client: { clientName: 'WEB', clientVersion: '2.20261130.00.00', hl: 'en', gl: 'US' } } };

function shell(title, data, extra, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title} - YouTube</title>
<style>body{font-family:Arial;margin:0} #movie_player{width:640px;height:360px;background:#000} transcript-segment-view-model{display:block;padding:4px} ytd-watch-metadata{display:block;padding:10px} #top-row{display:flex;justify-content:space-between;align-items:center} #actions{display:flex;gap:6px}</style>
</head><body>
<script>window.ytcfg={data_:${JSON.stringify(CFG)}};window.ytInitialData=${JSON.stringify(data)};${extra || ''}</script>
${body || ''}
</body></html>`;
}

function watchPage(id) {
  const v = VIDEOS[id];
  if (id === 'botcheck001') return shell('YouTube', {}, '', '<div><h1>Sign in to confirm you\'re not a bot</h1><p>This helps protect our community.</p></div>');
  const pr = playerResponse(id);
  const tracks = v && v.tracks ? v.tracks.map(([lang, auto]) => ({ languageCode: lang, kind: auto ? 'asr' : '' })) : [];
  const player = `
(function(){
  var ID=${JSON.stringify(id)}, PR=${JSON.stringify(pr)}, TRACKS=${JSON.stringify(tracks)}, PANEL=${!!(v && v.panelOnly)};
  var state=PANEL?-1:1, t=0, loaded=false, track={};
  function boot(){
    var p=document.getElementById('movie_player');
    p.getPlayerResponse=function(){return PR};
    p.getVideoData=function(){return {video_id:ID}};
    p.getPlayerState=function(){return state};
    p.getCurrentTime=function(){return t};
    p.seekTo=function(s){t=s};
    p.playVideo=function(){if(!PANEL)state=1};
    p.pauseVideo=function(){if(state===1)state=2};
    p.mute=function(){};
    p.loadModule=function(m){if(m==='captions'&&!PANEL)setTimeout(function(){loaded=true},250)};
    p.getOption=function(m,k){if(k==='tracklist')return loaded?TRACKS.slice():[];if(k==='track')return track;return null};
    p.setOption=function(m,k,val){if(k!=='track'||!loaded)return;track=val||{};if(val&&val.languageCode)fetch('/api/timedtext?v='+ID+'&lang='+val.languageCode+(val.kind==='asr'?'&kind=asr':'')+'&pot=POTTOKEN123&potc=1&c=WEB&cver=2.2026&fmt=json3&xorb=2').then(function(r){return r.text()})};
    setInterval(function(){if(state===1)t+=1},1000);
  }
  document.addEventListener('DOMContentLoaded',boot);
  window.__openTranscript=function(){
    var box=document.getElementById('segs');
    (${JSON.stringify(v && v.tracks && v.tracks.length ? segmentsOf(id) : [])}).forEach(function(x){
      var el=document.createElement('transcript-segment-view-model');
      var m=Math.floor(x.s/60), s=x.s%60;
      el.innerHTML='<div class="ts">'+m+':'+(s<10?'0':'')+s+'</div><div class="a11y">'+x.s+' seconds</div><span class="tx">'+x.text+'</span>';
      box.appendChild(el);
    });
    document.getElementById('tpanel').setAttribute('visibility','ENGAGEMENT_PANEL_VISIBILITY_EXPANDED');
  };
})();`;
  const body = `
<div id="movie_player"></div>
<ytd-watch-metadata><div id="top-row"><div id="owner"><b>${v ? v.channel : ''}</b></div><div id="actions"><button>Like</button><button>Share</button></div></div>
<div id="description">${pr.videoDetails && pr.videoDetails.shortDescription ? pr.videoDetails.shortDescription.replace(/\n/g, '<br>') : ''}
${v && v.panelOnly ? '<ytd-video-description-transcript-section-renderer><button onclick="__openTranscript()">Show transcript</button></ytd-video-description-transcript-section-renderer>' : ''}</div></ytd-watch-metadata>
<ytd-engagement-panel-section-list-renderer id="tpanel" visibility="ENGAGEMENT_PANEL_VISIBILITY_HIDDEN"><div id="segs"></div><div id="visibility-button"><button aria-label="Close" onclick="document.getElementById('tpanel').setAttribute('visibility','ENGAGEMENT_PANEL_VISIBILITY_HIDDEN');document.getElementById('segs').innerHTML=''">x</button></div></ytd-engagement-panel-section-list-renderer>`;
  return shell(v && v.title ? v.title : 'YouTube', watchData(id), `window.ytInitialPlayerResponse=${JSON.stringify(pr)};${player}`, body);
}

const PLAYLIST = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'panelonly01', 'nocaptions1'];
const pvr = (id, i) => ({ playlistVideoRenderer: { videoId: id, index: { simpleText: String(i + 1) }, title: { runs: [{ text: (VIDEOS[id] || {}).title || id }] }, shortBylineText: { runs: [{ text: (VIDEOS[id] || {}).channel || '' }] }, lengthText: { simpleText: `${(VIDEOS[id] || {}).minutes || 1}:00` }, videoInfo: { runs: [{ text: '12K views' }, { text: ' • ' }, { text: '2 months ago' }] } } });
const lockup = (id) => ({
  lockupViewModel: {
    contentId: id,
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: `${(VIDEOS[id] || {}).minutes || 1}:00` } }] } }] } },
    metadata: { lockupMetadataViewModel: { title: { content: (VIDEOS[id] || {}).title || id }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: (VIDEOS[id] || {}).channel || '' } }] }, { metadataParts: [{ text: { content: '45K views' } }, { text: { content: '3 weeks ago' } }] }] } } } },
  },
});

function playlistPage() {
  const data = {
    contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: [{ playlistVideoListRenderer: { contents: [...PLAYLIST.slice(0, 3).map(pvr), { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'PL-PAGE-2' } } } }] } }] } }] } } } }] } },
    metadata: { playlistMetadataRenderer: { title: 'Test Playlist of Webinars' } },
  };
  return shell('Test Playlist of Webinars', data);
}

function searchPage(q) {
  const ids = ['bbbbbbbbbbb', 'aaaaaaaaaaa', 'ccccccccccc'];
  const data = {
    contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: [{ adSlotRenderer: { videoId: 'adadadadada' } }, ...ids.map(lockup), { videoRenderer: { videoId: 'panelonly01', title: { runs: [{ text: VIDEOS.panelonly01.title }] }, ownerText: { runs: [{ text: VIDEOS.panelonly01.channel }] }, lengthText: { simpleText: '8:00' }, viewCountText: { simpleText: '9,999 views' }, publishedTimeText: { simpleText: '1 year ago' } } }] } }, { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'SEARCH-2' } } } }] } } } },
  };
  return shell(`${q}`, data);
}

function comments(id, set) {
  const names = set === 'new' ? ['Newest Nia', 'Newest Ned'] : set === 'more' ? ['Fourth Fay', 'Fifth Finn'] : ['Top Tara', 'Top Tom', 'Top Tia'];
  return names.map((n, i) => ({ payload: { commentEntityPayload: { properties: { content: { content: `${n} says this video about ${id} helped.` }, publishedTime: `${i + 1} days ago`, replyLevel: 0 }, author: { displayName: `@${n.replace(' ', '')}` }, toolbar: { likeCountNotliked: String(100 - i), replyCount: String(i) } } } }));
}

function api(pathname, body) {
  const tok = body.continuation || '';
  if (pathname === '/youtubei/v1/browse' && tok === 'PL-PAGE-2') return { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: PLAYLIST.slice(3).map((id, i) => pvr(id, i + 3)) } }] };
  if (pathname === '/youtubei/v1/search' && tok === 'SEARCH-2') return { onResponseReceivedCommands: [{ appendContinuationItemsAction: { continuationItems: [{ itemSectionRenderer: { contents: [lockup('emptycaps01')] } }] } }] };
  if (pathname === '/youtubei/v1/next' && tok.startsWith('CMT1-')) {
    const id = tok.slice(5);
    return {
      onResponseReceivedEndpoints: [
        { reloadContinuationItemsCommand: { continuationItems: [{ commentsHeaderRenderer: { sortMenu: { sortFilterSubMenuRenderer: { subMenuItems: [{ title: 'Top comments', serviceEndpoint: { continuationCommand: { token: `CMT1-${id}` } } }, { title: 'Newest first', serviceEndpoint: { continuationCommand: { token: `CMTNEW-${id}` } } }] } } } }] } },
        { reloadContinuationItemsCommand: { continuationItems: [{ commentThreadRenderer: {} }, { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: `CMT2-${id}` } } } }] } },
      ],
      frameworkUpdates: { entityBatchUpdate: { mutations: comments(id, 'top') } },
    };
  }
  if (pathname === '/youtubei/v1/next' && tok.startsWith('CMT2-')) return { onResponseReceivedEndpoints: [{ appendContinuationItemsAction: { continuationItems: [{ commentThreadRenderer: {} }] } }], frameworkUpdates: { entityBatchUpdate: { mutations: comments(tok.slice(5), 'more') } } };
  if (pathname === '/youtubei/v1/next' && tok.startsWith('CMTNEW-')) return { onResponseReceivedEndpoints: [{ reloadContinuationItemsCommand: { continuationItems: [{ commentThreadRenderer: {} }] } }], frameworkUpdates: { entityBatchUpdate: { mutations: comments(tok.slice(7), 'new') } } };
  return { error: 'unknown' };
}

// A 1x1 PNG for thumbnails.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function start(port) {
  const server = https.createServer({ key: fs.readFileSync(path.join(__dirname, 'key.pem')), cert: fs.readFileSync(path.join(__dirname, 'cert.pem')) }, (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    log.push({ host: req.headers.host, path: url.pathname, query: url.search });
    const send = (code, type, body) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    if (/ytimg/.test(req.headers.host || '')) {
      const id = url.pathname.split('/')[2];
      const file = path.join(__dirname, 'thumbs', `${id}.png`);
      return send(200, 'image/png', fs.existsSync(file) ? fs.readFileSync(file) : PNG);
    }
    if (url.pathname === '/watch') return send(200, 'text/html; charset=utf-8', watchPage(url.searchParams.get('v')));
    if (url.pathname.startsWith('/shorts/')) return send(200, 'text/html; charset=utf-8', watchPage(url.pathname.split('/')[2]));
    if (url.pathname === '/playlist') return send(200, 'text/html; charset=utf-8', playlistPage());
    if (url.pathname === '/results') return send(200, 'text/html; charset=utf-8', searchPage(url.searchParams.get('search_query') || ''));
    if (url.pathname === '/api/timedtext') {
      const id = url.searchParams.get('v');
      // Like YouTube: without the player's token the caption file comes back empty.
      if (!url.searchParams.get('pot') || !VIDEOS[id] || VIDEOS[id].empty) return send(200, 'application/json', '');
      return send(200, 'application/json', json3(id, url.searchParams.get('tlang')));
    }
    if (url.pathname.startsWith('/youtubei/v1/')) {
      let d = '';
      req.on('data', (c) => (d += c));
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(d || '{}');
        } catch (e) {
          body = {};
        }
        send(200, 'application/json', JSON.stringify(api(url.pathname, body)));
      });
      return undefined;
    }
    if (url.pathname === '/') return send(200, 'text/html', shell('YouTube', {}, '', '<h1>Home</h1>'));
    return send(404, 'text/plain', 'not found');
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log, VIDEOS, segmentsOf, close: () => server.close() })));
}

module.exports = { start, VIDEOS, segmentsOf };
