// SSJ YouTube Transcript: reading YouTube links.
// Shared by the connector (Node) and the extension (browser). No dependencies.
//
// Turns whatever someone pastes (watch links, youtu.be, Shorts, live, embed, playlists,
// channels, bare IDs, a whole block of text with links in it) into clean items.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SSJLinks = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const LIST_RE = /^(PL|UU|LL|FL|OL|RD|UL|PU)[A-Za-z0-9_-]{10,}$/;
  const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
  const YT_HOST = /^(?:www\.|m\.|music\.)?(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i;

  class LinkError extends Error {
    constructor(message) {
      super(message);
      this.name = 'LinkError';
      this.code = 'BAD_INPUT';
    }
  }

  function toUrl(raw) {
    try {
      return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch (e) {
      return null;
    }
  }

  /**
   * One pasted thing -> { type: 'video' | 'playlist' | 'channel', ... } or null.
   * A watch link that is also in a playlist counts as the video (the playlist id is kept).
   */
  function parse(input) {
    const raw = String(input || '').trim().replace(/^<|>$/g, '');
    if (!raw) return null;
    if (ID_RE.test(raw)) return { type: 'video', id: raw, raw };
    if (LIST_RE.test(raw)) return { type: 'playlist', id: raw, raw };
    if (CHANNEL_ID_RE.test(raw)) return { type: 'channel', channelId: raw, path: `/channel/${raw}`, raw };
    if (/^@[\w.-]{2,}$/.test(raw)) return { type: 'channel', handle: raw, path: `/${raw}`, raw };
    const url = toUrl(raw);
    if (!url || !YT_HOST.test(url.hostname)) return null;
    const host = url.hostname.replace(/^(www|m|music)\./i, '').toLowerCase();
    const parts = url.pathname.split('/').filter(Boolean);
    const t = startSeconds(url.searchParams.get('t') || url.searchParams.get('start'));
    if (host === 'youtu.be') {
      if (parts[0] && ID_RE.test(parts[0])) return { type: 'video', id: parts[0], start: t, raw };
      return null;
    }
    const v = url.searchParams.get('v');
    if (v && ID_RE.test(v)) return { type: 'video', id: v, start: t, list: url.searchParams.get('list') || null, raw };
    const i = parts.findIndex((p) => ['shorts', 'embed', 'live', 'v', 'e'].includes(p));
    if (i >= 0 && parts[i + 1] && ID_RE.test(parts[i + 1])) return { type: 'video', id: parts[i + 1], start: t, raw };
    const list = url.searchParams.get('list');
    if (list && /^[A-Za-z0-9_-]{12,}$/.test(list)) return { type: 'playlist', id: list, raw };
    if (parts[0] && /^@[\w.-]{2,}$/.test(parts[0])) return { type: 'channel', handle: parts[0], path: `/${parts[0]}`, raw };
    if (parts[0] === 'channel' && parts[1] && CHANNEL_ID_RE.test(parts[1])) return { type: 'channel', channelId: parts[1], path: `/channel/${parts[1]}`, raw };
    if ((parts[0] === 'c' || parts[0] === 'user') && parts[1]) return { type: 'channel', path: `/${parts[0]}/${parts[1]}`, raw };
    return null;
  }

  /** "1h2m3s", "75", "1:15" -> seconds, or null. */
  function startSeconds(t) {
    if (!t) return null;
    const s = String(t).trim();
    if (/^\d+$/.test(s)) return Number(s);
    const hms = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i);
    if (hms && (hms[1] || hms[2] || hms[3])) return Number(hms[1] || 0) * 3600 + Number(hms[2] || 0) * 60 + Number(hms[3] || 0);
    return clockToSeconds(s);
  }

  /** "1:02:03" or "12:30" -> seconds, or null. */
  function clockToSeconds(s) {
    const m = String(s || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }

  /**
   * A block of pasted text (or a list) -> { items, ignored }. Items keep their order and
   * repeats are dropped. Anything that is not a YouTube link is listed in "ignored".
   */
  function splitLinks(text) {
    const pieces = Array.isArray(text) ? text : String(text || '').split(/[\s,;|]+/);
    const items = [];
    const ignored = [];
    const seen = new Set();
    for (const piece of pieces) {
      const p = String(piece || '').trim().replace(/^[("'[]+|[)"'\].]+$/g, '');
      if (!p) continue;
      const item = parse(p);
      if (!item) {
        ignored.push(p);
        continue;
      }
      const key = item.type === 'video' ? `v:${item.id}` : item.type === 'playlist' ? `p:${item.id}` : `c:${(item.path || '').toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    return { items, ignored };
  }

  function videoId(input) {
    const item = parse(input);
    if (item && item.type === 'video') return item.id;
    throw new LinkError(`Could not find a YouTube video in "${String(input || '').slice(0, 120)}". Give a video link (watch, youtu.be, Shorts, live or embed) or an 11-character video ID.`);
  }

  function playlistId(input) {
    const item = parse(input);
    if (item && item.type === 'playlist') return item.id;
    if (item && item.type === 'video' && item.list) return item.list;
    throw new LinkError(`Could not find a YouTube playlist in "${String(input || '').slice(0, 120)}". Give a playlist link (anything with list=...) or a playlist ID.`);
  }

  function channelPath(input) {
    const item = parse(input);
    if (item && item.type === 'channel') return item.path;
    throw new LinkError(`Could not find a YouTube channel in "${String(input || '').slice(0, 120)}". Give a channel link, an @handle or a channel ID (UC...).`);
  }

  const watchUrl = (id, seconds) => `https://www.youtube.com/watch?v=${id}${seconds ? `&t=${Math.floor(seconds)}s` : ''}`;
  const shortUrl = (id, seconds) => `https://youtu.be/${id}${seconds ? `?t=${Math.floor(seconds)}` : ''}`;
  const playlistUrl = (id) => `https://www.youtube.com/playlist?list=${id}`;
  const thumbUrl = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

  /** YouTube search results URL. sort: relevance | date | views. Videos only. */
  function searchUrl(query, { sort = 'relevance', country, language } = {}) {
    const sp = { relevance: 'EgIQAQ%3D%3D', date: 'CAISAhAB', views: 'CAMSAhAB' }[sort] || 'EgIQAQ%3D%3D';
    let u = `https://www.youtube.com/results?search_query=${encodeURIComponent(String(query || '').trim()).replace(/%20/g, '+')}&sp=${sp}`;
    if (country) u += `&gl=${encodeURIComponent(String(country).toUpperCase())}`;
    if (language) u += `&hl=${encodeURIComponent(language)}`;
    return u;
  }

  /** A channel's tab: videos | shorts | streams. */
  function channelUrl(path, tab = 'videos') {
    const t = ['videos', 'shorts', 'streams'].includes(tab) ? tab : 'videos';
    return `https://www.youtube.com${path}/${t}`;
  }

  return { LinkError, parse, splitLinks, videoId, playlistId, channelPath, startSeconds, clockToSeconds, watchUrl, shortUrl, playlistUrl, thumbUrl, searchUrl, channelUrl, ID_RE };
});
