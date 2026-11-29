// SSJ YouTube Transcript: the local link between this connector and the browser extension.
//
// The connector opens a small web server on this computer only (127.0.0.1, never the
// network). The extension finds it, asks for work ("long polling"), reads YouTube in a
// background tab of the user's Chrome and sends each result back here. The extension can
// also ask the connector for help: when a video won't load in the browser, it asks the
// connector to try it directly (/direct). Nothing between the two goes over the internet.
//
// Safety: only requests from a browser extension are accepted (web pages can't use it),
// the Host header must be this computer (blocks DNS rebinding), and every request must
// carry the X-SSJ header (forces the browser's permission check for anything web-based).

'use strict';

const http = require('http');
const crypto = require('crypto');

const PORTS = [47625, 47626, 47627, 47628, 47629];
const APP = 'ssj-youtube-transcript';
const POLL_HOLD_MS = 25000;
const SEEN_FRESH_MS = 40000;
const LOST_AFTER_MS = 180000;
const MAX_BODY = 32 * 1024 * 1024;
const KEEP_JOBS = 40;
// Checks only go to this version of the extension or newer.
const MIN_EXTENSION = '1.0.0';

/** Compares two "1.2.3" versions: negative, zero or positive. */
function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

class Bridge {
  constructor({ version, log, onDirect } = {}) {
    this.version = version || '0';
    this.log = log || (() => {});
    this.onDirect = onDirect || null;
    this.instance = crypto.randomBytes(4).toString('hex');
    this.server = null;
    this.port = null;
    this.jobs = new Map();
    this.queue = [];
    this.pollers = [];
    this.watchers = new Map();
    this.lastSeen = 0;
    // Every copy of the extension that polls, by its client id (two copies can be installed).
    this.clients = new Map();
  }

  /** Opens the bridge on the first free port. Resolves to the port, or null if none was free. */
  start(ports = PORTS) {
    return new Promise((resolve) => {
      const tryPort = (i) => {
        if (i >= ports.length) {
          this.log('bridge: no free port, extension link off for this window');
          return resolve(null);
        }
        const server = http.createServer((req, res) => this.handle(req, res));
        server.once('error', () => tryPort(i + 1));
        server.listen(ports[i], '127.0.0.1', () => {
          this.server = server;
          this.port = ports[i];
          server.unref();
          this.log(`bridge: listening on 127.0.0.1:${ports[i]}`);
          resolve(ports[i]);
        });
      };
      tryPort(0);
    });
  }

  stop() {
    for (const p of this.pollers.splice(0)) p.done({});
    if (this.server) this.server.close();
  }

  freshClients() {
    const now = Date.now();
    return [...this.clients.entries()]
      .filter(([, c]) => now - c.lastSeen < SEEN_FRESH_MS && c.version)
      .map(([id, c]) => Object.assign({ id }, c))
      .sort((a, b) => compareVersions(b.version, a.version));
  }

  /** The copy that gets work: the newest version seen recently, if it is new enough. */
  bestClient() {
    const best = this.freshClients()[0];
    return best && compareVersions(best.version, MIN_EXTENSION) >= 0 ? best : null;
  }

  connected() {
    return !!this.bestClient();
  }

  outdated() {
    return this.freshClients().length > 0 && !this.bestClient();
  }

  status() {
    return {
      connected: this.connected(),
      port: this.port,
      extension: this.bestClient() || this.freshClients()[0] || null,
      copies: this.freshClients().map((c) => ({ version: c.version, browser: c.browser })),
      outdated: this.outdated(),
      minVersion: MIN_EXTENSION,
    };
  }

  // ---------- Jobs ----------

  /**
   * kind: "transcripts" (tasks = videos), "list" (one task: a playlist, channel or search page),
   * "comments" or "info" (one task: a video).
   */
  createJob(kind, tasks, options) {
    const id = crypto.randomBytes(5).toString('hex');
    const job = {
      id,
      kind,
      created: Date.now(),
      updated: Date.now(),
      status: 'queued',
      tasks: tasks.map((t, index) => Object.assign({ index }, t)),
      options: options || {},
      results: tasks.map(() => null),
      current: null,
      waitingHuman: null,
      message: '',
    };
    this.jobs.set(id, job);
    this.queue.push(id);
    while (this.jobs.size > KEEP_JOBS) this.jobs.delete(this.jobs.keys().next().value);
    this.flushPollers();
    return job;
  }

  getJob(id) {
    const job = this.jobs.get(String(id || ''));
    if (job) this.checkLost(job);
    return job || null;
  }

  cancelJob(id, reason) {
    const job = this.jobs.get(id);
    if (!job) return;
    this.queue = this.queue.filter((q) => q !== id);
    if (job.status === 'queued' || job.status === 'running') {
      job.status = 'cancelled';
      job.message = reason || 'Cancelled.';
      this.notify(job);
    }
  }

  checkLost(job) {
    if ((job.status === 'running' || job.status === 'queued') && Date.now() - job.updated > LOST_AFTER_MS && !this.connected()) {
      job.status = 'lost';
      job.message = 'The extension stopped answering (Chrome closed or the computer slept).';
      this.queue = this.queue.filter((q) => q !== job.id);
      this.notify(job);
    }
  }

  isFinished(job) {
    return ['done', 'stopped', 'failed', 'lost', 'cancelled'].includes(job.status);
  }

