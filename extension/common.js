// SSJ YouTube Transcript: helpers and views shared by the side panel and the full page.
// Everything here runs in the extension's own pages. Text from YouTube is always set with
// textContent, never as HTML.

/* global SSJFormat, SSJLinks, SSJZip, SSJIcons */
(function () {
  const F = SSJFormat;
  const L = SSJLinks;
  const ICONS = SSJIcons;
  const SETTINGS_KEY = 'ssj_settings';
  const LIB_KEY = 'ssj_library';
  const JOBS_KEY = 'ssj_jobs';
  const DEFAULT_SETTINGS = { concurrency: 3, format: 'md', timestamps: true, language: 'auto', translateTo: '', autoRead: true, showTabs: false };
  const FOLDER = 'SSJ YouTube Transcripts';

  const LANGS = [
    ['en', 'English'], ['hi', 'Hindi'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['fr', 'French'], ['de', 'German'],
    ['it', 'Italian'], ['nl', 'Dutch'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh-Hans', 'Chinese (Simplified)'],
    ['zh-Hant', 'Chinese (Traditional)'], ['ar', 'Arabic'], ['ru', 'Russian'], ['id', 'Indonesian'], ['tr', 'Turkish'],
    ['bn', 'Bengali'], ['ur', 'Urdu'], ['ta', 'Tamil'], ['te', 'Telugu'], ['mr', 'Marathi'], ['vi', 'Vietnamese'], ['pl', 'Polish'],
  ];

  // ---------- Small DOM helpers ----------

  /** h('div', { class: 'x', text: 'y', onclick }, child, ...) */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'icon') el.appendChild(icon(v));
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    return el;
  }

  /** An icon from our own fixed set (static SVG, never page text). */
  function icon(name) {
    const s = document.createElement('span');
    s.className = 'ico';
    s.innerHTML = ICONS[name] || '';
    return s;
  }

  function fillIcons(root) {
    for (const el of (root || document).querySelectorAll('[data-icon]')) {
      if (el.dataset.filled) continue;
      el.dataset.filled = '1';
      el.innerHTML = ICONS[el.dataset.icon] || '';
    }
  }

  function btn(label, iconName, onclick, cls, title) {
    return h('button', { class: `btn btn-sm ${cls || ''}`.trim(), type: 'button', onclick, title: title || undefined }, iconName ? icon(iconName) : null, label ? h('span', { text: label }) : null);
  }

  function mini(iconName, title, onclick, cls) {
    return h('button', { class: `mini-btn ${cls || ''}`.trim(), type: 'button', title, 'aria-label': title, onclick }, icon(iconName));
  }

  let toastTimer = null;
  function toast(text) {
    let el = document.getElementById('toast');
    if (!el) {
      el = h('div', { class: 'toast', id: 'toast', role: 'status' });
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  /** Flashes a button green for a moment after it did its job. */
  function flash(b) {
    if (!b) return;
    b.classList.add('done');
    setTimeout(() => b.classList.remove('done'), 1200);
  }

  const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // ---------- Talking to the background worker and storage ----------

  async function send(type, data) {
    try {
      const r = await chrome.runtime.sendMessage(Object.assign({ type }, data || {}));
      return r === undefined ? { status: 'error', message: 'No answer from the extension.' } : r;
    } catch (e) {
      return { status: 'error', code: 'ERROR', message: String((e && e.message) || e) };
    }
  }

  async function getSettings() {
    const got = await chrome.storage.local.get(SETTINGS_KEY);
    return Object.assign({}, DEFAULT_SETTINGS, got[SETTINGS_KEY] || {});
  }

  async function saveSettings(change) {
    const s = Object.assign(await getSettings(), change);
    await chrome.storage.local.set({ [SETTINGS_KEY]: s });
    return s;
  }

  async function getTranscript(key) {
    if (!key) return null;
    const got = await chrome.storage.local.get(key);
    return got[key] || null;
  }

  async function library() {
    const got = await chrome.storage.local.get(LIB_KEY);
    return Array.isArray(got[LIB_KEY]) ? got[LIB_KEY] : [];
  }

  async function jobs() {
    const got = await chrome.storage.local.get(JOBS_KEY);
    return Array.isArray(got[JOBS_KEY]) ? got[JOBS_KEY] : [];
  }

  /** Calls fn when any of the storage keys change. */
  function onStore(keys, fn) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && keys.some((k) => k in changes)) fn(changes);
    });
  }

  async function bridgeStatus() {
    try {
      const got = await chrome.storage.session.get('ssj_bridge');
      return got.ssj_bridge || { connected: false };
    } catch (e) {
      return { connected: false };
    }
  }

  function paintStatus(el, b) {
    if (!el) return;
    el.classList.toggle('on', !!b.connected);
    const t = el.querySelector('.status-text');
    if (t) t.textContent = b.connected ? 'Linked to Claude' : 'Standalone';
    el.title = b.connected
      ? 'The SSJ YouTube Transcript connector in Claude is linked. Claude can read videos here, and this extension can ask the connector for help.'
      : 'Works on its own. Add the SSJ YouTube Transcript connector to Claude Desktop to let Claude read transcripts here too.';
  }

  function watchStatus(el) {
    const paint = async () => paintStatus(el, await bridgeStatus());
    paint();
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'session' && c.ssj_bridge) paint();
    });
  }

  // ---------- Copying and downloading ----------

  async function copyText(plain, html) {
    try {
      if (html && window.ClipboardItem) {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([plain], { type: 'text/plain' }),
            'text/html': new Blob([html], { type: 'text/html' }),
          }),
        ]);
      } else await navigator.clipboard.writeText(plain);
      return true;
    } catch (e) {
      // Fallback for pages without clipboard focus.
      const ta = h('textarea', { style: 'position:fixed;left:-9999px;top:0' });
      ta.value = plain;
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (err) {
        ok = false;
      }
      ta.remove();
      return ok;
    }
  }

  /** Saves a file into Downloads/SSJ YouTube Transcripts/. */
  async function download(data, name, mime) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: `${mime || 'text/plain'};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    try {
      await chrome.downloads.download({ url, filename: `${FOLDER}/${name}`, conflictAction: 'uniquify', saveAs: false });
      return true;
    } catch (e) {
      // Some names are refused on some systems; fall back to a plain one.
      try {
        await chrome.downloads.download({ url, filename: `${FOLDER}/transcript-${Date.now()}.${(name.split('.').pop() || 'txt').slice(0, 4)}`, conflictAction: 'uniquify', saveAs: false });
        return true;
      } catch (err) {
        return false;
      }
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  }

  /** Rich (HTML) version for pasting into Google Docs, Word or Notion: headings and timestamp links. */
  function toHtml(t, { timestamps = true } = {}) {
    const v = t.video || {};
    const out = [`<h1>${esc(v.title || 'YouTube video')}</h1>`];
    const facts = F.facts(t).map(([k, val]) => {
      if (k === 'Video') return `<b>${esc(k)}:</b> <a href="${esc(val)}">${esc(val)}</a>`;
      if (k === 'Channel' && v.channelUrl) return `<b>${esc(k)}:</b> <a href="${esc(v.channelUrl)}">${esc(val)}</a>`;
      return `<b>${esc(k)}:</b> ${esc(val)}`;
    });
    out.push(`<p>${facts.join('<br>')}</p>`);
    const chapters = t.chapters || [];
    if (chapters.length) {
      out.push('<h2>Chapters</h2><ul>');
      for (const c of chapters) out.push(`<li><a href="${esc(F.link(v.id, c.start))}">${esc(F.clock(c.start))}</a> ${esc(c.title)}</li>`);
      out.push('</ul>');
    }
    out.push('<h2>Transcript</h2>');
    let last = null;
    for (const p of F.paragraphs(t)) {
      if (chapters.length && p.chapter && p.chapter !== last) {
        out.push(`<h3>${esc(p.chapter)}</h3>`);
        last = p.chapter;
      }
      out.push(timestamps ? `<p><b><a href="${esc(F.link(v.id, p.start))}">${esc(F.clock(p.start))}</a></b> ${esc(p.text)}</p>` : `<p>${esc(p.text)}</p>`);
    }
    return out.join('\n');
  }

  async function copyTranscript(t, timestamps) {
    return copyText(F.toText(t, { timestamps }), toHtml(t, { timestamps }));
  }

  /** "quote" (Channel, "Title", 12:34) link, with the time linked in the rich version. */
  async function copyQuote(t, start, text) {
    const v = t.video || {};
    const q = String(text || '').trim().replace(/\s+/g, ' ').replace(/^"+|"+$/g, '');
    const url = F.link(v.id, start);
    const html = `"${esc(q)}" (${v.channel ? `${esc(v.channel)}, ` : ''}<a href="${esc(url)}">"${esc(v.title || 'YouTube')}", ${esc(F.clock(start))}</a>)`;
    return copyText(F.quote(t, start, q), html);
  }

  async function downloadTranscript(t, format, timestamps) {
    const f = F.FORMATS[format] || F.FORMATS.md;
    return download(F.render(t, format, { timestamps }), F.fileName(t, format), f.mime);
  }

  /** Several transcripts: one .zip with a file each, or one long Markdown file. */
  async function downloadMany(list, how, format, timestamps, title) {
    if (!list.length) return false;
    const stamp = new Date().toISOString().slice(0, 10);
    const base = String(title || 'SSJ transcripts').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'SSJ transcripts';
    if (how === 'one') {
      const parts = list.map((t) => F.toMarkdown(t, { timestamps }));
      const index = ['# ' + base, '', `${list.length} transcript(s), saved ${stamp} with SSJ YouTube Transcript.`, '', ...list.map((t, i) => `${i + 1}. ${t.video.title} (${t.video.channel || 'YouTube'}) ${F.watch(t.video.id)}`), ''];
      return download([index.join('\n'), ...parts].join('\n\n---\n\n'), `${base} ${stamp}.md`, 'text/markdown');
    }
    const files = list.map((t) => ({ name: F.fileName(t, format), data: F.render(t, format, { timestamps }) }));
    const zip = SSJZip.makeZip(files);
    return download(new Blob([zip], { type: 'application/zip' }), `${base} ${stamp}.zip`, 'application/zip');
  }

  async function copyMany(list, timestamps) {
    const plain = list.map((t) => F.toText(t, { timestamps })).join('\n\n==========\n\n');
    const html = list.map((t) => toHtml(t, { timestamps })).join('<hr>');
    return copyText(plain, html);
  }

  // ---------- Formatting bits ----------

  function when(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const today = new Date();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === today.toDateString()) return `Today, ${time}`;
    return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
  }

  const num = (n) => Number(n || 0).toLocaleString('en-US');

  function metaLine(v, extra) {
    const bits = [];
    if (v.channel) bits.push(v.channel);
    if (v.lengthSeconds) bits.push(F.clock(v.lengthSeconds));
    if (extra && extra.words) bits.push(`${num(extra.words)} words`);
    if (extra && extra.lang) bits.push(extra.lang);
    return bits.join(' · ');
  }

  // ---------- The transcript reader (side panel and full page) ----------

  /**
   * Renders a transcript into `root`.
   * opts: { mode: 'panel'|'page', tabId, settings, onLanguage(choice), onExpand, onRefresh }
   * Returns { destroy, setTabId }.
   */
  function transcriptView(root, t, opts) {
    const o = opts || {};
    const settings = o.settings || DEFAULT_SETTINGS;
    let timestamps = settings.timestamps !== false;
    let tabId = o.tabId || null;
    const v = t.video || {};
    root.textContent = '';
    root.classList.add('tv');

    // Header
    const head = h('div', { class: 'tv-head' });
    const title = h('a', { class: 'tv-title', href: F.watch(v.id), target: '_blank', rel: 'noopener', text: v.title || 'YouTube video' });
    head.appendChild(title);
    const words = F.wordCount(t);
    head.appendChild(h('div', { class: 'tv-meta', text: metaLine(v, { words, lang: F.trackLabel(t) }) }));
    if (t.track && t.track.note) head.appendChild(h('div', { class: 'note', text: t.track.note }));
    root.appendChild(head);

    // Language
    if (o.onLanguage && ((t.tracks || []).length > 1 || (t.translations || []).length)) {
      const sel = h('select', { class: 'field tv-lang', 'aria-label': 'Transcript language' });
      const cur = t.track || {};
      const curVal = cur.translatedTo ? `tr:${cur.translatedTo}` : `lang:${cur.lang}`;
      const g1 = h('optgroup', { label: 'Captions on this video' });
      const seen = new Set();
      for (const tr of t.tracks || []) {
        const val = `lang:${tr.lang}`;
        if (seen.has(val + tr.auto)) continue;
        seen.add(val + tr.auto);
        g1.appendChild(h('option', { value: val, text: `${tr.name}${tr.auto && !/auto/i.test(tr.name) ? ' (auto)' : ''}` }));
      }
      sel.appendChild(g1);
      if ((t.translations || []).length) {
        const g2 = h('optgroup', { label: 'Translate with YouTube into' });
        const top = new Set(LANGS.map((x) => x[0]));
        const list = [...t.translations].sort((a, b) => Number(top.has(b.lang)) - Number(top.has(a.lang)) || a.name.localeCompare(b.name));
        for (const tr of list) g2.appendChild(h('option', { value: `tr:${tr.lang}`, text: tr.name }));
        sel.appendChild(g2);
      }
      sel.value = curVal;
      if (sel.value !== curVal) sel.selectedIndex = 0;
      sel.addEventListener('change', () => {
        const [kind, code] = sel.value.split(':');
        o.onLanguage(kind === 'tr' ? { language: 'auto', translateTo: code } : { language: code, translateTo: null });
      });
      root.appendChild(h('div', { class: 'tv-langrow' }, h('label', { class: 'small muted', text: 'Language' }), sel));
    }

    // Toolbar
    const copyBtn = btn('Copy', 'copy', async () => {
      if (await copyTranscript(t, timestamps)) {
        flash(copyBtn);
        toast('Transcript copied, with timestamp links');
      } else toast('Could not copy. Click the page once, then try again.');
    }, 'btn-primary');
    const dlWrap = h('div', { class: 'menu-wrap' });
    const dlMenu = h('div', { class: 'menu', role: 'menu', hidden: true });
    for (const [fmt, f] of Object.entries(F.FORMATS)) {
      dlMenu.appendChild(
        h('button', {
          type: 'button',
          role: 'menuitem',
          class: fmt === settings.format ? 'on' : '',
          onclick: async () => {
            dlMenu.hidden = true;
            if (await downloadTranscript(t, fmt, timestamps)) toast(`Saved to Downloads/${FOLDER}`);
            else toast('The download did not start.');
          },
        }, icon(fmt === 'srt' ? 'clock' : fmt === 'txt' ? 'text' : 'file'), h('span', { text: f.label }))
      );
    }
    const dlBtn = btn('Download', 'download', (e) => {
      e.stopPropagation();
      dlMenu.hidden = !dlMenu.hidden;
    });
    dlBtn.appendChild(icon('down'));
    dlWrap.append(dlBtn, dlMenu);
    const closeMenu = () => (dlMenu.hidden = true);
    document.addEventListener('click', closeMenu);

    const tools = h('div', { class: 'tv-tools' }, copyBtn, dlWrap);
    if (o.onExpand) tools.appendChild(mini('expand', 'Open in the full page', o.onExpand));
    if (o.onRefresh) tools.appendChild(mini('retry', 'Read again from YouTube', o.onRefresh));
    root.appendChild(tools);

    const tsToggle = h('input', { type: 'checkbox' });
    tsToggle.checked = timestamps;
    tsToggle.addEventListener('change', () => {
      timestamps = tsToggle.checked;
      root.classList.toggle('no-ts', !timestamps);
    });
    const followToggle = h('input', { type: 'checkbox' });
    followToggle.checked = true;
    const opts2 = h('div', { class: 'tv-opts' },
      h('label', { class: 'check' }, tsToggle, h('span', { text: 'Timestamps' })),
      tabId ? h('label', { class: 'check follow' }, followToggle, h('span', { text: 'Follow the video' })) : null
    );
    root.appendChild(opts2);

    // Search
    const q = h('input', { class: 'field tv-search', type: 'search', placeholder: 'Search the transcript', 'aria-label': 'Search the transcript' });
    const count = h('span', { class: 'tv-count' });
    const prev = mini('up', 'Previous match', () => step(-1));
    const next = mini('down', 'Next match', () => step(1));
    root.appendChild(h('div', { class: 'tv-searchrow' }, h('div', { class: 'search-box' }, icon('search'), q), count, prev, next));

    // Chapters
    const chapters = t.chapters || [];
    if (chapters.length) {
      const chips = h('div', { class: 'tv-chapters' });
      for (const c of chapters) chips.appendChild(h('button', { type: 'button', class: 'chap', title: c.title, onclick: () => jumpTo(c.start, true) }, h('b', { text: F.clock(c.start) }), h('span', { text: c.title })));
      root.appendChild(chips);
    }

    // Paragraphs, each caption line in its own span (so a selected quote gets its exact time)
    const body = h('div', { class: 'tv-body' });
    const paras = F.paragraphs(t);
    const segs = t.segments || [];
    let si = 0;
    let lastChapter = null;
    const paraEls = [];
    for (let pi = 0; pi < paras.length; pi++) {
      const p = paras[pi];
      const endAt = pi + 1 < paras.length ? paras[pi + 1].start : Infinity;
      if (chapters.length && p.chapter && p.chapter !== lastChapter) {
        body.appendChild(h('h3', { class: 'tv-chap', text: p.chapter }));
        lastChapter = p.chapter;
      }
      const textEl = h('div', { class: 'p-text' });
      while (si < segs.length && segs[si].start < endAt) {
        textEl.appendChild(h('span', { dataset: { s: String(segs[si].start) }, text: `${segs[si].text} ` }));
        si++;
      }
      if (!textEl.childNodes.length) textEl.textContent = p.text;
      const time = h('button', { type: 'button', class: 'p-time', title: tabId ? 'Play from here' : 'Open the video here', text: F.clock(p.start), onclick: () => jumpTo(p.start, true) });
      const actions = h('div', { class: 'p-actions' },
        mini('quote', 'Copy as a quote with its link', async (e) => {
          if (await copyQuote(t, p.start, p.text)) {
            flash(e.currentTarget);
            toast('Quote copied with its timestamp link');
          }
        }),
        mini('link', 'Copy the link to this moment', async (e) => {
          if (await copyText(F.link(v.id, p.start))) {
            flash(e.currentTarget);
            toast('Link copied');
          }
        })
      );
      const el = h('div', { class: 'para', dataset: { start: String(p.start), end: String(endAt) } }, time, textEl, actions);
      paraEls.push(el);
      body.appendChild(el);
    }
    if (!paras.length) body.appendChild(h('p', { class: 'muted', text: 'This transcript is empty.' }));
    root.appendChild(body);
    root.classList.toggle('no-ts', !timestamps);

    function jumpTo(sec, seek) {
      const el = paraEls.find((x, i) => Number(x.dataset.start) <= sec + 0.5 && (i + 1 >= paraEls.length || Number(paraEls[i + 1].dataset.start) > sec + 0.5)) || paraEls[0];
      if (el) {
        el.scrollIntoView({ block: 'start', behavior: 'smooth' });
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 900);
      }
      if (!seek) return;
      if (tabId) send('seek', { tabId, seconds: sec });
      else if (o.onTime) o.onTime(sec);
      else window.open(F.link(v.id, sec), '_blank', 'noopener');
    }

    // Search with the CSS highlight API (no changes to the text itself)
    let hits = [];
    let at = -1;
    const canHL = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';
    function clearHL() {
      if (canHL) {
        CSS.highlights.delete('ssj-hit');
        CSS.highlights.delete('ssj-hit-now');
      }
      for (const el of paraEls) el.classList.remove('hit');
    }
    function search() {
      clearHL();
      hits = [];
      at = -1;
      const terms = q.value.split('|').map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 2);
      if (!terms.length) {
        count.textContent = '';
        return;
      }
      for (const el of paraEls) {
        const tn = el.querySelector('.p-text');
        const nodes = [];
        const walker = document.createTreeWalker(tn, NodeFilter.SHOW_TEXT);
        let full = '';
        while (walker.nextNode()) {
          nodes.push({ node: walker.currentNode, from: full.length });
          full += walker.currentNode.nodeValue;
        }
        const low = full.toLowerCase();
        for (const term of terms) {
          let i = low.indexOf(term);
          while (i >= 0) {
            const r = document.createRange();
            const posAt = (off) => {
              let k = nodes.length - 1;
              while (k > 0 && nodes[k].from > off) k--;
              return [nodes[k].node, Math.min(off - nodes[k].from, nodes[k].node.nodeValue.length)];
            };
            const [sn, so] = posAt(i);
            const [en, eo] = posAt(i + term.length);
            try {
              r.setStart(sn, so);
              r.setEnd(en, eo);
              hits.push({ range: r, el });
            } catch (e) {
              /* skip */
            }
            i = low.indexOf(term, i + term.length);
          }
        }
      }
      hits.sort((a, b) => (a.range.compareBoundaryPoints(Range.START_TO_START, b.range)));
      for (const x of hits) x.el.classList.add('hit');
      if (canHL && hits.length) CSS.highlights.set('ssj-hit', new Highlight(...hits.map((x) => x.range)));
      count.textContent = hits.length ? `${hits.length} found` : 'No matches';
      if (hits.length) step(1);
    }
    function step(d) {
      if (!hits.length) return;
      at = (at + d + hits.length) % hits.length;
      const x = hits[at];
      if (canHL) CSS.highlights.set('ssj-hit-now', new Highlight(x.range));
      const rect = x.range.getBoundingClientRect();
      if (rect && rect.height) x.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      count.textContent = `${at + 1} of ${hits.length}`;
    }
    let qTimer = null;
    q.addEventListener('input', () => {
      clearTimeout(qTimer);
      qTimer = setTimeout(search, 180);
    });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!hits.length) search();
        else step(e.shiftKey ? -1 : 1);
      }
    });

    // Select any words to copy them as a quote
    const quoteBtn = h('button', { type: 'button', class: 'sel-quote', hidden: true }, icon('quote'), h('span', { text: 'Copy quote' }));
    document.body.appendChild(quoteBtn);
    let selInfo = null;
    function onSelect() {
      const sel = window.getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
      if (!text || text.length < 3 || !body.contains(sel.anchorNode)) {
        quoteBtn.hidden = true;
        selInfo = null;
        return;
      }
      const startNode = sel.getRangeAt(0).startContainer;
      const span = (startNode.nodeType === 1 ? startNode : startNode.parentElement).closest('[data-s]');
      const para = (startNode.nodeType === 1 ? startNode : startNode.parentElement).closest('.para');
      const start = span ? Number(span.dataset.s) : para ? Number(para.dataset.start) : 0;
      selInfo = { text: text.replace(/^\d{1,2}:\d{2}(:\d{2})?\s*/, ''), start };
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      quoteBtn.hidden = false;
      const w = quoteBtn.offsetWidth || 120;
      quoteBtn.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, rect.left + rect.width / 2 - w / 2))}px`;
      quoteBtn.style.top = `${Math.max(8, rect.top - 42)}px`;
    }
    const selHandler = () => setTimeout(onSelect, 10);
    document.addEventListener('mouseup', selHandler);
    document.addEventListener('keyup', selHandler);
    const hideQuote = () => (quoteBtn.hidden = true);
    window.addEventListener('scroll', hideQuote, true);
    quoteBtn.addEventListener('mousedown', (e) => e.preventDefault());
    quoteBtn.addEventListener('click', async () => {
      if (!selInfo) return;
      if (await copyQuote(t, selInfo.start, selInfo.text)) toast(`Quote copied (${F.clock(selInfo.start)}) with its link`);
      quoteBtn.hidden = true;
    });

    // Follow along with the video playing in the tab
    let nowTimer = null;
    let lastUserScroll = 0;
    let nowEl = null;
    const markScroll = () => (lastUserScroll = Date.now());
    window.addEventListener('wheel', markScroll, { passive: true });
    window.addEventListener('touchmove', markScroll, { passive: true });
    async function tick() {
      if (!tabId || document.hidden) return;
      const r = await send('now', { tabId });
      if (!r || r.t === null || r.t === undefined || (r.id && r.id !== v.id)) return;
      const el = paraEls.find((x) => Number(x.dataset.start) <= r.t + 0.3 && Number(x.dataset.end) > r.t + 0.3);
      if (el && el !== nowEl) {
        if (nowEl) nowEl.classList.remove('now');
        el.classList.add('now');
        nowEl = el;
        if (followToggle.checked && r.playing && Date.now() - lastUserScroll > 5000 && !q.value) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
    function startTick() {
      clearInterval(nowTimer);
      if (tabId) nowTimer = setInterval(tick, 1000);
    }
    startTick();

    return {
      jump: jumpTo,
      setTabId(id) {
        tabId = id;
        startTick();
      },
      destroy() {
        clearInterval(nowTimer);
        clearHL();
        document.removeEventListener('click', closeMenu);
        document.removeEventListener('mouseup', selHandler);
        document.removeEventListener('keyup', selHandler);
        window.removeEventListener('scroll', hideQuote, true);
        window.removeEventListener('wheel', markScroll);
        window.removeEventListener('touchmove', markScroll);
        quoteBtn.remove();
        root.textContent = '';
      },
    };
  }

  // ---------- Batch jobs ----------

  const SOURCE = { you: 'Your batch', serp: 'From SSJ Serp Checker', claude: 'Asked by Claude' };
  const STATUS = { queued: 'Waiting', running: 'Reading', done: 'Done', cancelled: 'Stopped', failed: 'Failed' };

  function jobCounts(j) {
    const items = j.items || [];
    const done = items.filter((x) => x.status === 'done').length;
    const failed = items.filter((x) => x.status === 'failed').length;
    return { done, failed, total: items.length, finished: done + failed };
  }

  async function transcriptsOf(j) {
    const keys = (j.items || []).filter((x) => x.status === 'done' && x.key).map((x) => x.key);
    if (!keys.length) return [];
    const got = await chrome.storage.local.get(keys);
    return keys.map((k) => got[k]).filter(Boolean);
  }

  /**
   * Live list of batch jobs. opts: { compact, openKey(key), focus: jobId }
   */
  function jobsView(root, opts) {
    const o = opts || {};
    const open = new Set(o.focus ? [o.focus] : []);
    let first = true;
    async function paint() {
      const list = await jobs();
      const settings = await getSettings();
      if (first && list[0] && !o.focus) open.add(list[0].id);
      first = false;
      root.textContent = '';
      if (!list.length) {
        root.appendChild(h('div', { class: 'empty' }, h('b', { text: 'No batches yet' }), h('span', { text: 'Paste up to 200 YouTube links or a playlist above. Each video is read end to end, even long webinars.' })));
        return;
      }
      for (const j of list) root.appendChild(jobCard(j, settings));
      fillIcons(root);
      if (o.focus) {
        const el = root.querySelector(`[data-job="${CSS.escape(o.focus)}"]`);
        if (el) el.scrollIntoView({ block: 'start' });
        o.focus = null;
      }
    }

    function jobCard(j, settings) {
      const c = jobCounts(j);
      const live = ['queued', 'running'].includes(j.status);
      const isOpen = open.has(j.id);
      const card = h('div', { class: `job ${live ? 'live' : ''} ${isOpen ? 'open' : ''}`, dataset: { job: j.id } });
      const pct = c.total ? Math.round((c.finished / c.total) * 100) : 0;
      const statusText = live ? `${STATUS[j.status]} ${c.finished}/${c.total}` : `${STATUS[j.status] || j.status}${c.total ? ` · ${c.done}/${c.total}` : ''}`;
      const head = h('button', { type: 'button', class: 'job-head', 'aria-expanded': String(isOpen), onclick: () => {
        if (open.has(j.id)) open.delete(j.id);
        else open.add(j.id);
        paint();
      } },
        h('span', { class: 'job-names' }, h('b', { text: j.title || SOURCE[j.source] || 'Batch' }), h('small', { text: `${j.title && SOURCE[j.source] && j.title !== SOURCE[j.source] ? `${SOURCE[j.source]} · ` : ''}${when(j.created)}` })),
        h('span', { class: `job-st ${live ? 'live' : ''}`, text: statusText }),
        icon(isOpen ? 'up' : 'down')
      );
      card.appendChild(head);
      if (live || isOpen) card.appendChild(h('div', { class: 'progress' }, h('i', { style: `width:${pct}%` })));
      if (!isOpen) return card;

      const inner = h('div', { class: 'job-body' });
      if (j.message) inner.appendChild(h('div', { class: 'note', text: j.message }));
      for (const n of j.notes || []) inner.appendChild(h('div', { class: 'small muted job-note', text: n }));

      const acts = h('div', { class: 'job-acts' });
      if (c.done) {
        const copyAll = btn('Copy all', 'copy', async () => {
          const list = await transcriptsOf(j);
          if (await copyMany(list, settings.timestamps !== false)) {
            flash(copyAll);
            toast(`${list.length} transcript(s) copied`);
          }
        }, 'btn-primary');
        acts.appendChild(copyAll);
        acts.appendChild(btn('.zip', 'zip', async () => {
          const list = await transcriptsOf(j);
          if (await downloadMany(list, 'zip', settings.format, settings.timestamps !== false, j.title || SOURCE[j.source])) toast(`Saved ${list.length} file(s) in one .zip`);
        }, '', `Download every transcript as its own ${settings.format} file, in one .zip`));
        acts.appendChild(btn('One .md', 'file', async () => {
          const list = await transcriptsOf(j);
          if (await downloadMany(list, 'one', 'md', settings.timestamps !== false, j.title || SOURCE[j.source])) toast('Saved as one Markdown file');
        }, '', 'Download all transcripts together in one Markdown file'));
      }
      if (live) acts.appendChild(btn('Stop', 'stop', () => send('cancel-job', { id: j.id })));
      if (!live && c.failed) acts.appendChild(btn('Retry failed', 'retry', () => send('retry-job', { id: j.id })));
      if (!live) acts.appendChild(mini('trash', 'Remove this batch from the list (transcripts stay in the library)', () => send('delete-job', { id: j.id })));
      inner.appendChild(acts);

      const ul = h('ol', { class: 'job-items' });
      (j.items || []).forEach((it, i) => ul.appendChild(itemRow(it, i, settings)));
      inner.appendChild(ul);
      card.appendChild(inner);
      return card;
    }

    function itemRow(it, i, settings) {
      const li = h('li', { class: `it ${it.status}` });
      const mark = it.status === 'done' ? icon('check') : it.status === 'failed' ? icon('x') : it.status === 'running' ? h('span', { class: 'spin' }) : h('span', { class: 'wait', text: String(i + 1) });
      li.appendChild(h('span', { class: 'it-mark' }, mark));
      const names = h('span', { class: 'it-names' });
      names.appendChild(h('a', { class: 'it-title', href: F.watch(it.videoId), target: '_blank', rel: 'noopener', text: it.title || `youtu.be/${it.videoId}` }));
      if (it.status === 'done') names.appendChild(h('small', { text: metaLine(it, { words: it.words, lang: it.lang }) }));
      else if (it.status === 'failed') names.appendChild(h('small', { class: 'err', text: it.message || 'Could not read this video.' }));
      else if (it.status === 'running') names.appendChild(h('small', { text: 'Reading…' }));
      else names.appendChild(h('small', { text: 'Waiting' }));
      if (it.note) names.appendChild(h('small', { class: 'it-note', text: it.note }));
      li.appendChild(names);
      if (it.status === 'done' && it.key) {
        const acts = h('span', { class: 'it-acts' });
        acts.appendChild(mini('copy', 'Copy this transcript', async (e) => {
          const t = await getTranscript(it.key);
          if (t && (await copyTranscript(t, settings.timestamps !== false))) {
            flash(e.currentTarget);
            toast('Transcript copied');
          }
        }));
        acts.appendChild(mini('download', `Download (${settings.format})`, async () => {
          const t = await getTranscript(it.key);
          if (t && (await downloadTranscript(t, settings.format, settings.timestamps !== false))) toast(`Saved to Downloads/${FOLDER}`);
        }));
        if (o.openKey) acts.appendChild(mini('open', 'Read it here', () => o.openKey(it.key)));
        li.appendChild(acts);
      }
      return li;
    }

    paint();
    let timer = null;
    onStore([JOBS_KEY, SETTINGS_KEY], () => {
      clearTimeout(timer);
      timer = setTimeout(paint, 120);
    });
    return { paint, focus(id) {
      open.add(id);
      o.focus = id;
      paint();
    } };
  }

  /** The "paste links" form for batches. onStarted(jobId) after a batch is queued. */
  function batchForm(root, onStarted) {
    const ta = h('textarea', { class: 'field', rows: '5', placeholder: 'Paste YouTube links, one per line (or separated by spaces).\nVideos, Shorts and playlists all work.', 'aria-label': 'YouTube links' });
    const lang = h('select', { class: 'field', 'aria-label': 'Language' }, h('option', { value: 'auto', text: 'Original language' }), ...LANGS.map(([c, n]) => h('option', { value: c, text: n })));
    const tr = h('select', { class: 'field', 'aria-label': 'Translate' }, h('option', { value: '', text: 'No translation' }), ...LANGS.map(([c, n]) => h('option', { value: c, text: `Translate to ${n}` })));
    const count = h('span', { class: 'small muted' });
    const err = h('div', { class: 'error', hidden: true });
    const go = h('button', { class: 'btn btn-primary btn-block', type: 'button' }, icon('layers'), h('span', { text: 'Get transcripts' }));
    const recount = () => {
      const { items } = L.splitLinks(ta.value);
      const vids = items.filter((x) => x.type === 'video').length;
      const pls = items.filter((x) => x.type === 'playlist').length;
      count.textContent = vids || pls ? `${vids} video(s)${pls ? `, ${pls} playlist(s)` : ''}` : '';
    };
    ta.addEventListener('input', recount);
    go.addEventListener('click', async () => {
      err.hidden = true;
      go.disabled = true;
      const r = await send('start-batch', { input: { links: ta.value, language: lang.value, translateTo: tr.value || null }, source: 'you' });
      go.disabled = false;
      if (r && r.id) {
        ta.value = '';
        recount();
        toast('Batch started');
        if (onStarted) onStarted(r.id);
      } else {
        err.textContent = (r && (r.error || r.message)) || 'Could not start.';
        err.hidden = false;
      }
    });
    root.appendChild(
      h('div', { class: 'form batch-form' },
        h('div', {}, h('label', { class: 'label', text: 'Links' }), ta, h('div', { class: 'hint-row' }, h('span', { class: 'hint', text: 'Up to 200 videos at a time. Long webinars are read in full.' }), count)),
        h('div', { class: 'row2' }, lang, tr),
        h('div', { class: 'hint', text: 'Translations come from YouTube and need the video to play, so in a batch you may get the original language with a note. For a translation, open the video and use This video.' }),
        err,
        go
      )
    );
    fillIcons(root);
    return { setLinks(text) {
      ta.value = text;
      recount();
    } };
  }

  // ---------- Library ----------

  function libraryView(root, opts) {
    const o = opts || {};
    const q = h('input', { class: 'field', type: 'search', placeholder: 'Search saved transcripts by title or channel', 'aria-label': 'Search the library' });
    const list = h('div', { class: 'lib-list' });
    const foot = h('div', { class: 'lib-foot' });
    root.append(h('div', { class: 'search-box lib-search' }, icon('search'), q), list, foot);
    let armed = false;

    async function paint() {
      const settings = await getSettings();
      const all = await library();
      const term = q.value.trim().toLowerCase();
      const shown = term ? all.filter((e) => `${e.title} ${e.channel}`.toLowerCase().includes(term)) : all;
      list.textContent = '';
      if (!all.length) {
        list.appendChild(h('div', { class: 'empty' }, h('b', { text: 'Nothing saved yet' }), h('span', { text: 'Every transcript you read is kept here, on this computer only, so you can copy or download it again without reading it twice.' })));
      } else if (!shown.length) list.appendChild(h('div', { class: 'empty' }, h('span', { text: 'No saved transcript matches that.' })));
      for (const e of shown.slice(0, 300)) {
        const row = h('div', { class: 'lib-row' },
          h('img', { class: 'thumb', src: L.thumbUrl(e.id), alt: '', loading: 'lazy' }),
          h('div', { class: 'lib-names' },
            o.openKey ? h('button', { type: 'button', class: 'lib-title', text: e.title || e.id, onclick: () => o.openKey(e.key) }) : h('a', { class: 'lib-title', href: F.watch(e.id), target: '_blank', rel: 'noopener', text: e.title || e.id }),
            h('small', { text: [metaLine(e, { words: e.words }), e.translatedTo ? `translated: ${e.translatedTo}` : e.lang, when(e.savedAt)].filter(Boolean).join(' · ') })
          ),
          h('div', { class: 'lib-acts' },
            mini('copy', 'Copy', async (ev) => {
              const t = await getTranscript(e.key);
              if (t && (await copyTranscript(t, settings.timestamps !== false))) {
                flash(ev.currentTarget);
                toast('Transcript copied');
              }
            }),
            mini('download', `Download (${settings.format})`, async () => {
              const t = await getTranscript(e.key);
              if (t && (await downloadTranscript(t, settings.format, settings.timestamps !== false))) toast(`Saved to Downloads/${FOLDER}`);
            }),
            mini('trash', 'Delete from the library', () => send('delete-transcript', { key: e.key }))
          )
        );
        list.appendChild(row);
      }
      foot.textContent = '';
      if (all.length) {
        foot.appendChild(h('span', { class: 'small muted', text: `${all.length} saved${all.length >= 400 ? ' (the oldest go first after 400)' : ''}` }));
        foot.appendChild(btn('All as .zip', 'zip', async () => {
          const keys = shown.map((e) => e.key);
          const got = await chrome.storage.local.get(keys);
          const ts = keys.map((k) => got[k]).filter(Boolean);
          if (await downloadMany(ts, 'zip', settings.format, settings.timestamps !== false, 'SSJ library')) toast(`Saved ${ts.length} file(s) in one .zip`);
        }));
        const clear = btn('Clear', 'trash', async () => {
          if (!armed) {
            armed = true;
            clear.querySelector('span:last-child').textContent = 'Click again to delete all';
            setTimeout(() => {
              armed = false;
              paint();
            }, 4000);
            return;
          }
          armed = false;
          await send('clear-library');
          toast('Library cleared');
        }, 'btn-ghost');
        foot.appendChild(clear);
      }
    }
    let timer = null;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(paint, 120);
    });
    onStore([LIB_KEY, SETTINGS_KEY], () => {
      clearTimeout(timer);
      timer = setTimeout(paint, 150);
    });
    paint();
    return { paint };
  }

  /** A friendly box for a failed read, with a retry button. */
  function errorBox(r, onRetry) {
    const box = h('div', { class: 'err-box' });
    const titles = {
      NO_CAPTIONS: 'No captions on this video',
      BOT_CHECK: 'YouTube wants a quick check',
      CONSENT: 'YouTube is asking about cookies',
      LOGIN_REQUIRED: 'This video needs a sign-in',
      UNAVAILABLE: 'This video is not available',
      NOT_STARTED: 'Not started yet',
      NOT_VIDEO: 'No video here',
      EMPTY: 'YouTube did not hand over the captions',
      NOT_LOADED: 'The page did not load in time',
    };
    box.appendChild(h('b', { text: titles[r && r.code] || 'Could not read this transcript' }));
    box.appendChild(h('p', { text: (r && (r.message || r.error)) || 'Something went wrong.' }));
    if (onRetry && !['NO_CAPTIONS', 'NOT_VIDEO'].includes(r && r.code)) box.appendChild(btn('Try again', 'retry', onRetry));
    return box;
  }

  window.SSJUI = {
    h, icon, fillIcons, btn, mini, toast, flash, esc, send, getSettings, saveSettings, getTranscript, library, jobs, onStore,
    bridgeStatus, paintStatus, watchStatus, copyText, copyTranscript, copyQuote, download, downloadTranscript, downloadMany, copyMany, toHtml,
    when, metaLine, transcriptView, jobsView, batchForm, libraryView, errorBox, LANGS, DEFAULT_SETTINGS, FOLDER,
  };
})();
