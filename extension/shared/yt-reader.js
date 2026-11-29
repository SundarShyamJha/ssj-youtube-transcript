// SSJ YouTube Transcript: the YouTube page reader.
//
// Runs inside a YouTube tab, in the page itself (the extension injects it with
// world: "MAIN"; Claude can run it with its browser's JavaScript tool). It needs
// shared/captions.js loaded first (window.SSJCaptions).
//
// Why in the page: YouTube now protects its caption files with a token that only its own
// player creates. So the reader asks YouTube's own player to load the captions (exactly
// what clicking "CC" does), notes the caption address the player used, and downloads the
// whole caption file from it in one go. If that ever fails, it opens YouTube's own
// "Show transcript" panel and reads that instead.
//
// It never signs in, solves or gets around anything: if YouTube asks "confirm you're not
// a bot", the reader says so and stops.
//
//   ssjYtTranscript({ videoId, language, translateTo, allowAuto, quiet })  -> transcript
//   ssjYtInfo({ videoId })                                               -> details, tracks, chapters
//   ssjYtList({ max })                                                   -> videos on a playlist, channel or search page
//   ssjYtComments({ max, sort })                                         -> top or newest comments

/* global SSJCaptions */
(function (root) {
  'use strict';

  const VERSION = '1.0.0';
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const C = () => root.SSJCaptions;

  function fail(code, message, extra) {
    return Object.assign({ status: 'error', code, message, readerVersion: VERSION }, extra || {});
  }

  /** What kind of YouTube page this is, and anything blocking it. */
  function pageState() {
    const host = location.hostname;
    if (/^consent\./.test(host)) return { blocked: 'consent' };
    const body = (document.body && document.body.innerText) || '';
    if (/confirm (that )?you.?re not a bot/i.test(body.slice(0, 4000)) && !document.getElementById('movie_player')) return { blocked: 'bot_check' };
    const p = location.pathname;
    const page = p === '/watch' || p.startsWith('/shorts/') || p.startsWith('/live/') ? 'watch' : p === '/playlist' ? 'playlist' : p === '/results' ? 'search' : /^\/(@|channel\/|c\/|user\/)/.test(p) ? 'channel' : 'other';
    return { page };
  }

  // ---------- The player ----------

  async function player(videoId, timeoutMs) {
    const end = Date.now() + (timeoutMs || 20000);
    while (Date.now() < end) {
      const st = pageState();
      if (st.blocked) return { blocked: st.blocked };
      const p = document.getElementById('movie_player');
      if (p && typeof p.getPlayerResponse === 'function') {
        const pr = p.getPlayerResponse();
        const id = pr && pr.videoDetails && pr.videoDetails.videoId;
        if (pr && (!videoId || id === videoId)) return { p, pr };
        if (pr && pr.playabilityStatus && pr.playabilityStatus.status !== 'OK' && (!videoId || id === videoId || !id)) return { p, pr };
      }
      await wait(150);
    }
    return { timeout: true };
  }

  function playability(pr) {
    const st = (pr && pr.playabilityStatus) || {};
    if (!st.status || st.status === 'OK') return null;
    const reason = C().textOf(st.reason) || (st.messages && st.messages[0]) || C().textOf(st.errorScreen && st.errorScreen.playerErrorMessageRenderer && st.errorScreen.playerErrorMessageRenderer.reason) || '';
    if (st.status === 'LOGIN_REQUIRED' && /bot/i.test(reason)) return fail('BOT_CHECK', 'YouTube asked to confirm you are not a bot. Open the video in Chrome, confirm it yourself, then try again.');
    if (st.status === 'LOGIN_REQUIRED') return fail('LOGIN_REQUIRED', `YouTube needs you signed in for this video (often age-restricted or private)${reason ? `: ${reason}` : ''}.`);
    if (st.status === 'LIVE_STREAM_OFFLINE') return fail('NOT_STARTED', `This live stream or premiere has not started yet${reason ? ` (${reason})` : ''}, so it has no captions.`);
    return fail('UNAVAILABLE', `This video can't be played${reason ? `: ${reason}` : ' (removed, private or blocked in this country)'}.`);
  }

  function details(pr) {
    const d = pr.videoDetails || {};
    const mf = (pr.microformat && pr.microformat.playerMicroformatRenderer) || {};
    const num = (x) => (x === undefined || x === null || x === '' ? null : Number(x));
    return {
      id: d.videoId,
      title: d.title || C().textOf(mf.title) || '',
      channel: d.author || mf.ownerChannelName || '',
      channelId: d.channelId || mf.externalChannelId || '',
      channelUrl: mf.ownerProfileUrl || (d.channelId ? `https://www.youtube.com/channel/${d.channelId}` : ''),
      lengthSeconds: num(d.lengthSeconds),
      views: num(d.viewCount),
      published: mf.publishDate || mf.uploadDate || '',
      category: mf.category || '',
      isLive: !!(d.isLive || (mf.liveBroadcastDetails && mf.liveBroadcastDetails.isLiveNow)),
      wasLive: !!d.isLiveContent,
      isShort: /\/shorts\//.test(location.pathname),
      keywords: Array.isArray(d.keywords) ? d.keywords.slice(0, 40) : [],
      description: String(d.shortDescription || C().textOf(mf.description) || '').slice(0, 6000),
    };
  }

  // ---------- Chapters ----------

  function chaptersFromData(id) {
    const data = root.ytInitialData;
    const current = data && data.currentVideoEndpoint && data.currentVideoEndpoint.watchEndpoint && data.currentVideoEndpoint.watchEndpoint.videoId;
    if (!data || current !== id) return [];
    const found = new Map();
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 60) return;
      if (o.chapterRenderer) {
        const c = o.chapterRenderer;
        const start = (c.timeRangeStartMillis || 0) / 1000;
        const title = C().textOf(c.title);
        if (title && !found.has(start)) found.set(start, title);
        return;
      }
      if (o.macroMarkersListItemRenderer) {
        const m = o.macroMarkersListItemRenderer;
        const start = m.onTap && m.onTap.watchEndpoint ? m.onTap.watchEndpoint.startTimeSeconds || 0 : null;
        const title = C().textOf(m.title);
        if (title && start !== null && !found.has(start)) found.set(start, title);
        return;
      }
      for (const k in o) walk(o[k], depth + 1);
    };
    walk(data, 0);
    return [...found.entries()].sort((a, b) => a[0] - b[0]).map(([start, title]) => ({ start, title: title.replace(/^Chapter \d+:\s*/i, '') }));
  }

  /** Chapters written in the description ("0:00 Intro"). Needs three or more, starting at 0:00. */
  function chaptersFromDescription(text) {
    const out = [];
    for (const line of String(text || '').split('\n')) {
      const m = line.match(/^\s*[([]?((?:\d{1,2}:)?\d{1,2}:\d{2})[)\]]?\s*[-–—:|]?\s*(.{2,120}?)\s*$/);
      if (!m) continue;
      const parts = m[1].split(':').map(Number);
      const start = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
      out.push({ start, title: m[2] });
    }
    if (out.length < 3 || out[0].start !== 0) return [];
    for (let i = 1; i < out.length; i++) if (out[i].start <= out[i - 1].start) return [];
    return out;
  }

  function chapters(id, desc) {
    const a = chaptersFromData(id);
    return a.length ? a : chaptersFromDescription(desc);
  }

  // ---------- Captions through YouTube's own player ----------

  function timedtextWatcher(id) {
    const urls = [];
    let obs = null;
    try {
      obs = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.name.includes('/api/timedtext')) urls.push(e.name);
      });
      obs.observe({ type: 'resource', buffered: true });
    } catch (e) {
      /* older browser: fall back to the buffer below */
    }
    const read = () => {
      const fromBuffer = (performance.getEntriesByType('resource') || []).map((e) => e.name).filter((n) => n.includes('/api/timedtext'));
      return [...new Set([...urls, ...fromBuffer])].filter((n) => {
        try {
          const u = new URL(n, location.href);
          return u.searchParams.get('v') === id && u.searchParams.get('pot');
        } catch (e) {
          return false;
        }
      });
    };
    return { read, stop: () => obs && obs.disconnect() };
  }

  // Parameters that belong to the player's session, copied onto the chosen track's address.
  const SESSION_PARAMS = ['pot', 'potc', 'c', 'cver', 'cplayer', 'cos', 'cosver', 'cplatform', 'cbr', 'cbrver', 'xorb', 'xobt', 'xovt'];

  function captionUrl(seen, track, translateTo) {
    const s = new URL(seen, location.href);
    let u;
    if ((s.searchParams.get('lang') || '') === track.lang && (s.searchParams.get('kind') === 'asr') === !!track.auto) u = s;
    else if (track.baseUrl) {
      u = new URL(track.baseUrl, location.href);
      for (const k of SESSION_PARAMS) if (s.searchParams.has(k)) u.searchParams.set(k, s.searchParams.get(k));
    } else {
      u = s;
      u.searchParams.set('lang', track.lang);
      if (track.auto) u.searchParams.set('kind', 'asr');
      else u.searchParams.delete('kind');
      u.searchParams.delete('name');
    }
    u.searchParams.delete('tlang');
    if (translateTo) u.searchParams.set('tlang', translateTo);
    u.searchParams.set('fmt', 'json3');
    return u.toString();
  }

  async function download(url) {
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) return { http: r.status, segments: [] };
    const body = await r.text();
    if (!body.trim()) return { http: r.status, segments: [] };
    try {
      return { http: r.status, segments: C().parseJson3(body) };
    } catch (e) {
      return { http: r.status, segments: C().parseXml(body) };
    }
  }

  async function viaPlayer(p, id, track, translateTo) {
    const watch = timedtextWatcher(id);
    await wait(60);
    let prev = null;
    let changed = false;
    try {
      try {
        prev = p.getOption('captions', 'track');
      } catch (e) {
        prev = null;
      }
      let seen = watch.read();
      if (!seen.length) {
        try {
          if (p.loadModule) p.loadModule('captions');
        } catch (e) {
          /* fine */
        }
        // The captions module takes a moment to load; until it has its track list it ignores requests.
        let list = [];
        const listEnd = Date.now() + 2000;
        while (Date.now() < listEnd) {
          try {
            list = p.getOption('captions', 'tracklist') || [];
          } catch (e) {
            list = [];
          }
          if (list.length) break;
          await wait(100);
        }
        // Chrome holds back video in tabs that were opened in the background and never shown; then
        // the player has no captions module yet. The transcript panel works in that case, so stop here.
        let state = -1;
        try {
          state = p.getPlayerState();
        } catch (e) {
          state = -1;
        }
        if (!list.length) return { segments: [], why: state === -1 || state === 5 ? 'player not started' : 'captions module not ready' };
        const want = list.find((t) => t.languageCode === track.lang && (t.kind === 'asr') === !!track.auto) || list.find((t) => t.languageCode === track.lang) || { languageCode: track.lang };
        const end = Date.now() + 8000;
        let lastAsk = 0;
        while (!seen.length && Date.now() < end) {
          if (Date.now() - lastAsk > 2000) {
            try {
              p.setOption('captions', 'track', want);
              changed = true;
            } catch (e) {
              /* ask again shortly */
            }
            lastAsk = Date.now();
          }
          await wait(120);
          seen = watch.read();
        }
      }
      if (!seen.length) return { segments: [], why: 'no caption address' };
      const first = await download(captionUrl(seen[seen.length - 1], track, translateTo));
      if (first.segments.length) return first;
      // Ask the player for exactly this track, then use the address it fetched.
      try {
        const list = p.getOption('captions', 'tracklist') || [];
        const exact = list.find((t) => t.languageCode === track.lang && !!(t.kind === 'asr') === !!track.auto) || list.find((t) => t.languageCode === track.lang);
        if (exact) {
          const before = seen.length;
          p.setOption('captions', 'track', exact);
          changed = true;
          const end = Date.now() + 5000;
          while (watch.read().length <= before && Date.now() < end) await wait(120);
          const again = watch.read();
          if (again.length > before) return download(captionUrl(again[again.length - 1], track, translateTo));
        }
      } catch (e) {
        /* fall through */
      }
      return first;
    } finally {
      watch.stop();
      if (changed) {
        try {
          if (prev && prev.languageCode) p.setOption('captions', 'track', prev);
          else p.setOption('captions', 'track', {});
        } catch (e) {
          /* leave it */
        }
      }
    }
  }

  // ---------- Fallback: YouTube's own "Show transcript" panel ----------

  function clockToSeconds(s) {
    const parts = String(s || '').trim().split(':').map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return null;
    return parts.reduce((a, n) => a * 60 + n, 0);
  }

  function panelSegments() {
    const out = [];
    for (const el of document.querySelectorAll('transcript-segment-view-model')) {
      const lines = (el.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean);
      const start = clockToSeconds(lines[0]);
      const text = lines[lines.length - 1];
      if (start !== null && text && lines.length > 1) out.push({ start, dur: 0, text });
    }
    if (!out.length) {
      for (const el of document.querySelectorAll('ytd-transcript-segment-renderer')) {
        const ts = el.querySelector('.segment-timestamp');
        const tx = el.querySelector('.segment-text, yt-formatted-string');
        const start = clockToSeconds(ts && ts.textContent);
        const text = tx && tx.textContent.trim();
        if (start !== null && text) out.push({ start, dur: 0, text });
      }
    }
    return out;
  }

  const transcriptButton = () =>
    document.querySelector('ytd-video-description-transcript-section-renderer button') ||
    [...document.querySelectorAll('button')].find((b) => /^(show )?transcript$/i.test((b.innerText || b.getAttribute('aria-label') || '').trim()));

  async function viaPanel() {
    if (panelSegments().length) return panelSegments();
    // The description (and its "Show transcript" button) renders a little after the player.
    let btn = null;
    const findEnd = Date.now() + 9000;
    while (!btn && Date.now() < findEnd) {
      btn = transcriptButton();
      if (!btn) {
        const expand = document.querySelector('#description-inline-expander #expand, ytd-text-inline-expander #expand');
        if (expand) expand.click();
        await wait(250);
      }
    }
    if (!btn) return [];
    btn.click();
    const end = Date.now() + 10000;
    let segs = [];
    while (Date.now() < end) {
      await wait(250);
      segs = panelSegments();
      if (segs.length) {
        await wait(400);
        const more = panelSegments();
        if (more.length === segs.length) break;
        segs = more;
      }
    }
    // Close the panel again.
    const panel = document.querySelector('ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]');
    const close = panel && panel.querySelector('#visibility-button button, button[aria-label="Close"]');
    if (close) close.click();
    return C().tidySegments(segs);
  }

  // ---------- Public ----------

  async function info(opts) {
    const o = opts || {};
    const got = await player(o.videoId, o.timeoutMs);
    if (got.blocked === 'consent') return fail('CONSENT', 'YouTube is showing a cookie consent page. Open youtube.com in Chrome, make a choice, then try again.');
    if (got.blocked === 'bot_check') return fail('BOT_CHECK', 'YouTube asked to confirm you are not a bot. Open the video in Chrome, confirm it yourself, then try again.');
    if (got.timeout) return fail('NOT_LOADED', 'The YouTube player did not load in time.');
    const bad = playability(got.pr);
    if (bad) return Object.assign(bad, { video: got.pr.videoDetails ? details(got.pr) : { id: o.videoId } });
    const renderer = got.pr.captions && got.pr.captions.playerCaptionsTracklistRenderer;
    const video = details(got.pr);
    return {
      status: 'ok',
      readerVersion: VERSION,
      video,
      tracks: C().normalizeTracks(renderer).map((t) => ({ lang: t.lang, name: t.name, auto: t.auto, translatable: t.translatable })),
      translations: C().normalizeTranslations(renderer),
      chapters: chapters(video.id, video.description),
      _got: got,
      _renderer: renderer,
    };
  }

  async function transcript(opts) {
    const o = opts || {};
    const base = await info(o);
    if (base.status !== 'ok') {
      delete base._got;
      return base;
    }
    const { p } = base._got;
    const tracks = C().normalizeTracks(base._renderer);
    delete base._got;
    delete base._renderer;
    if (o.quiet) {
      try {
        p.mute();
        p.pauseVideo();
      } catch (e) {
        /* fine */
      }
    }
    let pick;
    try {
      pick = C().chooseTrack(tracks, { language: o.language || 'auto', translateTo: o.translateTo || null, allowAuto: o.allowAuto !== false });
    } catch (e) {
      return Object.assign(fail(e.code || 'NO_CAPTIONS', e.message), { video: base.video, tracks: base.tracks });
    }
    let segments = [];
    let method = 'player';
    let why = '';
    try {
      const r = await viaPlayer(p, base.video.id, pick.track, pick.translateTo);
      segments = r.segments || [];
      why = r.why || (r.http && r.http !== 200 ? `HTTP ${r.http}` : '');
    } catch (e) {
      why = e.message;
    }
    let note = pick.note;
    let track = { lang: pick.track.lang, name: pick.track.name, auto: pick.track.auto, translatedTo: pick.translateTo || null };
    if (!segments.length) {
      method = 'panel';
      try {
        segments = await viaPanel();
      } catch (e) {
        segments = [];
      }
      if (segments.length) {
        // The panel shows YouTube's default captions for the video.
        const def = C().chooseTrack(tracks, { language: 'auto' }).track;
        const askedOther = pick.translateTo || (pick.track && def && pick.track.lang !== def.lang);
        track = { lang: def.lang, name: def.name, auto: def.auto, translatedTo: null };
        note = askedOther
          ? `YouTube only hands over other languages and translations while the video can play, so this is the video's own ${def.name} transcript. Open the video, then use the side panel's language menu to get another language.`
          : null;
      }
    }
    if (!segments.length) {
      return Object.assign(fail('EMPTY', `YouTube lists captions for this video but would not hand them over right now${why ? ` (${why})` : ''}. Try again in a moment.`), { video: base.video, tracks: base.tracks });
    }
    return {
      status: 'ok',
      readerVersion: VERSION,
      method,
      video: base.video,
      track: Object.assign(track, { note: note || null }),
      tracks: base.tracks,
      translations: base.translations,
      chapters: base.chapters,
      segments,
      source: 'page',
      fetchedAt: Date.now(),
    };
  }

  // ---------- Lists: playlists, channels, search results ----------

  function videoFrom(o) {
    const T = C().textOf;
    if (o.videoRenderer || o.gridVideoRenderer || o.compactVideoRenderer) {
      const v = o.videoRenderer || o.gridVideoRenderer || o.compactVideoRenderer;
      return { id: v.videoId, title: T(v.title), channel: T(v.ownerText || v.shortBylineText || v.longBylineText), duration: T(v.lengthText), views: T(v.viewCountText || v.shortViewCountText), published: T(v.publishedTimeText) };
    }
    if (o.playlistVideoRenderer) {
      const v = o.playlistVideoRenderer;
      const infoRuns = T(v.videoInfo);
      return { id: v.videoId, title: T(v.title), channel: T(v.shortBylineText), duration: T(v.lengthText), views: infoRuns.split('•')[0] ? infoRuns.split('•')[0].trim() : '', published: infoRuns.split('•')[1] ? infoRuns.split('•')[1].trim() : '' };
    }
    if (o.lockupViewModel && o.lockupViewModel.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
      const lk = o.lockupViewModel;
      const md = (lk.metadata && lk.metadata.lockupMetadataViewModel) || {};
      const rows = ((md.metadata && md.metadata.contentMetadataViewModel && md.metadata.contentMetadataViewModel.metadataRows) || []).map((r) => (r.metadataParts || []).map((x) => T(x.text)).filter(Boolean));
      const flat = rows.flat();
      const dur = (JSON.stringify(lk.contentImage || {}).match(/"text":"((?:\d+:)?\d+:\d{2})"/) || [])[1] || '';
      const isCount = (x) => /view|watching/i.test(x) || /^[\d.,]+\s?[KMB]?$/i.test(x);
      const views = flat.find(isCount) || '';
      return { id: lk.contentId, title: T(md.title), channel: rows.length > 1 && rows[0] ? rows[0][0] : '', duration: dur, views: /^[\d.,]+\s?[KMB]?$/i.test(views) ? `${views} views` : views, published: flat.find((x) => /ago|streamed|premiered|\d{4}/i.test(x) && !isCount(x)) || '' };
    }
    if (o.reelItemRenderer) {
      const v = o.reelItemRenderer;
      return { id: v.videoId, title: T(v.headline), channel: '', duration: 'Short', views: T(v.viewCountText), published: '' };
    }
    if (o.shortsLockupViewModel) {
      const v = o.shortsLockupViewModel;
      const id = (JSON.stringify(v.onTap || {}).match(/"videoId":"([A-Za-z0-9_-]{11})"/) || [])[1];
      return id ? { id, title: (v.overlayMetadata && T(v.overlayMetadata.primaryText)) || '', channel: '', duration: 'Short', views: (v.overlayMetadata && T(v.overlayMetadata.secondaryText)) || '', published: '' } : null;
    }
    return null;
  }

  /** Videos and the "load more" token in any part of YouTube's page data. */
  function harvest(node, videos, seen) {
    let token = null;
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 80) return;
      if (o.adSlotRenderer || o.promotedSparklesWebRenderer || o.searchPyvRenderer) return;
      const v = videoFrom(o);
      if (v && v.id && /^[A-Za-z0-9_-]{11}$/.test(v.id)) {
        if (!seen.has(v.id)) {
          seen.add(v.id);
          videos.push(v);
        }
        return;
      }
      if (o.continuationItemRenderer || o.continuationItemViewModel) {
        const m = JSON.stringify(o).match(/"token":"([^"]+)"/);
        if (m) token = m[1];
        return;
      }
      for (const k in o) walk(o[k], depth + 1);
    };
    walk(node, 0);
    return token;
  }

  function pageMeta() {
    const d = root.ytInitialData || {};
    const T = C().textOf;
    const st = pageState();
    const meta = { page: st.page };
    const md = d.metadata || {};
    if (md.playlistMetadataRenderer) meta.title = md.playlistMetadataRenderer.title;
    if (md.channelMetadataRenderer) {
      meta.title = md.channelMetadataRenderer.title;
      meta.channelUrl = md.channelMetadataRenderer.vanityChannelUrl || md.channelMetadataRenderer.channelUrl;
    }
    const hdr = d.header && (d.header.pageHeaderRenderer || d.header.playlistHeaderRenderer);
    if (!meta.title && hdr) meta.title = hdr.pageTitle || T(hdr.title);
    if (st.page === 'search') meta.title = new URLSearchParams(location.search).get('search_query') || '';
    return meta;
  }

  function innertube() {
    const cfg = (root.ytcfg && (root.ytcfg.data_ || (root.ytcfg.get && { INNERTUBE_CONTEXT: root.ytcfg.get('INNERTUBE_CONTEXT') }))) || {};
    return cfg.INNERTUBE_CONTEXT;
  }

  async function more(endpoint, token) {
    const context = innertube();
    if (!context) return null;
    const r = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ context, continuation: token }),
    });
    if (!r.ok) return null;
    return r.json();
  }

  async function list(opts) {
    const o = opts || {};
    const max = Math.max(1, Math.min(Number(o.max) || 50, 1000));
    const end = Date.now() + (o.timeoutMs || 20000);
    while (!root.ytInitialData && Date.now() < end) await wait(150);
    const st = pageState();
    if (st.blocked === 'consent') return fail('CONSENT', 'YouTube is showing a cookie consent page. Open youtube.com in Chrome, make a choice, then try again.');
    if (st.blocked === 'bot_check') return fail('BOT_CHECK', 'YouTube asked to confirm you are not a bot. Open YouTube in Chrome, confirm it yourself, then try again.');
    if (!root.ytInitialData) return fail('NOT_LOADED', 'The YouTube page did not load in time.');
    let videos = [];
    let seen = new Set();
    let token = harvest(root.ytInitialData.contents || root.ytInitialData, videos, seen);
    const endpoint = st.page === 'search' ? 'search' : 'browse';
    // A channel's "Popular" or "Oldest" order: the page's own sort chip.
    if (st.page === 'channel' && (o.sort === 'popular' || o.sort === 'oldest')) {
      let chip = null;
      const findChip = (x) => {
        if (!x || typeof x !== 'object' || chip) return;
        const c = x.chipViewModel || x.chipCloudChipRenderer;
        if (c && new RegExp(o.sort, 'i').test(C().textOf(c.text) || c.text || '')) {
          const m = JSON.stringify(c).match(/"token":"([^"]+)"/);
          if (m) chip = m[1];
          return;
        }
        for (const k in x) findChip(x[k]);
      };
      findChip(root.ytInitialData);
      if (chip) {
        const j = await more('browse', chip).catch(() => null);
        if (j) {
          videos = [];
          seen = new Set();
          token = harvest(j.onResponseReceivedActions || j.onResponseReceivedCommands || j.onResponseReceivedEndpoints || j, videos, seen);
        }
      }
    }
    let rounds = 0;
    while (token && videos.length < max && rounds < 60) {
      rounds++;
      let j = null;
      try {
        j = await more(endpoint, token);
      } catch (e) {
        j = null;
      }
      if (!j) break;
      const before = videos.length;
      token = harvest(j.onResponseReceivedCommands || j.onResponseReceivedActions || j.onResponseReceivedEndpoints || j, videos, seen);
      if (videos.length === before && !token) break;
    }
    return Object.assign({ status: 'ok', readerVersion: VERSION, videos: videos.slice(0, max).map((v, i) => Object.assign({ position: i + 1 }, v)), more: !!token || videos.length > max }, pageMeta());
  }

  // ---------- Comments ----------

  async function comments(opts) {
    const o = opts || {};
    const max = Math.max(1, Math.min(Number(o.max) || 50, 500));
    const got = await player(o.videoId, o.timeoutMs);
    if (got.blocked) return fail(got.blocked === 'consent' ? 'CONSENT' : 'BOT_CHECK', 'YouTube is blocking this page right now. Open it in Chrome, deal with the prompt, then try again.');
    const data = root.ytInitialData;
    if (!data) return fail('NOT_LOADED', 'The YouTube page did not load in time.');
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
    if (!token) return Object.assign({ status: 'ok', readerVersion: VERSION, comments: [], note: 'Comments are turned off or not available for this video.' });
    const out = [];
    let first = true;
    let rounds = 0;
    while (token && out.length < max && rounds < 30) {
      rounds++;
      const j = await more('next', token);
      if (!j) break;
      token = null;
      // The first answer carries the "Top / Newest" menu; switch to Newest when asked.
      if (first && o.sort === 'newest') {
        first = false;
        let items = null;
        const find = (x) => {
          if (!x || typeof x !== 'object' || items) return;
          if (x.sortFilterSubMenuRenderer) {
            items = x.sortFilterSubMenuRenderer.subMenuItems || [];
            return;
          }
          for (const k in x) find(x[k]);
        };
        find(j);
        const newest = items && (items.find((i) => /newest/i.test(i.title || '')) || items[1]);
        const nt = newest && newest.serviceEndpoint && newest.serviceEndpoint.continuationCommand && newest.serviceEndpoint.continuationCommand.token;
        if (nt) {
          token = nt;
          continue;
        }
      }
      first = false;
      const payloads = ((j.frameworkUpdates && j.frameworkUpdates.entityBatchUpdate && j.frameworkUpdates.entityBatchUpdate.mutations) || [])
        .map((x) => x.payload && x.payload.commentEntityPayload)
        .filter(Boolean);
      for (const c of payloads) {
        if (out.length >= max) break;
        const props = c.properties || {};
        if (props.replyLevel) continue;
        out.push({
          author: (c.author && c.author.displayName) || '',
          text: (props.content && props.content.content) || '',
          likes: (c.toolbar && (c.toolbar.likeCountNotliked || c.toolbar.likeCountA11y)) || '0',
          replies: (c.toolbar && c.toolbar.replyCount) || '0',
          published: props.publishedTime || '',
          pinned: !!(c.properties && c.properties.isPinned),
        });
      }
      const items = (j.onResponseReceivedEndpoints || []).flatMap((e) => (e.reloadContinuationItemsCommand || e.appendContinuationItemsAction || {}).continuationItems || []);
      const last = items[items.length - 1];
      if (last && last.continuationItemRenderer) {
        const m = JSON.stringify(last).match(/"token":"([^"]+)"/);
        token = m ? m[1] : null;
      }
    }
    return { status: 'ok', readerVersion: VERSION, comments: out.slice(0, max), sort: o.sort === 'newest' ? 'newest' : 'top' };
  }

  async function infoPublic(opts) {
    const r = await info(opts);
    delete r._got;
    delete r._renderer;
    return r;
  }

  root.ssjYtState = pageState;
  root.ssjYtInfo = infoPublic;
  root.ssjYtTranscript = transcript;
  root.ssjYtList = list;
  root.ssjYtComments = comments;
  root.ssjYtReaderVersion = VERSION;
  root.__ssjYtTest = { chaptersFromDescription, videoFrom, harvest, captionUrl, clockToSeconds };
})(typeof window !== 'undefined' ? window : this);
