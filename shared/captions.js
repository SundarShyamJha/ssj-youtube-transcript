// SSJ YouTube Transcript: caption tracks and caption files.
// Shared by the connector (Node), the extension and the page reader. No dependencies.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SSJCaptions = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  class CaptionError extends Error {
    constructor(message, code) {
      super(message);
      this.name = 'CaptionError';
      this.code = code || 'ERROR';
    }
  }

  const textOf = (node) => {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (node.simpleText) return node.simpleText;
    if (Array.isArray(node.runs)) return node.runs.map((r) => r.text).join('');
    if (node.content) return node.content;
    return '';
  };

  /** YouTube's captionTracks -> our tracks. */
  function normalizeTracks(renderer) {
    const tracks = (renderer && renderer.captionTracks) || [];
    return tracks.map((t) => ({
      lang: t.languageCode,
      name: textOf(t.name) || t.languageCode,
      auto: t.kind === 'asr',
      translatable: t.isTranslatable !== false,
      baseUrl: t.baseUrl || '',
      vssId: t.vssId || '',
    }));
  }

  function normalizeTranslations(renderer) {
    return ((renderer && renderer.translationLanguages) || []).map((l) => ({ lang: l.languageCode, name: textOf(l.languageName) || l.languageCode }));
  }

  function langMatches(code, wanted) {
    if (!code || !wanted) return false;
    const a = String(code).toLowerCase();
    const b = String(wanted).toLowerCase();
    return a === b || a.split('-')[0] === b.split('-')[0];
  }

  const NO_CAPTIONS =
    'This video has no captions (neither uploaded by the creator nor auto-generated), so there is no transcript to read. Live streams that are still running and very new uploads often have none yet.';

  /**
   * Picks the caption track.
   * language "auto" (or empty) = the creator's own captions, else the video's own language.
   * Otherwise: that language (creator's captions first, then auto-generated); if the video has
   * none, the best track instead, with a note. translateTo = YouTube's machine translation.
   */
  function chooseTrack(tracks, { language = 'auto', translateTo = null, allowAuto = true } = {}) {
    const pool = allowAuto ? tracks : tracks.filter((t) => !t.auto);
    if (!pool.length) {
      if (tracks.length && !allowAuto) throw new CaptionError('This video only has auto-generated captions. Allow auto-generated captions to use them.', 'NO_MANUAL');
      throw new CaptionError(NO_CAPTIONS, 'NO_CAPTIONS');
    }
    const manualFirst = (list) => [...list].sort((a, b) => Number(a.auto) - Number(b.auto));
    const lang = !language || language === 'auto' ? null : language;

    if (translateTo) {
      const direct = manualFirst(pool.filter((t) => langMatches(t.lang, translateTo)));
      if (direct.length) return { track: direct[0], translateTo: null, note: null };
      const base = manualFirst(pool.filter((t) => t.translatable))[0];
      if (!base) throw new CaptionError("YouTube can't translate this video's captions.", 'NO_TRANSLATION');
      return { track: base, translateTo, note: `Machine-translated by YouTube from ${base.name} into "${translateTo}".` };
    }
    if (lang) {
      const exact = manualFirst(pool.filter((t) => langMatches(t.lang, lang)));
      if (exact.length) return { track: exact[0], translateTo: null, note: null };
      const fallback = manualFirst(pool)[0];
      return { track: fallback, translateTo: null, note: `No "${lang}" captions on this video, so this is the ${fallback.name} transcript. Ask for a translation into "${lang}" to get YouTube's machine translation.` };
    }
    // Auto: the creator's captions if there are any, else the auto-generated ones (the video's own language).
    return { track: manualFirst(pool)[0], translateTo: null, note: null };
  }

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function decodeEntities(s) {
    let out = String(s);
    for (let i = 0; i < 3; i++) {
      const next = out.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
        if (e[0] === '#') {
          const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
          return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
        }
        const v = ENTITIES[e.toLowerCase()];
        return v !== undefined ? v : m;
      });
      if (next === out) break;
      out = next;
    }
    return out;
  }

  function cleanText(s) {
    return decodeEntities(String(s).replace(/<[^>]+>/g, ''))
      .replace(/[​‎‏﻿]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** YouTube's json3 caption file (object or text) -> [{ start, dur, text }] in seconds. */
  function parseJson3(body) {
    const data = typeof body === 'string' ? JSON.parse(body) : body;
    const out = [];
    for (const ev of (data && data.events) || []) {
      if (!ev.segs) continue;
      const text = cleanText(ev.segs.map((s) => s.utf8 || '').join(''));
      if (!text) continue;
      out.push({ start: (ev.tStartMs || 0) / 1000, dur: (ev.dDurationMs || 0) / 1000, text });
    }
    return tidySegments(out);
  }

  /** YouTube's XML caption files (format 1 or 3) -> segments. */
  function parseXml(body) {
    const out = [];
    const attr = (attrs, name) => {
      const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
      return m ? parseFloat(m[1]) : 0;
    };
    let m;
    const re1 = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
    while ((m = re1.exec(body))) {
      const text = cleanText(m[2]);
      if (text) out.push({ start: attr(m[1], 'start'), dur: attr(m[1], 'dur'), text });
    }
    if (!out.length) {
      const re3 = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
      while ((m = re3.exec(body))) {
        const text = cleanText(m[2]);
        if (text) out.push({ start: attr(m[1], 't') / 1000, dur: attr(m[1], 'd') / 1000, text });
      }
    }
    return tidySegments(out);
  }

  /** Sorted by time, exact repeats removed (auto captions sometimes repeat a line). */
  function tidySegments(segs) {
    const sorted = segs.filter((s) => s && s.text && Number.isFinite(s.start)).sort((a, b) => a.start - b.start);
    const out = [];
    for (const s of sorted) {
      const prev = out[out.length - 1];
      if (prev && prev.text === s.text && Math.abs(prev.start - s.start) < 0.05) continue;
      out.push({ start: Math.round(s.start * 1000) / 1000, dur: Math.max(0, Math.round((s.dur || 0) * 1000) / 1000), text: s.text });
    }
    return out;
  }

  return { CaptionError, normalizeTracks, normalizeTranslations, chooseTrack, langMatches, parseJson3, parseXml, cleanText, decodeEntities, tidySegments, textOf, NO_CAPTIONS };
});
