#!/usr/bin/env node
// Completa o feed.json do ig-capture.mjs com os reels que só existem na aba Reels do perfil. Um reel publicado
// sem "mostrar na grade do perfil" não aparece na grade que o ig-capture.mjs rola (Ricardo Campos, 09/11/2026:
// 5 posts na grade entre 16/08 e 05/10, e dezenas de reels de campanha só na aba Reels).
// Uso: ig-reels.mjs -t=<tab> <handle> <since YYYY-MM-DD> <until YYYY-MM-DD> <feed.json>
// A aba Reels não traz data: o código do post é o id em base 64 e cresce com o tempo, então a janela sai dos
// códigos do feed.json (o post mais novo antes de <since> e o mais velho depois de <until>). Rola a aba até
// passar do início da janela, pede /api/v1/media/<id>/info/ de cada reel da janela que falta no feed.json (um
// pedido a cada 1,5 a 2,5 s) e grava os itens no mesmo formato, com `so_reels: true`.
// (Desde 04/12/2026 os dados de cada reel vêm da página do post aberta como visitante; veja abaixo.) Guarda o feed da grade
// em <feed>.grade.json na primeira vez.
import { run, openTab, shortId } from './lib/client.js';
import { execFileSync } from 'node:child_process';
import { scrollFeed } from './lib/scroll.js';
import { paceFrom } from './lib/human.js';
import fs from 'node:fs';
const args = process.argv.slice(2);
const tab = args.find(a => a.startsWith('-t='))?.slice(3);
const [arroba, since, until, feedPath] = args.filter(a => !a.startsWith('-t='));
// O Instagram devolve o username em minúsculas; o @ recebido pode vir com maiúsculas.
const handle = arroba?.toLowerCase();
if (!feedPath) { console.log('Uso: ig-reels.mjs -t=<tab> <handle> <since> <until> <feed.json>'); process.exit(1); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const pk = c => { let n = 0n; for (const ch of c) n = n * 64n + BigInt(A.indexOf(ch)); return n; };
const feed = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
const own = feed.filter(p => p.user === handle && !p.so_reels);
const antes = own.filter(p => p.taken_at.slice(0, 10) < since).map(p => pk(p.code)).sort((a, b) => (a < b ? 1 : -1));
const depois = own.filter(p => p.taken_at.slice(0, 10) > until).map(p => pk(p.code)).sort((a, b) => (a < b ? -1 : 1));
// Fixados antigos ficam fora da conta: o limite de baixo é o post mais novo antes da janela. Sem post da grade antes de
// <since> (a grade que o Instagram para de carregar antes da janela), o limite sai da própria data: o código do post é o
// id, e id >> 23 são os ms desde 1314220021721 (o envio, até 22 min antes do taken_at; daí um dia de folga). Sem isso, Osmar Terra (04/12/2026) pediu os dados dos 1.443 reels da vida.
const lo = antes[0] ?? BigInt(Date.parse(since + 'T03:00:00Z') - 86400000 - 1314220021721) << 23n, hi = depois[0] ?? null;
const tem = new Set(feed.map(p => p.code));

// Cada página da aba Reels é um fetch__XDTUserDict.clips_connection, e a última traz page_info.has_next_page = false.
const FIM_HOOK = `(() => { if (window.__reelsFim !== undefined) return; window.__reelsFim = false;
 const ver = t => { if (!t || !t.includes('clips_connection')) return; for (const line of t.split('\\n')) { try { const c = JSON.parse(line)?.data?.fetch__XDTUserDict?.clips_connection; if (c?.page_info?.has_next_page === false) window.__reelsFim = true } catch (e) {} } };
 const of = window.fetch; window.fetch = async (...a) => { const r = await of(...a); try { r.clone().text().then(ver) } catch(e){}; return r };
 const os = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function(...a){ this.addEventListener('load', () => { try { ver(this.responseText) } catch(e){} }); return os.apply(this, a) }; })()`;
await run(tab, 'injecton', [FIM_HOOK]);
await run(tab, 'nav', [`https://www.instagram.com/${handle}/reels/`]);
await sleep(4000);
await run(tab, 'eval', ['window.__reels = new Set(); 0']);
const COLETA = `(() => { for (const a of document.querySelectorAll('a[href*="/reel/"]')) { const m = a.href.match(/\\/reel\\/([^\\/]+)/); if (m) window.__reels.add(m[1]) } return JSON.stringify([...window.__reels]) })()`;
let codes = [], last = 0, stale = 0;
for (let i = 0; i < 400; i++) {
  codes = JSON.parse(await run(tab, 'eval', [COLETA]));
  const abaixo = codes.filter(c => pk(c) < lo).length;
  process.stdout.write(`\r${handle}: ${codes.length} reels na aba, ${abaixo} antes da janela   `);
  // Até 3 reels fixados podem ser antigos: só para quando 6 já passaram do início da janela.
  if (lo > 0n && abaixo >= 6) break;
  stale = codes.length === last ? stale + 1 : 0; last = codes.length;
  // A última página chega antes de os links dela entrarem na tela: o fim vale na primeira rolagem que não traz reel novo.
  if (stale >= 1 && JSON.parse(await run(tab, 'eval', ['JSON.stringify(window.__reelsFim === true)']))) { console.log('\nfim da aba Reels: o Instagram diz que não há mais reels'); break; }
  if (stale >= 10) { console.log('\nparou de carregar a aba Reels: a janela está visível?'); break; }
  const t0 = Date.now();
  try { await scrollFeed(tab, 1600, { releitura: 0.1 }); }
  catch (e) { console.log(`\n${e.message}: a aba não voltou para a frente; nada foi gravado.`); process.exit(1); }
  await paceFrom(2250, t0);
}
const faltam = codes.filter(c => !tem.has(c) && pk(c) > lo && (hi === null || pk(c) < hi));
console.log(`\n${handle}: ${codes.length} reels listados, ${faltam.length} na janela e fora do feed.json`);
const INFO = id => `(async () => { const csrf = (document.cookie.match(/csrftoken=([^;]+)/) || [])[1];
 const r = await fetch('/api/v1/media/${id}/info/', { headers: { 'x-ig-app-id': '936619743392459', 'x-csrftoken': csrf, 'x-requested-with': 'XMLHttpRequest', 'x-asbd-id': '359341' }, credentials: 'include' });
 if (!r.ok) return JSON.stringify({ erro: r.status });
 const o = (await r.json()).items?.[0]; if (!o) return JSON.stringify({ erro: 'sem item' });
 const best = v => { const c = (v?.image_versions2?.candidates || []).slice().sort((a, b) => b.width - a.width)[0]; return c?.url || null };
 return JSON.stringify({ code: o.code, taken_at: new Date(o.taken_at * 1000).toISOString(), user: o.user?.username, coauthors: (o.coauthor_producers || []).map(u => u.username), media_type: o.media_type, product_type: o.product_type, caption: o.caption?.text || '', slides: (o.carousel_media || [o]).map(s => ({ media_type: s.media_type, image: best(s), video: (s.video_versions || [])[0]?.url || null, duration: s.video_duration || null })), so_reels: true }) })()`;
// Os dados de cada reel que falta vêm da página do post aberta como visitante, numa aba deslogada (ig-anon.mjs --codigos):
// a conta só rola a aba Reels, como quem olha, e não faz um pedido à API por reel. Até 04/12/2026 cada reel era um
// /api/v1/media/<id>/info/ pela conta (138 de Ricardo Campos, 1.443 de Osmar Terra), e a conta foi suspensa naquele dia.
// O reel que a página deslogada não mostra (restrito por idade, por exemplo) vai pelo /info/ da conta, como antes.
const novos = [], erros = [];
let lidos = [];
// A conta só pede o reel que a página deslogada não mostrou, e só quando a leitura como visitante terminou (código 0 ou 2) e
// deixou poucos de fora. Em 05/12/2026 a aba deslogada sumiu no primeiro reel de Mário Motta, o ig-anon.mjs caiu com
// "No target matches", e os 111 reels iam todos pela conta, o padrão que a suspendeu em 04/12; parado em 25.
let visitante = true;
if (faltam.length) {
  const { targetId } = await openTab(undefined, { name: 'ig-anon', loggedOut: true });
  const saida = `${feedPath}.reels-deslogado.json`;
  try {
    execFileSync('node', [new URL('./ig-anon.mjs', import.meta.url).pathname, `-t=${shortId({ targetId })}`, `--codigos=${faltam.join(',')}`, saida], { stdio: ['ignore', 'ignore', 'inherit'] });
  } catch (e) { visitante = e.status === 2; /* 2: algum post ficou sem dados, os que vieram estão no arquivo */ }
  try { lidos = JSON.parse(fs.readFileSync(saida, 'utf8')); fs.rmSync(saida); } catch { lidos = []; }
  console.log(`${handle}: ${lidos.length} de ${faltam.length} reels lidos como visitante`);
}
for (const p of lidos) novos.push({ ...p, so_reels: true });
const sem_visitante = faltam.filter(c => !lidos.some(p => p.code === c));
const PELA_CONTA_MAX = Math.max(5, Math.ceil(faltam.length / 10));
const pela_conta = visitante && sem_visitante.length <= PELA_CONTA_MAX ? sem_visitante : [];
if (sem_visitante.length && !pela_conta.length)
  console.log(`\n${handle}: ${sem_visitante.length} reels sem leitura como visitante (${visitante ? `mais que ${PELA_CONTA_MAX}` : 'o ig-anon.mjs caiu'}); nenhum vai pela conta. Rode o ig-reels.mjs de novo.`);
for (const [i, c] of pela_conta.entries()) {
  let it;
  try { it = JSON.parse(await run(tab, 'eval', [INFO(pk(c).toString())])); } catch (e) { it = { erro: e.message }; }
  if (it.erro) { erros.push(`${c}: ${it.erro}`); if (it.erro === 429 || it.erro === 401) { console.log(`\nInstagram respondeu ${it.erro}: parando`); break; } }
  else novos.push(it);
  process.stdout.write(`\r${handle}: ${i + 1}/${pela_conta.length} reels pedidos pela conta, ${erros.length} erros   `);
  await paceFrom(2000);
}
const naJanela = novos.filter(p => p.taken_at.slice(0, 10) >= since && p.taken_at.slice(0, 10) <= until);
if (!fs.existsSync(feedPath + '.grade.json')) fs.copyFileSync(feedPath, feedPath + '.grade.json');
fs.writeFileSync(feedPath, JSON.stringify([...feed, ...novos], null, 1));
console.log(`\n${handle}: ${novos.length} reels acrescentados a ${feedPath} (${naJanela.length} de ${since} a ${until}), ${erros.length} erros${erros.length ? ': ' + erros.slice(0, 5).join('; ') : ''}`);
process.exit(sem_visitante.length && !pela_conta.length ? 3 : 0);
