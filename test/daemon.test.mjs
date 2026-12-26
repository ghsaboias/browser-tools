#!/usr/bin/env node
// The daemon's hold on its socket, in a runtime dir of its own so the daemon in use is untouched. It
// attaches to the live browser and opens one tab, which it closes. Run: node test/daemon.test.mjs
import { spawn, spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, statSync } from 'fs';
import net from 'net';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = mkdtempSync(join(tmpdir(), 'bt-daemon-'));
const PAGE = process.env.CLOSED_TAB_PAGE || 'https://www.gov.br/capes/pt-br/assuntos/noticias';
const SOCK = join(base, 'browser-tools', 'browser.sock');
const env = { ...process.env, XDG_RUNTIME_DIR: base };
mkdirSync(dirname(SOCK));

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const daemons = [];
function startDaemon() {
  const child = spawn(process.execPath, [join(ROOT, 'lib', 'daemon.js')], { env, stdio: 'ignore' });
  daemons.push(child);
  return child;
}
const alive = (child) => child.exitCode === null && child.signalCode === null;
const running = () => daemons.filter(alive);
const answers = () => new Promise(res => {
  const conn = net.connect(SOCK);
  conn.on('connect', () => { conn.destroy(); res(true); });
  conn.on('error', () => res(false));
});
async function until(cond, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await cond()) return true;
  return false;
}
/** A socket file nobody listens on, as a killed daemon leaves it. */
function leaveDeadSocket() {
  rmSync(SOCK, { force: true });
  spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(SOCK)}, () => process.kill(process.pid, 'SIGKILL'))`]);
}

let failed = 0;
async function check(label, fn) {
  try { await fn(); console.log(`ok   ${label}`); }
  catch (e) { failed++; console.log(`FAIL ${label}\n     ${e.message}`); }
  for (const child of running()) child.kill('SIGKILL');
  await until(() => running().length === 0, 3000);
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const request = (cmd, extra = {}) => new Promise((res, rej) => {
  const conn = net.connect(SOCK); let buf = '';
  conn.on('error', rej);
  conn.on('data', (d) => { buf += d; if (buf.includes('\n')) { conn.end(); res(JSON.parse(buf)); } });
  conn.write(JSON.stringify({ id: 1, cmd, ...extra }) + '\n');
});

try {
  await check('a command sent to a tab that just closed fails at once, not after the CDP timeout', async () => {
    startDaemon();
    expect(await until(answers, 15000), 'no daemon answers');
    const { targetId } = JSON.parse((await request('open', { args: ['about:blank', '{}'] })).result);
    // A page with a renderer of its own takes a moment to go, which is when Chrome stops answering.
    await request('nav', { target: targetId, args: [PAGE] });
    await request('closetab', { args: [targetId] });
    const start = Date.now();
    const res = await request('url', { target: targetId });
    const took = Date.now() - start;
    console.log(`     answered in ${took} ms: ${res.error}`);
    expect(!res.ok, 'a closed tab answered');
    expect(took < 5000, `took ${took} ms`);
  });

  await check('three daemons started at once over a dead socket leave one, and it answers', async () => {
    leaveDeadSocket();
    for (let i = 0; i < 3; i++) startDaemon();
    expect(await until(answers, 15000), 'no daemon answers');
    await until(() => running().length === 1, 12000);
    expect(running().length === 1, `${running().length} daemons running`);
    expect(await answers(), 'the daemon left does not answer');
  });

  await check('a daemon started while another answers exits and leaves its socket alone', async () => {
    startDaemon();
    expect(await until(answers, 15000), 'no daemon answers');
    const { ino } = statSync(SOCK);
    const second = startDaemon();
    expect(await until(() => !alive(second), 12000), 'the second daemon stayed');
    expect(statSync(SOCK).ino === ino, 'the socket was replaced');
    expect(await answers(), 'the first daemon no longer answers');
  });

  await check('a daemon whose socket was taken over exits, and the new socket stays', async () => {
    const orphan = startDaemon();
    expect(await until(answers, 15000), 'no daemon answers');
    rmSync(SOCK);
    const owner = net.createServer().listen(SOCK);
    await until(answers, 2000);
    expect(await until(() => !alive(orphan), 12000), 'the orphan stayed');
    expect(await answers(), 'the orphan removed the new socket on its way out');
    await new Promise(r => owner.close(r));
  });
} finally {
  for (const child of running()) child.kill('SIGKILL');
  rmSync(base, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
