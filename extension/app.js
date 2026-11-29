// SSJ YouTube Transcript: the full page (Reader, Batch, Library, Settings).
// Addresses: #read, #key=<saved transcript>, #batch, #job=<batch id>, #library, #settings.

/* global SSJUI, SSJLinks, SSJFormat */
(function () {
  const U = SSJUI;
  const L = SSJLinks;
  const F = SSJFormat;
  const $ = (id) => document.getElementById(id);
  const VIEWS = ['read', 'batch', 'library', 'settings'];

  U.fillIcons(document);
  U.watchStatus($('status'));

  let settings = U.DEFAULT_SETTINGS;
  let viewer = null;

  function setView(name) {
    for (const v of VIEWS) $(`${v}-view`).hidden = v !== name;
    for (const a of document.querySelectorAll('.nav [role=tab]')) a.setAttribute('aria-selected', String(a.dataset.view === name));
  }

  async function route() {
    const hash = decodeURIComponent(location.hash.slice(1));
    if (hash.startsWith('key=')) {
      setView('read');
      return openDoc(hash.slice(4));
    }
    if (hash.startsWith('job=')) {
      setView('batch');
      loadBatch(hash.slice(4));
      return;
    }
    const name = VIEWS.includes(hash) ? hash : 'read';
    setView(name);
    if (name === 'read') showStart();
    if (name === 'batch') loadBatch();
    if (name === 'library') loadLibrary();
    if (name === 'settings') loadSettings();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);

  // ---------- Reader ----------

  function closeDoc() {
    if (viewer) viewer.destroy();
    viewer = null;
    $('doc-side').textContent = '';
  }

  async function showStart() {
    closeDoc();
    $('read-doc').hidden = true;
    $('read-start').hidden = false;
    document.title = 'SSJ YouTube Transcript';
    const lib = (await U.library()).slice(0, 6);
    const box = $('recent');
    box.textContent = '';
    if (!lib.length) box.appendChild(U.h('div', { class: 'small muted', text: 'Nothing yet. Transcripts you read show up here.' }));
    for (const e of lib) {
      box.appendChild(
        U.h('a', { class: 'recent-row', href: `#key=${encodeURIComponent(e.key)}` },
          U.h('img', { class: 'thumb', src: L.thumbUrl(e.id), alt: '', loading: 'lazy' }),
          U.h('span', { class: 'recent-names' }, U.h('b', { text: e.title || e.id }), U.h('small', { text: U.metaLine(e, { words: e.words, lang: e.translatedTo ? `translated: ${e.translatedTo}` : e.lang }) }))
        )
      );
    }
  }

  async function readLink() {
    const link = $('read-link').value.trim();
    const st = $('read-status');
    st.textContent = '';
    try {
      L.videoId(link);
    } catch (e) {
      st.appendChild(U.h('div', { class: 'error', text: 'Paste a YouTube video link (watch, youtu.be, Shorts or live).' }));
      return;
    }
    $('read-go').disabled = true;
    st.appendChild(U.h('div', { class: 'reading' }, U.h('span', { class: 'spin' }), U.h('span', { text: 'Reading in a muted background tab…' })));
    const r = await U.send('read-pasted', { link });
    $('read-go').disabled = false;
    st.textContent = '';
    if (r && r.status === 'ok' && r.key) {
      $('read-link').value = '';
      location.hash = `key=${encodeURIComponent(r.key)}`;
    } else {
      st.appendChild(U.errorBox(r, readLink));
      U.fillIcons(st);
    }
  }
  $('read-go').addEventListener('click', readLink);
  $('read-link').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') readLink();
  });
  $('doc-back').addEventListener('click', () => {
    location.hash = 'read';
  });

  /** A click on a time plays it in a YouTube tab that already has the video, or opens one. */
  async function playAt(videoId, sec) {
    const tabs = await chrome.tabs.query({ url: ['https://www.youtube.com/*'] });
    const tab = tabs.find((t) => {
      try {
        return L.videoId(t.url) === videoId;
      } catch (e) {
        return false;
      }
    });
    if (tab) {
      await U.send('seek', { tabId: tab.id, seconds: sec });
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    } else chrome.tabs.create({ url: F.link(videoId, sec) });
  }

  async function openDoc(key) {
    closeDoc();
    $('read-start').hidden = true;
    $('read-doc').hidden = false;
    const t = await U.getTranscript(key);
    const doc = $('doc');
    if (!t) {
      doc.textContent = '';
      doc.appendChild(U.errorBox({ message: 'This transcript is no longer in the library. Read the video again to get it back.' }));
      return;
    }
    t.key = key;
    document.title = `${t.video.title} · SSJ YouTube Transcript`;
    viewer = U.transcriptView(doc, t, { mode: 'page', settings, onTime: (sec) => playAt(t.video.id, sec) });

    // Side card: the video, its facts and chapters.
    const side = $('doc-side');
    const v = t.video;
    const card = U.h('div', { class: 'card side-card' });
    card.appendChild(U.h('a', { href: F.watch(v.id), target: '_blank', rel: 'noopener', class: 'side-thumb' }, U.h('img', { src: L.thumbUrl(v.id), alt: '' })));
    const dl = U.h('dl', { class: 'facts-list' });
    for (const [k, val] of F.facts(t)) {
      if (k === 'Note' || k === 'Video') continue;
      dl.append(U.h('dt', { text: k }), U.h('dd', { text: val }));
    }
    card.appendChild(dl);
    card.appendChild(U.h('div', { class: 'side-acts' }, U.btn('Play on YouTube', 'play', () => playAt(v.id, 0))));
    side.appendChild(card);
    if ((t.chapters || []).length) {
      const ch = U.h('div', { class: 'card side-card' }, U.h('h2', { class: 'display', text: 'Chapters' }));
      const ol = U.h('ol', { class: 'side-chapters' });
      for (const c of t.chapters) ol.appendChild(U.h('li', {}, U.h('button', { type: 'button', onclick: () => viewer && viewer.jump(c.start, false) }, U.h('b', { text: F.clock(c.start) }), U.h('span', { text: c.title }))));
      ch.appendChild(ol);
      side.appendChild(ch);
    }
    side.appendChild(
      U.h('div', { class: 'card side-card tip' },
        U.h('b', { text: 'Writing with this?' }),
        U.h('span', { text: 'Select any words in the transcript and click Copy quote. You get the words, the channel, the title and a link to that exact second, ready for your draft.' })
      )
    );
    U.fillIcons(side);
    window.scrollTo(0, 0);
  }

  // ---------- Batch ----------

  let batchUI = null;
  function loadBatch(focus) {
    if (!batchUI) {
      U.batchForm($('batch-form'), (id) => batchUI.jobs.focus(id));
      batchUI = { jobs: U.jobsView($('jobs'), { focus, openKey: (k) => (location.hash = `key=${encodeURIComponent(k)}`) }) };
    } else if (focus) batchUI.jobs.focus(focus);
  }

  // ---------- Library ----------

  let libUI = null;
  function loadLibrary() {
    if (!libUI) libUI = U.libraryView($('library'), { openKey: (k) => (location.hash = `key=${encodeURIComponent(k)}`) });
  }

  // ---------- Settings ----------

  let settingsReady = false;
  async function loadSettings() {
    const form = $('settings-form');
    settings = await U.getSettings();
    if (!settingsReady) {
      settingsReady = true;
      const lang = $('s-language');
      lang.appendChild(U.h('option', { value: 'auto', text: 'Original language' }));
      for (const [c, n] of U.LANGS) lang.appendChild(U.h('option', { value: c, text: n }));
      const tr = $('s-translate');
      tr.appendChild(U.h('option', { value: '', text: 'No translation' }));
      for (const [c, n] of U.LANGS) tr.appendChild(U.h('option', { value: c, text: n }));
      form.addEventListener('change', async () => {
        const fd = new FormData(form);
        settings = await U.saveSettings({
          concurrency: Number(fd.get('concurrency')) || 3,
          format: fd.get('format') || 'md',
          language: fd.get('language') || 'auto',
          translateTo: fd.get('translateTo') || '',
          timestamps: form.elements.timestamps.checked,
          autoRead: form.elements.autoRead.checked,
          showTabs: form.elements.showTabs.checked,
        });
        $('s-saved').textContent = 'Saved.';
        setTimeout(() => ($('s-saved').textContent = 'Changes are saved as you make them.'), 1500);
      });
    }
    for (const r of form.querySelectorAll('input[name=concurrency]')) r.checked = Number(r.value) === Number(settings.concurrency);
    for (const r of form.querySelectorAll('input[name=format]')) r.checked = r.value === settings.format;
    $('s-language').value = settings.language || 'auto';
    $('s-translate').value = settings.translateTo || '';
    form.elements.timestamps.checked = settings.timestamps !== false;
    form.elements.autoRead.checked = !!settings.autoRead;
    form.elements.showTabs.checked = !!settings.showTabs;

    const b = await U.bridgeStatus();
    $('a-link').textContent = b.connected ? 'The connector in Claude is linked right now.' : 'The connector is not linked right now (Claude Desktop closed, or the connector not added). The extension works on its own either way.';
    let used = 0;
    try {
      used = await chrome.storage.local.getBytesInUse(null);
    } catch (e) {
      used = 0;
    }
    const lib = await U.library();
    $('a-meta').textContent = `Version ${chrome.runtime.getManifest().version} · ${lib.length} saved transcript(s) · ${(used / 1048576).toFixed(1)} MB on this computer`;
  }

  (async function start() {
    settings = await U.getSettings();
    U.onStore(['ssj_settings'], async () => {
      settings = await U.getSettings();
    });
    route();
  })();
})();
