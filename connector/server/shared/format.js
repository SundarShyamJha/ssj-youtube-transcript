// SSJ YouTube Transcript: turning a transcript into text people use.
// Shared by the connector (Node) and the extension. No dependencies.
//
// A transcript object (the same everywhere):
//   { video: { id, title, channel, channelUrl, lengthSeconds, views, published, ... },
//     track: { lang, name, auto, translatedTo, note }, tracks, translations,
//     chapters: [{ start, title }], segments: [{ start, dur, text }], source, fetchedAt }

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SSJFormat = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');

  /** 75 -> "1:15", 3723 -> "1:02:03". */
  function clock(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
  }

  /** SRT time: 00:01:02,345 */
  function srtTime(seconds) {
    const ms = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return `${pad(h)}:${pad(m)}:${pad(s)},${String(ms % 1000).padStart(3, '0')}`;
  }

  const link = (id, seconds) => `https://youtu.be/${id}${seconds >= 1 ? `?t=${Math.floor(seconds)}` : ''}`;
  const watch = (id) => `https://www.youtube.com/watch?v=${id}`;

  const words = (text) => (String(text).match(/\S+/g) || []).length;
  function wordCount(t) {
    return (t.segments || []).reduce((n, s) => n + words(s.text), 0);
  }
  /** About 200 words a minute. */
  const readMinutes = (n) => Math.max(1, Math.round(n / 200));

  const ENDS = /[.?!…]["')\]]?$/;

  /**
   * Segments -> paragraphs [{ start, text, chapter }]. A new paragraph starts at each chapter,
   * after a sentence once about 40 seconds have passed, and always after 80 seconds.
   */
  function paragraphs(t, { gap = 40, max = 80 } = {}) {
    const segs = t.segments || [];
    const chapters = (t.chapters || []).slice().sort((a, b) => a.start - b.start);
    const chapterAt = (sec) => {
      let c = null;
      for (const ch of chapters) if (ch.start <= sec + 0.5) c = ch;
      return c;
    };
    const out = [];
    let cur = null;
    for (const s of segs) {
      const ch = chapterAt(s.start);
      const newChapter = cur && ch && cur.chapter !== ch;
      const long = cur && s.start - cur.start >= gap && ENDS.test(cur.parts[cur.parts.length - 1]);
      const tooLong = cur && s.start - cur.start >= max;
      if (!cur || newChapter || long || tooLong) {
        if (cur) out.push(cur);
        cur = { start: s.start, parts: [], chapter: ch };
      }
      cur.parts.push(s.text);
    }
    if (cur) out.push(cur);
    return out.map((p) => ({ start: p.start, text: p.parts.join(' ').replace(/\s+/g, ' ').trim(), chapter: p.chapter ? p.chapter.title : null }));
  }

  /** Only the part between two times (seconds). */
  function sliceRange(t, from, to) {
    const a = Number.isFinite(from) ? from : 0;
    const b = Number.isFinite(to) ? to : Infinity;
    return Object.assign({}, t, {
      segments: (t.segments || []).filter((s) => s.start >= a - 0.5 && s.start < b),
      chapters: (t.chapters || []).filter((c) => c.start >= a - 0.5 && c.start < b),
      range: { from: a, to: b },
    });
  }

  function trackLabel(t) {
    const tr = t.track || {};
    if (tr.translatedTo) return `${tr.name || tr.lang}, machine-translated by YouTube into "${tr.translatedTo}"`;
    return `${tr.name || tr.lang || 'unknown'}${tr.auto && !/auto/i.test(tr.name || '') ? ' (auto-generated)' : ''}`;
  }

  function niceDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toISOString().slice(0, 10);
  }

  const num = (n) => (Number.isFinite(Number(n)) && n !== null && n !== '' ? Number(n).toLocaleString('en-US') : '');

  /** Header lines shared by every format. */
  function facts(t) {
    const v = t.video || {};
    const n = wordCount(t);
    const rows = [
      ['Channel', v.channel || ''],
      ['Video', watch(v.id)],
      ['Length', v.lengthSeconds ? clock(v.lengthSeconds) : ''],
      ['Published', niceDate(v.published)],
      ['Views', num(v.views)],
      ['Transcript', trackLabel(t)],
      ['Words', n ? `${num(n)} (about ${readMinutes(n)} min to read)` : ''],
    ];
    if (t.range && (t.range.from > 0 || Number.isFinite(t.range.to))) rows.push(['Part', `${clock(t.range.from)} to ${Number.isFinite(t.range.to) ? clock(t.range.to) : 'the end'}`]);
    if (t.track && t.track.note) rows.push(['Note', t.track.note]);
    return rows.filter((r) => r[1]);
  }

  /**
   * Markdown: title, facts, chapters with links, then the transcript in paragraphs with a
   * timestamp link on each (and a heading per chapter).
   */
  function toMarkdown(t, { timestamps = true } = {}) {
    const v = t.video || {};
    const lines = [`# ${v.title || 'YouTube video'}`, ''];
    for (const [k, val] of facts(t)) {
      if (k === 'Channel' && v.channelUrl) lines.push(`- **${k}:** [${val}](${v.channelUrl})`);
      else lines.push(`- **${k}:** ${val}`);
    }
    lines.push(`- **Saved with:** SSJ YouTube Transcript, ${new Date(t.fetchedAt || Date.now()).toISOString().slice(0, 10)}`);
    const chapters = t.chapters || [];
    if (chapters.length) {
      lines.push('', '## Chapters', '');
      for (const c of chapters) lines.push(`- [${clock(c.start)}](${link(v.id, c.start)}) ${c.title}`);
    }
    lines.push('', '## Transcript', '');
    let lastChapter = null;
    for (const p of paragraphs(t)) {
      if (chapters.length && p.chapter && p.chapter !== lastChapter) {
        lines.push(`### ${p.chapter}`, '');
        lastChapter = p.chapter;
      }
      lines.push(timestamps ? `**[${clock(p.start)}](${link(v.id, p.start)})** ${p.text}` : p.text, '');
    }
    return `${lines.join('\n').trim()}\n`;
  }

  /** Plain text: title, facts, then paragraphs ([m:ss] in front of each when timestamps are on). */
  function toText(t, { timestamps = true, header = true } = {}) {
    const v = t.video || {};
    const lines = [];
    if (header) {
      lines.push(v.title || 'YouTube video');
      for (const [k, val] of facts(t)) lines.push(`${k}: ${val}`);
      if ((t.chapters || []).length) {
        lines.push('', 'Chapters:');
        for (const c of t.chapters) lines.push(`${clock(c.start)} ${c.title}`);
      }
      lines.push('', '--- Transcript ---', '');
    }
    let lastChapter = null;
    for (const p of paragraphs(t)) {
      if ((t.chapters || []).length && p.chapter && p.chapter !== lastChapter) {
        lines.push(`== ${p.chapter} ==`, '');
        lastChapter = p.chapter;
      }
      lines.push(timestamps ? `[${clock(p.start)}] ${p.text}` : p.text, '');
    }
    return `${lines.join('\n').trim()}\n`;
  }

  /** One line per caption, the way YouTube shows them: "[m:ss] text". */
  function toLines(t) {
    return (t.segments || []).map((s) => `[${clock(s.start)}] ${s.text}`).join('\n');
  }

  /** SubRip subtitles. Each caption ends when the next one starts (auto captions overlap). */
  function toSrt(t) {
    const segs = t.segments || [];
    const out = [];
    segs.forEach((s, i) => {
      const next = segs[i + 1];
      let end = s.start + (s.dur || 2);
      if (next && next.start < end) end = next.start;
      if (end <= s.start) end = s.start + 0.5;
      out.push(String(i + 1), `${srtTime(s.start)} --> ${srtTime(end)}`, s.text, '');
    });
    return out.join('\n');
  }

  const FORMATS = {
    md: { ext: 'md', mime: 'text/markdown', label: 'Markdown (.md)', render: toMarkdown },
    txt: { ext: 'txt', mime: 'text/plain', label: 'Plain text (.txt)', render: toText },
    srt: { ext: 'srt', mime: 'application/x-subrip', label: 'Subtitles (.srt)', render: toSrt },
  };

  function render(t, format = 'md', opts = {}) {
    const f = FORMATS[format] || FORMATS.md;
    return f.render(t, opts);
  }

  /** A safe file name: "Title [videoId].md" (works on Windows, macOS and Linux). */
  function fileName(t, format = 'md') {
    const v = t.video || {};
    const base = String(v.title || 'YouTube transcript')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90)
      .replace(/[. ]+$/, '');
    const lang = t.track && t.track.translatedTo ? ` ${t.track.translatedTo}` : '';
    return `${base || 'YouTube transcript'} [${v.id || 'video'}${lang}].${(FORMATS[format] || FORMATS.md).ext}`;
  }

  /**
   * Splits long text into parts of at most `size` characters, at paragraph breaks where it can.
   * Every character is kept, in order.
   */
  function chunk(text, size = 40000) {
    const s = String(text);
    if (s.length <= size) return [s];
    const parts = [];
    let i = 0;
    while (i < s.length) {
      if (s.length - i <= size) {
        parts.push(s.slice(i));
        break;
      }
      let cut = s.lastIndexOf('\n\n', i + size);
      if (cut <= i + size * 0.5) cut = s.lastIndexOf('\n', i + size);
      if (cut <= i + size * 0.5) cut = s.lastIndexOf(' ', i + size);
      if (cut <= i) cut = i + size;
      parts.push(s.slice(i, cut));
      i = cut;
    }
    return parts;
  }

  /** "quote" (Channel, "Title", m:ss) link */
  function quote(t, start, text) {
    const v = t.video || {};
    const q = String(text || '').trim().replace(/^"+|"+$/g, '');
    return `"${q}" (${v.channel ? `${v.channel}, ` : ''}"${v.title || 'YouTube'}", ${clock(start)}) ${link(v.id, start)}`;
  }

  /**
   * Finds words or phrases in the transcript. Several can be given, separated by "|".
   * Returns [{ start, text, before, after, term }], one per matching caption line.
   */
  function find(t, query, { context = 1, limit = 50 } = {}) {
    const terms = String(query || '')
      .split('|')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    if (!terms.length) return [];
    const segs = t.segments || [];
    const out = [];
    // Look across neighbouring lines too, so a phrase split over two captions is found.
    for (let i = 0; i < segs.length && out.length < limit; i++) {
      const here = segs[i].text.toLowerCase();
      const joined = `${here} ${segs[i + 1] ? segs[i + 1].text.toLowerCase() : ''}`;
      const term = terms.find((x) => here.includes(x) || (joined.includes(x) && !(segs[i + 1] && segs[i + 1].text.toLowerCase().includes(x))));
      if (!term) continue;
      const before = segs.slice(Math.max(0, i - context), i).map((s) => s.text).join(' ');
      const after = segs.slice(i + 1, i + 1 + context).map((s) => s.text).join(' ');
      out.push({ start: segs[i].start, text: segs[i].text, before, after, term });
    }
    return out;
  }

  return { clock, srtTime, link, watch, wordCount, readMinutes, paragraphs, sliceRange, trackLabel, facts, toMarkdown, toText, toLines, toSrt, render, fileName, chunk, quote, find, FORMATS, words };
});
