// SSJ YouTube Transcript: a small "Transcript" button on YouTube watch pages.
// It only opens the extension's side panel. It reads nothing and changes nothing on the page.
(function () {
  const ID = 'ssj-transcript-btn';

  function onWatch() {
    return location.pathname === '/watch' || location.pathname.startsWith('/shorts/') || location.pathname.startsWith('/live/');
  }

  function make() {
    const b = document.createElement('button');
    b.id = ID;
    b.type = 'button';
    b.title = 'Open the full transcript in the SSJ side panel';
    const mark = document.createElement('img');
    mark.src = chrome.runtime.getURL('icons/icon32.png');
    mark.alt = '';
    const label = document.createElement('span');
    label.textContent = 'Transcript';
    b.append(mark, label);
    b.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      let r = null;
      try {
        r = await chrome.runtime.sendMessage({ type: 'open-panel' });
      } catch (err) {
        r = { error: String(err) };
      }
      if (!r || r.error) hint('Click the SSJ Transcript icon in the Chrome toolbar to open the panel.');
    });
    return b;
  }

  function hint(text) {
    let t = document.getElementById('ssj-transcript-hint');
    if (!t) {
      t = document.createElement('div');
      t.id = 'ssj-transcript-hint';
      document.documentElement.appendChild(t);
    }
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 3500);
  }

  function place() {
    const existing = document.getElementById(ID);
    if (!onWatch()) {
      if (existing) existing.remove();
      return;
    }
    // Next to the video's title row, where YouTube's own buttons sit.
    const spot = document.querySelector('ytd-watch-metadata #top-row #actions') || document.querySelector('ytd-watch-metadata #actions');
    if (spot && spot.parentElement) {
      if (existing && existing.nextElementSibling === spot && !existing.classList.contains('floating')) return;
      const b = existing || make();
      b.classList.remove('floating');
      spot.parentElement.insertBefore(b, spot);
      return;
    }
    // Shorts and layouts without that row: a small button in the corner.
    if (location.pathname.startsWith('/shorts/')) {
      const b = existing || make();
      if (!b.classList.contains('floating')) {
        b.classList.add('floating');
        document.documentElement.appendChild(b);
      }
    }
  }

  let timer = null;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(place, 300);
  };
  window.addEventListener('yt-navigate-finish', soon);
  document.addEventListener('yt-page-data-updated', soon);
  // YouTube rebuilds parts of the page as you browse; check now and then (cheap).
  setInterval(() => {
    if (onWatch() !== !!document.getElementById(ID)) place();
    else if (onWatch() && !document.querySelector(`#${ID}:not(.floating)`) && document.querySelector('ytd-watch-metadata #actions')) place();
  }, 1500);
  place();
})();
