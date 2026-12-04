// Client — talks to the single browser daemon via Unix socket.

import net from 'net';
import { spawn } from 'child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { RUNTIME_DIR, SOCK_PATH } from './paths.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DAEMON_SCRIPT = resolve(__dirname, 'daemon.js');
const CONNECT_RETRIES = 40;
const CONNECT_DELAY = 500;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function connectSocket() {
  return new Promise((resolve, reject) => {
    const conn = net.connect(SOCK_PATH);
    conn.on('connect', () => resolve(conn));
    conn.on('error', reject);
  });
}

// A daemon waiting for the browser's consent prompt holds SPAWN_LOCK (its pid). Every
// daemon start opens a new CDP connection and queues its own "Allow" prompt, which
// stays on screen after the attempt dies: on 19/11/2026 clients retrying during an
// outage queued dozens. So a client starts a daemon only when no pending one is alive.
const SPAWN_LOCK = resolve(RUNTIME_DIR, 'spawn.pid');
function pendingDaemonAlive() {
  try { process.kill(parseInt(readFileSync(SPAWN_LOCK, 'utf8')), 0); return true; } catch { return false; }
}

async function ensureDaemon() {
  try { return await connectSocket(); } catch {}

  if (!pendingDaemonAlive()) {
    mkdirSync(RUNTIME_DIR, { recursive: true });
    const child = spawn(process.execPath, [DAEMON_SCRIPT], { detached: true, stdio: 'ignore' });
    child.unref();
    writeFileSync(SPAWN_LOCK, String(child.pid));
  }

  for (let i = 0; i < CONNECT_RETRIES; i++) {
    await sleep(CONNECT_DELAY);
    try { return await connectSocket(); } catch {}
  }
  throw new Error('Daemon failed to start — did you click Allow in the browser?');
}

function sendRaw(conn, msg) {
  return new Promise((resolve, reject) => {
    let buf = '';
    conn.on('data', (chunk) => {
      buf += chunk.toString();
      const idx = buf.indexOf('\n');
      if (idx === -1) return;
      conn.destroy();
      resolve(JSON.parse(buf.slice(0, idx)));
    });
    conn.on('error', reject);
    // A daemon that exits mid-request (stopped, or the browser went away) closes the socket
    // without a reply; without this the caller's await never settles and node exits silently.
    conn.on('close', () => { if (!buf.includes('\n')) reject(new Error('the browser-tools daemon closed the connection without replying; run the command again')); });
    conn.write(JSON.stringify(msg) + '\n');
  });
}

/** List page targets. */
export async function listTargets() {
  const conn = await ensureDaemon();
  const res = await sendRaw(conn, { id: 1, cmd: 'list' });
  if (!res.ok) throw new Error(res.error);
  return JSON.parse(res.result);
}

/** Short stable handle for a target — first 8 chars of its targetId. */
export function shortId(target) {
  return (target.targetId || '').slice(0, 8).toUpperCase();
}

/** Format a tab for user-facing lists. */
export function formatTarget(t) {
  const idle = t.idleMs != null ? `   (idle ${formatIdle(t.idleMs)})` : '';
  const name = t.name ? ` "${t.name}"` : '';
  return `  [${shortId(t)}]${name}  ${t.title || '(untitled)'}${idle}\n            ${t.url}`;
}

export function formatIdle(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return `${Math.floor(ms / 1000)}s`;
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 ? (m % 60) + 'm' : ''}`;
}

/**
 * Find a target by query. Matches (case-insensitive):
 *   - a tab name given at open (exact)
 *   - targetId prefix (stable across navigations)
 *   - URL substring
 *   - title substring
 * Errors with a disambiguating tab list on zero or multiple matches.
 */
export async function findTarget(query) {
  const targets = await listTargets();
  if (targets.length === 0) throw new Error('No page targets found');
  if (!query) return targets.at(-1);

  const q = query.toLowerCase();
  const named = targets.find(t => t.name && t.name.toLowerCase() === q);
  if (named) return named;
  const matches = targets.filter(t =>
    t.targetId?.toLowerCase().startsWith(q) ||
    t.url?.toLowerCase().includes(q) ||
    t.title?.toLowerCase().includes(q)
  );

  if (matches.length === 1) return matches[0];

  const list = targets.map(formatTarget).join('\n');
  if (matches.length === 0) {
    throw new Error(`No target matches "${query}". Available tabs:\n${list}`);
  }
  const hits = matches.map(formatTarget).join('\n');
  throw new Error(
    `Query "${query}" matches ${matches.length} tabs. Use a more specific substring or the [ID]:\n${hits}`
  );
}

/** Send a command to a tab. */
export async function run(query, cmd, args = []) {
  const target = query ? await findTarget(query) : await findTarget();
  const conn = await ensureDaemon();
  const res = await sendRaw(conn, { id: 1, cmd, target: target.targetId, args });
  if (!res.ok) throw new Error(res.error);
  return res.result;
}

/** Open a tab in a window of its own; returns { targetId, existed }.
 *  name: a tab already open under that name is returned as is (existed: true).
 *  bounds: {left, top, width, height} places the window there, in the background.
 *  loggedOut: the tab opens in a browser context without the profile's cookies (daemon.js). */
export async function openTab(url, { name = null, bounds = null, loggedOut = false } = {}) {
  const conn = await ensureDaemon();
  const res = await sendRaw(conn, { id: 1, cmd: 'open', args: [url || 'about:blank', JSON.stringify({ name, bounds, loggedOut })] });
  if (!res.ok) throw new Error(res.error);
  return JSON.parse(res.result);
}

/** Close a tab by targetId. */
export async function closeTab(targetId) {
  const conn = await ensureDaemon();
  const res = await sendRaw(conn, { id: 1, cmd: 'closetab', args: [targetId] });
  if (!res.ok) throw new Error(res.error);
}

/** Send a command to a tab by targetId directly (no query resolution). */
export async function runDirect(targetId, cmd, args = []) {
  const conn = await ensureDaemon();
  const res = await sendRaw(conn, { id: 1, cmd, target: targetId, args });
  if (!res.ok) throw new Error(res.error);
  return res.result;
}

/** Stop the daemon and wait until it has let go of the socket, so the next command
 *  starts a fresh one instead of reaching the one shutting down. */
export async function stop() {
  try {
    const conn = await connectSocket();
    await sendRaw(conn, { id: 1, cmd: 'stop' });
  } catch {}
  for (let i = 0; i < 30 && existsSync(SOCK_PATH); i++) await sleep(100);
}
