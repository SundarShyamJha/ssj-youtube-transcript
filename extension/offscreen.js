// SSJ YouTube Transcript extension: keeps the link to the Claude connector.
// The connector runs a small server on this computer only (127.0.0.1, ports 47625 to 47629).
// This page looks for it every few seconds and, when it is there, waits for requests Claude
// sends ("long polling"). Each request is handed to the background worker to run.
// Nothing here talks to the internet.

const PORTS = [47625, 47626, 47627, 47628, 47629];
const live = new Map(); // port -> instance id
let info = { version: '', client: '' };

const withTimeout = (ms) => {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
};

async function hello(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/hello`, { headers: { 'X-SSJ': '1' }, cache: 'no-store', signal: withTimeout(1500) });
    if (!r.ok) return null;
    const body = await r.json();
    return body && body.app === 'ssj-youtube-transcript' ? body : null;
  } catch (e) {
    return null;
  }
}

function report() {
  chrome.runtime.sendMessage({ type: 'bridge-status', ports: [...live.keys()] }).catch(() => {});
}

async function pollLoop(port, instance) {
  live.set(port, instance);
  report();
  let failures = 0;
  while (live.get(port) === instance) {
    try {
      const q = `client=${encodeURIComponent(info.client)}&v=${encodeURIComponent(info.version)}&b=chrome`;
      const r = await fetch(`http://127.0.0.1:${port}/poll?${q}`, { headers: { 'X-SSJ': '1' }, cache: 'no-store', signal: withTimeout(35000) });
      if (!r.ok) throw new Error(`status ${r.status}`);
      const body = await r.json();
      failures = 0;
      if (body && body.job) await chrome.runtime.sendMessage({ type: 'bridge-job', port, job: body.job });
    } catch (e) {
      failures++;
      if (failures >= 2) break;
      await new Promise((res) => setTimeout(res, 1000));
    }
  }
  if (live.get(port) === instance) live.delete(port);
  report();
}

async function scan() {
  for (const port of PORTS) {
    if (live.has(port)) continue;
    const h = await hello(port);
    if (h) pollLoop(port, h.instance);
  }
}

(async () => {
  try {
    info = await chrome.runtime.sendMessage({ type: 'hello' });
  } catch (e) {
    /* background not ready yet; the next scan has it */
  }
  report();
  scan();
  // Look often for the first two minutes, then every 10 seconds while no connector is found.
  let scans = 0;
  const tick = async () => {
    scans++;
    if (!info.client) {
      try {
        info = await chrome.runtime.sendMessage({ type: 'hello' });
      } catch (e) {
        /* try again */
      }
    }
    await scan();
    setTimeout(tick, live.size || scans < 30 ? 4000 : 10000);
  };
  setTimeout(tick, 4000);
})();
