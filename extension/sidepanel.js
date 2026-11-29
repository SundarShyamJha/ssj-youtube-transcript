// SSJ YouTube Transcript: the side panel.
// "This video" follows the tab you are on. Batch and Library work on their own.

/* global SSJUI, SSJLinks */
(function () {
  const U = SSJUI;
  const L = SSJLinks;
  const $ = (id) => document.getElementById(id);

  const state = {
    windowId: null,
    tabId: null, // the active tab
    videoId: null, // the video in the active tab
    shown: null, // { key, videoId, tabId, pasted }
    choice: { language: 'auto', translateTo: null },
    req: 0,
    viewer: null,
    settings: U.DEFAULT_SETTINGS,
  };

  U.fillIcons(document);
  U.watchStatus($('status'));

  // ---------- Views ----------

  let view = 'video';
  function show(name) {
    view = name;
    for (const b of document.querySelectorAll('.tabs [role=tab]')) b.setAttribute('aria-selected', String(b.dataset.view === name));
    for (const v of ['video', 'batch', 'library']) $(`${v}-view`).hidden = v !== name;
    if (name === 'batch') loadBatch();
    if (name === 'library') loadLibrary();
    window.scrollTo(0, 0);
  }
  for (const b of document.querySelectorAll('.tabs [role=tab]')) b.addEventListener('click', () => show(b.dataset.view));

  $('expand').addEventListener('click', () => {
    const hash = view === 'video' && state.shown && state.shown.key ? `#key=${encodeURIComponent(state.shown.key)}` : view === 'batch' ? '#batch' : view === 'library' ? '#library' : '';
    chrome.tabs.create({ url: chrome.runtime.getURL(`app.html${hash}`) });
  });

  let batchLoaded = false;
  let jobsUI = null;
  function loadBatch() {
    if (batchLoaded) return;
    batchLoaded = true;
    U.batchForm($('batch-form'), (id) => jobsUI && jobsUI.focus(id));
    jobsUI = U.jobsView($('jobs'), { openKey });
  }

  let libLoaded = false;
  function loadLibrary() {
    if (libLoaded) return;
    libLoaded = true;
    U.libraryView($('library'), { openKey });
  }

  // A badge on Batch while something is running.
  async function paintBadge() {
    const live = (await U.jobs()).filter((j) => ['queued', 'running'].includes(j.status)).length;
    const b = $('batch-badge');
    b.hidden = !live;
    b.textContent = String(live);
  }
  U.onStore(['ssj_jobs'], paintBadge);
  paintBadge();

  // ---------- This video ----------

  const thumb = (id) => L.thumbUrl(id);
  const cleanTitle = (s) => String(s || '').replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '');

  function clearViewer() {
    if (state.viewer) state.viewer.destroy();
    state.viewer = null;
    $('tv').textContent = '';
  }

  function showEmpty() {
    clearViewer();
    state.shown = null;
    $('video-card').hidden = true;
    $('pasted-bar').hidden = true;
    $('video-empty').hidden = false;
  }

  function showCard(videoId, title, sub) {
    $('video-empty').hidden = true;
    $('video-card').hidden = false;
    $('v-thumb').src = thumb(videoId);
    $('v-title').textContent = title || 'YouTube video';
    $('v-sub').textContent = sub || '';
    $('video-error').textContent = '';
  }

  function reading(on, text) {
    $('reading').hidden = !on;
    if (text) $('reading-text').textContent = text;
    $('read-btn').hidden = true;
  }

  function render(t, tabId, pasted) {
    clearViewer();
    $('video-card').hidden = true;
    $('video-empty').hidden = true;
    $('pasted-bar').hidden = !pasted;
    $('pasted-note').textContent = pasted ? (tabId ? '' : 'Not open in a tab: times open the video.') : '';
    state.shown = { key: t.key, videoId: t.video.id, tabId, pasted };
    state.viewer = U.transcriptView($('tv'), t, {
      mode: 'panel',
      tabId,
      settings: state.settings,
      onLanguage: tabId ? (choice) => {
        state.choice = choice;
        readCurrent(false);
      } : null,
      onExpand: () => chrome.tabs.create({ url: chrome.runtime.getURL(`app.html#key=${encodeURIComponent(t.key || '')}`) }),
      onRefresh: tabId ? () => readCurrent(true) : null,
    });
  }

  async function readCurrent(fresh) {
    const my = ++state.req;
    const id = state.videoId;
    const tabId = state.tabId;
    if (!id) return;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    clearViewer();
    $('pasted-bar').hidden = true;
    showCard(id, cleanTitle(tab && tab.title), state.choice.translateTo ? `Translating to ${state.choice.translateTo}` : '');
    reading(true, 'Reading the transcript…');
    const r = await U.send('read-current', { tabId, language: state.choice.language, translateTo: state.choice.translateTo, fresh: !!fresh });
    if (my !== state.req) return;
    reading(false);
    if (r && r.status === 'ok') render(r, tabId, false);
    else {
      if (r && r.video && r.video.title) showCard(id, r.video.title, r.video.channel);
      $('video-error').textContent = '';
      $('video-error').appendChild(U.errorBox(r, () => readCurrent(true)));
      U.fillIcons($('video-error'));
    }
  }

  async function refresh() {
    const [tab] = await chrome.tabs.query({ active: true, windowId: state.windowId });
    const prevTab = state.tabId;
    state.tabId = tab ? tab.id : null;
    let id = null;
    try {
      id = tab && tab.url ? L.videoId(tab.url) : null;
    } catch (e) {
      id = null;
    }
    if (!id) {
      state.videoId = null;
      // A pasted or library transcript stays until you open another video.
      if (state.shown && state.shown.pasted) return;
      state.req++;
      showEmpty();
      return;
    }
    if (id === state.videoId && state.shown && state.shown.videoId === id && !state.shown.pasted) {
      if (state.viewer && state.shown.tabId !== tab.id) state.viewer.setTabId(tab.id);
      return;
    }
    // Same video, still reading or showing an error: leave it (Try again is on the card).
    if (id === state.videoId && !state.shown && prevTab === tab.id) return;
    if (id !== state.videoId) state.choice = { language: state.settings.language || 'auto', translateTo: state.settings.translateTo || null };
    state.videoId = id;
    if (state.settings.autoRead) readCurrent(false);
    else {
      state.req++;
      clearViewer();
      $('pasted-bar').hidden = true;
      showCard(id, cleanTitle(tab.title), '');
      reading(false);
      $('read-btn').hidden = false;
    }
  }

  $('read-btn').addEventListener('click', () => readCurrent(false));

  // Pasted links and transcripts opened from Batch or Library
  async function readPasted() {
    const link = $('paste-link').value.trim();
    if (!link) return;
    let id;
    try {
      id = L.videoId(link);
    } catch (e) {
      U.toast('That is not a YouTube video link.');
      return;
    }
    const my = ++state.req;
    showCard(id, 'Reading in the background…', '');
    reading(true, 'Opening the video in a muted background tab…');
    const r = await U.send('read-pasted', { link });
    if (my !== state.req) return;
    reading(false);
    if (r && r.status === 'ok') {
      $('paste-link').value = '';
      render(r, null, true);
    } else {
      $('video-error').textContent = '';
      $('video-error').appendChild(U.errorBox(r, readPasted));
      U.fillIcons($('video-error'));
    }
  }
  $('paste-go').addEventListener('click', readPasted);
  $('paste-link').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') readPasted();
  });

  async function openKey(key) {
    const t = await U.getTranscript(key);
    if (!t) {
      U.toast('That transcript is no longer saved.');
      return;
    }
    t.key = key;
    state.req++;
    show('video');
    render(t, state.videoId === t.video.id ? state.tabId : null, true);
  }

  $('pasted-back').addEventListener('click', () => {
    state.shown = null;
    state.videoId = null;
    refresh();
  });

  // Follow the tab you are on
  let tabTimer = null;
  const soon = () => {
    clearTimeout(tabTimer);
    tabTimer = setTimeout(refresh, 450);
  };
  chrome.tabs.onActivated.addListener((info) => {
    if (info.windowId === state.windowId) soon();
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (tab.windowId !== state.windowId || !tab.active) return;
    if (change.url || change.status === 'complete') soon();
  });

  U.onStore(['ssj_settings'], async () => {
    state.settings = await U.getSettings();
  });

  (async function start() {
    state.settings = await U.getSettings();
    const w = await chrome.windows.getCurrent();
    state.windowId = w.id;
    // Tests open this page as a tab and say which window it stands beside.
    const forWindow = Number(new URLSearchParams(location.search).get('window'));
    if (forWindow) state.windowId = forWindow;
    const hash = location.hash.slice(1);
    if (hash === 'batch' || hash === 'library') show(hash);
    refresh();
  })();
})();
