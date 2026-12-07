#!/usr/bin/env node
// Completa o feed.json do ig-capture.mjs com os reels que só existem na aba Reels do perfil. Um reel publicado
// sem "mostrar na grade do perfil" não aparece na grade que o ig-capture.mjs rola (Ricardo Campos, 09/11/2026:
// 5 posts na grade entre 16/08 e 05/10, e dezenas de reels de campanha só na aba Reels).
// Uso: ig-reels.mjs -t=<tab> <handle> <since YYYY-MM-DD> <until YYYY-MM-DD> <feed.json>
// A aba Reels não traz data: o código do post é o id em base 64 e cresce com o tempo, então a janela sai dos
// códigos do feed.json (o post mais novo antes de <since> e o mais velho depois de <until>). Rola a aba até
// passar do início da janela, lê a página de cada reel da janela que falta no feed.json (como visitante, e pela conta o
// que o visitante não vê ou não conseguiu ler; veja abaixo) e grava os itens no mesmo formato, com `so_reels: true`. Sai com 3 quando algum
// reel ficou sem leitura, e lista os códigos. Guarda o feed da grade em <feed>.grade.json na primeira vez.
import { run } from './lib/client.js';
import { execFileSync } from 'node:child_process';
import { scrollFeed } from './lib/scroll.js';
import { paceFrom } from './lib/human.js';
import fs from 'node:fs';
const args = process.argv.slice(2);
const tab = args.find(a => a.startsWith('-t='))?.slice(3);
// --conta-sem-teto, de quando a leitura pela conta tinha teto, ainda é aceito e não faz nada.
const [arroba, since, until, feedPath] = args.filter(a => !a.startsWith('-t=') && a !== '--conta-sem-teto');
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
// Fixados antigos ficam fora da conta: os limites são o post da grade mais novo antes da janela e o mais velho depois
// dela, cortados pela própria data: o código do post é o id, e id >> 23 são os ms desde 1314220021721 (o envio, até
// 22 min antes do taken_at; daí um dia de folga antes e dois depois). A grade sozinha não basta: sem post antes de
// <since>, Osmar Terra (04/12/2026) pediu os dados dos 1.443 reels da vida; sem post depois de <until>, Paulo Bilynskyj
// (05/12/2026) mandou ao ig-anon.mjs os 447 reels de 26/07 a 02/12 (252 na janela), e Bruno Lima, que põe quase tudo só
// na aba Reels (o post da grade mais novo antes da janela era antigo), 601.
const id_de = ms => BigInt(ms - 1314220021721) << 23n;
const lo_data = id_de(Date.parse(since + 'T03:00:00Z') - 86400000), hi_data = id_de(Date.parse(until + 'T03:00:00Z') + 2 * 86400000);
const lo = antes[0] > lo_data ? antes[0] : lo_data, hi = depois[0] < hi_data ? depois[0] : hi_data;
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
let codes = [], last = 0, stale = 0, completa = false;
for (let i = 0; i < 400; i++) {
  codes = JSON.parse(await run(tab, 'eval', [COLETA]));
  const abaixo = codes.filter(c => pk(c) < lo).length;
  process.stdout.write(`\r${handle}: ${codes.length} reels na aba, ${abaixo} antes da janela   `);
  // Até 3 reels fixados podem ser antigos: só para quando 6 já passaram do início da janela.
  if (abaixo >= 6) { completa = true; break; }
  stale = codes.length === last ? stale + 1 : 0; last = codes.length;
  // A última página chega antes de os links dela entrarem na tela: o fim vale na primeira rolagem que não traz reel novo.
  if (stale >= 1 && JSON.parse(await run(tab, 'eval', ['JSON.stringify(window.__reelsFim === true)']))) { console.log('\nfim da aba Reels: o Instagram diz que não há mais reels'); completa = true; break; }
  if (stale >= 10) { console.log('\nparou de carregar a aba Reels: a janela está visível?'); break; }
  const t0 = Date.now();
  try { await scrollFeed(tab, 1600, { releitura: 0.1 }); }
  catch (e) { console.log(`\n${e.message}: a aba não voltou para a frente; nada foi gravado.`); process.exit(1); }
  await paceFrom(2250, t0);
}
const faltam = codes.filter(c => !tem.has(c) && pk(c) > lo && pk(c) < hi);
console.log(`\n${handle}: ${codes.length} reels listados, ${faltam.length} na janela e fora do feed.json`);
// Os dados de cada reel que falta vêm da página do post, primeiro como visitante, por HTTP no lwcloud (ig-read-posts.py, sem
// aba: a aba deslogada levava segundos por reel e caía no meio, 06/12/2026); a conta só rola
// a aba Reels e abre a página do reel que o visitante não vê, como quem olha, sem um pedido à API por reel: o
// /api/v1/media/<id>/info/ pela conta, um por reel (138 de Ricardo Campos, 1.443 de Osmar Terra), levou à suspensão da
// conta em 04/12/2026. O visitante não vê o reel restrito (os de maus-tratos a animais de Bruno Lima, 05/12/2026: 10 na
// janela, nem o imginn os lista), e esse sai da página do post na aba logada (ig-anon.mjs --codigos), um a cada ~6 s, como
// quem assiste; o ig-anon.mjs para no primeiro sinal de bloqueio. A aba Reels não serve no lugar: o lote que ela carrega traz código,
// capa e contagens, sem data, legenda nem vídeo.
const ler = (comando, saida) => {
  let rc = 0;
  try { execFileSync(comando[0], comando.slice(1), { stdio: ['ignore', 'inherit', 'inherit'] }); }
  catch (e) { rc = e.status; /* 2: algum post ficou sem dados, os que vieram estão no arquivo */ }
  let itens = []; try { itens = JSON.parse(fs.readFileSync(saida, 'utf8')); fs.rmSync(saida); } catch {}
  return { itens, rc };
};
const novos = [];
let sem_leitura = faltam, caiu = false;
if (faltam.length) {
  const saida = `${feedPath}.reels-deslogado.json`;
  const v = ler(['python3', new URL('./ig-read-posts.py', import.meta.url).pathname, `--out=${saida}`, '--sem-espera', ...faltam], saida);
  novos.push(...v.itens);
  sem_leitura = faltam.filter(c => !v.itens.some(p => p.code === c));
  console.log(`\n${handle}: ${v.itens.length} de ${faltam.length} reels lidos como visitante`);
  // Se a leitura como visitante caiu (o Instagram barrou o lwcloud e o Pi, ou o ssh não chegou), o que falta vai também à
  // aba logada, sem esperar o IP voltar: a espera de 1, 2 e 4 min por deputado não compensava (decisão do Guilherme,
  // 07/12/2026, quando o lwcloud ficou barrado e o Pi fora do ar a rodada inteira e os agentes leram 117 reels assim).
  caiu = v.rc !== 0 && v.rc !== 2;
  if (sem_leitura.length) {
    const saida = `${feedPath}.reels-conta.json`;
    const c = ler(['node', new URL('./ig-anon.mjs', import.meta.url).pathname, `-t=${tab}`, `--codigos=${sem_leitura.join(',')}`, '--pausa=6000', saida], saida);
    if (c.rc === 4) console.log(`\n${handle}: o Instagram barrou a conta no meio da leitura; o resto fica sem leitura`);
    novos.push(...c.itens);
    sem_leitura = sem_leitura.filter(k => !c.itens.some(p => p.code === k));
    console.log(`\n${handle}: ${c.itens.length} reels lidos na página do post pela conta (${caiu ? 'a leitura como visitante caiu' : 'restritos ao visitante'})`);
  }
}
for (const p of novos) p.so_reels = true;
if (sem_leitura.length)
  console.log(`\n${handle}: ${sem_leitura.length} reels sem leitura (nem como visitante nem pela conta; rode o ig-reels.mjs de novo): ${sem_leitura.join(' ')}`);
const naJanela = novos.filter(p => p.taken_at.slice(0, 10) >= since && p.taken_at.slice(0, 10) <= until);
if (!fs.existsSync(feedPath + '.grade.json')) fs.copyFileSync(feedPath, feedPath + '.grade.json');
fs.writeFileSync(feedPath, JSON.stringify([...feed, ...novos], null, 1));
console.log(`\n${handle}: ${novos.length} reels acrescentados a ${feedPath} (${naJanela.length} de ${since} a ${until}), ${sem_leitura.length} sem leitura`);
if (!completa) console.log(`${handle}: a aba Reels não chegou ao início da janela; os reels mais antigos não foram listados. Rode o ig-reels.mjs de novo com a janela visível.`);
process.exit(sem_leitura.length || !completa ? 3 : 0);