  /** Waits until the job finishes or ms passes, then resolves with the job. */
  waitForJob(id, ms) {
    const job = this.jobs.get(id);
    if (!job) return Promise.resolve(null);
    if (this.isFinished(job)) return Promise.resolve(job);
    return new Promise((resolve) => {
      let timer = null;
      let lostTimer = null;
      const done = () => {
        clearTimeout(timer);
        clearInterval(lostTimer);
        const l = this.watchers.get(id) || [];
        this.watchers.set(id, l.filter((f) => f !== done));
        resolve(job);
      };
      this.watchers.set(id, (this.watchers.get(id) || []).concat(done));
      timer = setTimeout(done, ms);
      lostTimer = setInterval(() => {
        this.checkLost(job);
        if (this.isFinished(job)) done();
      }, 5000);
    });
  }

  notify(job) {
    for (const f of (this.watchers.get(job.id) || []).slice()) f();
  }

  flushPollers() {
    const best = this.bestClient();
    if (!best) return;
    while (this.queue.length) {
      const i = this.pollers.findIndex((p) => p.client === best.id);
      if (i < 0) return;
      const [poller] = this.pollers.splice(i, 1);
      const id = this.queue.shift();
      const job = this.jobs.get(id);
      if (!job || job.status !== 'queued') continue;
      job.status = 'running';
      job.updated = Date.now();
      poller.done({ job: { id: job.id, kind: job.kind, tasks: job.tasks, options: job.options } });
    }
  }

  // ---------- HTTP ----------

  handle(req, res) {
    const origin = req.headers.origin || '';
    const host = String(req.headers.host || '');
    const local = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host);
    const fromExtension = !origin || /^(chrome|moz|safari-web)-extension:\/\//.test(origin);
    const send = (code, body) => {
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      if (origin && fromExtension) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Headers'] = 'content-type, x-ssj';
        headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
        headers['Access-Control-Allow-Private-Network'] = 'true';
        headers['Access-Control-Max-Age'] = '600';
        headers.Vary = 'Origin';
      }
      res.writeHead(code, headers);
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (!local || !fromExtension) return send(403, { error: 'forbidden' });
    if (req.method === 'OPTIONS') return send(204);
    if (req.headers['x-ssj'] !== '1') return send(403, { error: 'missing header' });

    const url = new URL(req.url, `http://${host}`);
    if (req.method === 'GET' && url.pathname === '/hello') {
      return send(200, { app: APP, version: this.version, instance: this.instance, port: this.port, direct: !!this.onDirect });
    }
    if (req.method === 'GET' && url.pathname === '/poll') {
      this.seen(url.searchParams);
      const client = url.searchParams.get('client') || 'unknown';
      const poller = {
        client,
        done: (body) => {
          if (poller.finished) return;
          poller.finished = true;
          clearTimeout(poller.timer);
          this.pollers = this.pollers.filter((p) => p !== poller);
          if (!res.writableEnded) send(200, body);
        },
      };
      poller.timer = setTimeout(() => poller.done({}), POLL_HOLD_MS);
      req.on('close', () => {
        poller.finished = true;
        clearTimeout(poller.timer);
        this.pollers = this.pollers.filter((p) => p !== poller);
      });
      this.pollers.push(poller);
      this.flushPollers();
      return undefined;
    }
    if (req.method === 'POST' && (url.pathname === '/event' || url.pathname === '/direct')) {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) req.destroy();
        else chunks.push(c);
      });
      req.on('end', async () => {
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch (e) {
          return send(400, { error: 'bad json' });
        }
        this.lastSeen = Date.now();
        if (url.pathname === '/direct') {
          if (!this.onDirect) return send(404, { error: 'direct reading is off' });
          try {
            return send(200, await this.onDirect(body || {}));
          } catch (e) {
            return send(200, { status: 'error', code: e.code || 'ERROR', message: e.message });
          }
        }
        const ok = this.applyEvent(body);
        return send(ok ? 200 : 404, ok ? { ok: true } : { error: 'unknown job' });
      });
      return undefined;
    }
    return send(404, { error: 'not found' });
  }

  seen(params) {
    this.lastSeen = Date.now();
    const id = params.get('client') || 'unknown';
    this.clients.set(id, { version: params.get('v') || '', browser: params.get('b') || '', lastSeen: this.lastSeen });
  }

  applyEvent(ev) {
    const job = ev && this.jobs.get(String(ev.job || ''));
    if (!job) return false;
    job.updated = Date.now();
    switch (ev.type) {
      case 'progress':
        job.current = Number.isInteger(ev.index) ? ev.index : job.current;
        job.waitingHuman = null;
        job.message = String(ev.message || '').slice(0, 300);
        break;
      case 'result':
        if (Number.isInteger(ev.index) && ev.index >= 0 && ev.index < job.results.length && ev.data && typeof ev.data === 'object') {
          job.results[ev.index] = ev.data;
        }
        job.waitingHuman = null;
        break;
      case 'human':
        job.waitingHuman = String(ev.message || 'YouTube is asking the user to confirm something.').slice(0, 300);
        break;
      case 'done':
        job.status = ev.status === 'stopped' ? 'stopped' : 'done';
        job.message = String(ev.message || '').slice(0, 300);
        job.waitingHuman = null;
        this.notify(job);
        break;
      case 'error':
        job.status = 'failed';
        job.message = String(ev.message || 'The extension hit a problem.').slice(0, 300);
        this.notify(job);
        break;
      default:
        return false;
    }
    return true;
  }
}

module.exports = { Bridge, PORTS, APP, MIN_EXTENSION, compareVersions };
