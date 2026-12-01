#!/usr/bin/env node
// Conta os posts de um perfil do Instagram numa janela de datas, navegando como uma pessoa no navegador logado:
// abre o perfil, abre os destaques pela capa, rola a grade e depois a aba Reels com eventos reais de roda.
// Não chama API nenhuma: lê só as respostas que a própria página busca. Não baixa mídia.
// Uso: ig-contar.mjs -t=<tab> <handle> <desde ISO> <ate ISO, exclusivo> <out.json> [--roda=300,800]
// Saída: contagens da grade (imagem, vídeo, carrossel e os slides de cada tipo), dos reels que só estão na aba
// Reels (a data sai do pk: o id do Instagram carrega o milissegundo do upload) e das stories de destaque na janela.
import { run } from './lib/client.js';
import fs from 'node:fs';
const args = process.argv.slice(2);
const opt = k => args.find(a => a.startsWith(`--${k}=`))?.split('=')[1];
const tab = args.find(a => a.startsWith('-t='))?.slice(3);
const [handle, desdeIso, ateIso, out] = args.filter(a => !a.startsWith('-'));
if (!out) { console.log('Uso: ig-contar.mjs -t=<tab> <handle> <desde ISO> <ate ISO> <out.json> [--roda=min,max]'); process.exit(1); }
const [rodaMin, rodaMax] = (opt('roda') || '300,800').split(',').map(Number);
const DESDE = Date.parse(desdeIso) / 1000, ATE = Date.parse(ateIso) / 1000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pausa = (a, b) => sleep(a + Math.random() * (b - a));
const t0 = Date.now();

// Gancho: cada resposta JSON que a página recebe é resumida na própria página (só o que conta).
const HOOK = `(() => { if (window.__ig) return; const ig = window.__ig = { grade: {}, reels: {}, hl: {}, tray: [], nome: null };
 const EP = 1314220021721n; const tsPk = pk => Number(((BigInt(pk) >> 23n) + EP) / 1000n);
 const media = (m, onde) => { const slides = m.carousel_media || [m]; const r = { code: m.code, ts: m.taken_at || tsPk(m.pk), tsPk: tsPk(m.pk),
   user: m.user?.username, coaut: (m.coauthor_producers || []).map(u => u.username), tipo: m.media_type, prod: m.product_type,
   fixo: ((onde === 'grade' ? m.timeline_pinned_user_ids : m.clips_tab_pinned_user_ids) || []).length > 0,
   simg: slides.filter(s => s.media_type === 1).length, svid: slides.filter(s => s.media_type === 2).length };
   if (m.user?.full_name && !ig.nome) ig.nome = m.user.full_name; (onde === 'grade' ? ig.grade : ig.reels)[m.code] = r };
 const walk = (o, f, d = 0) => { if (!o || typeof o !== 'object' || d > 40) return; if (f(o)) return; for (const k in o) walk(o[k], f, d + 1) };
 const ler = t => { if (!t || t.length < 100 || (t[0] !== '{' && t[0] !== '[')) return; let o; try { o = JSON.parse(t) } catch (e) { return }
  if (t.includes('user_timeline_graphql_connection')) walk(o, x => { if (x.code && x.pk && x.taken_at) { media(x, 'grade'); return true } });
  if (t.includes('clips_connection')) walk(o, x => { if (x.clips_connection) { for (const e of x.clips_connection.edges || []) { const m = e.node?.media || e.node; if (m?.code && m.pk) media(m, 'reels') } return true } });
  if (t.includes('reels_media')) walk(o, x => { if (typeof x.id === 'string' && x.id.startsWith('highlight:') && Array.isArray(x.items)) {
    ig.hl[x.id] = { titulo: x.title, itens: x.items.map(i => [i.taken_at, i.media_type]) }; return true } });
  if (t.includes('"highlights"') && t.includes('highlight:')) walk(o, x => { if (x.highlights?.edges) { ig.tray = x.highlights.edges.map(e => ({ id: e.node.id, titulo: e.node.title, capa: ((e.node.cover_media?.cropped_image_version?.url || '').split('?')[0].split('/').pop()) })); return true } }) };
 const of = window.fetch; window.fetch = async (...a) => { const r = await of(...a); try { r.clone().text().then(ler) } catch (e) {}; return r };
 const os = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function (...a) { this.addEventListener('load', () => { try { ler(this.responseText) } catch (e) {} }); return os.apply(this, a) };
 document.addEventListener('DOMContentLoaded', () => { for (const s of document.querySelectorAll('script[type="application/json"]')) ler(s.textContent) }); })()`;

const ev = async js => JSON.parse(await run(tab, 'eval', [js]));
// Uma navegação completa (volta ao perfil depois de um destaque) zera o gancho: o acumulado fica aqui fora.
const acc = { grade: {}, reels: {}, hl: {}, tray: [], nome: null };
const estado = async () => { const e = await lerPagina();
  for (const p of e.grade) acc.grade[p.code] = p; for (const r of e.reels) acc.reels[r.code] = r; Object.assign(acc.hl, e.hl);
  if (e.tray.length) acc.tray = e.tray; acc.nome ||= e.nome;
  return { ...e, grade: Object.values(acc.grade), reels: Object.values(acc.reels), hl: acc.hl, tray: acc.tray, nome: acc.nome }; };
const lerPagina = () => ev(`JSON.stringify({ grade: Object.values(window.__ig?.grade || {}), reels: Object.values(window.__ig?.reels || {}), hl: window.__ig?.hl || {}, tray: window.__ig?.tray || [], nome: window.__ig?.nome, url: location.href,
  txt: (document.querySelector('main') || document.body).innerText.slice(0, 400) })`);
const roda = (dy = 1500) => run(tab, 'raw', ['Input.dispatchMouseEvent', JSON.stringify({ type: 'mouseWheel', x: 640, y: 520, deltaX: 0, deltaY: dy + Math.round(Math.random() * 500) })]);
const clica = async (x, y) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await run(tab, 'raw', ['Input.dispatchMouseEvent', JSON.stringify({ type, x, y, button: 'left', clickCount: 1 })]); };
const tecla = async (key, code, kc) => { for (const type of ['keyDown', 'keyUp']) await run(tab, 'raw', ['Input.dispatchKeyEvent', JSON.stringify({ type, key, code, windowsVirtualKeyCode: kc })]); };
// Para quando 3 itens não fixados já são anteriores à janela (a ordem não é estrita: post agendado sai fora do lugar).
const passou = itens => itens.filter(i => !i.fixo && i.ts < DESDE).length >= 3;
const res = { handle, status: 'ok', avisos: [] };
const tempo = {}; let tMarca = Date.now();
const marca = () => { const d = Math.round((Date.now() - tMarca) / 100) / 10; tMarca = Date.now(); return d; };
// Rola com a roda e espera a página trazer a próxima leva (até 3 s), depois uma pausa curta de pessoa.
// Para quando passou do começo da janela ou quando 4 roladas seguidas não trazem nada (fim do perfil ou bloqueio).
async function rolar(campo) {
  let parado = 0;
  for (let i = 0; i < 300; i++) {
    let s = await estado();
    if (passou(s[campo])) return;
    const antes = s[campo].length;
    await roda(2200);
    let cresceu = false;
    for (let k = 0; k < 12 && !cresceu; k++) { await sleep(250); cresceu = (await estado())[campo].length > antes; }
    parado = cresceu ? 0 : parado + 1;
    if (parado >= 4) {
      const velho = Math.min(...(await estado())[campo].filter(x => !x.fixo).map(x => x.ts));
      if (velho >= DESDE) res.avisos.push(`${campo} parou em ${antes} itens, o mais antigo de ${new Date(velho * 1000).toISOString().slice(0, 10)}`);
      return;
    }
    await pausa(rodaMin, rodaMax);
  }
}

const gancho = await run(tab, 'injecton', [HOOK]);
await run(tab, 'nav', [`https://www.instagram.com/${handle}/`]);
await run(tab, 'raw', ['Page.bringToFront', '{}']);
let s;
for (let i = 0; i < 20; i++) {
  await sleep(500); s = await estado();
  if (s.grade.length && i >= 4) break;
  if (/isn't available|não está disponível|could not be found/i.test(s.txt)) { res.status = 'inexistente'; break; }
  if (/This account is private|Esta conta é privada/i.test(s.txt)) { res.status = 'privado'; break; }
}
if (res.status === 'ok' && !s.grade.length) res.status = s.txt.trim() ? 'sem-posts' : 'nao-carregou';
res.nome = s.nome;
tempo.perfil = marca();

if (res.status === 'ok') {
  // 1. Destaques: clica a capa do primeiro destaque ainda não lido; o player busca esse e prefetcha os seguintes.
  for (let tent = 0; tent < 40; tent++) {
    s = await estado();
    const falta = s.tray.map((h, i) => ({ ...h, i })).filter(h => !s.hl[h.id]);
    if (!falta.length) break;
    const alvo = falta[0];
    // A bandeja é virtualizada: "Next" mostra mais capas e recicla as primeiras, então a posição não serve.
    // A capa se acha pelo arquivo da imagem (o mesmo da resposta da bandeja) ou pelo título.
    const ACHA = `(() => { const capa = ${JSON.stringify(alvo.capa)}, titulo = ${JSON.stringify((alvo.titulo || '').trim())};
      const lis = [...document.querySelectorAll('ul li')].filter(l => l.querySelector('[role="button"] img') && l.getBoundingClientRect().height < 200);
      const li = lis.find(l => capa && [...l.querySelectorAll('img')].some(i => i.src.includes(capa))) || lis.find(l => titulo && l.innerText.trim() === titulo);
      if (!li) { const n = [...document.querySelectorAll('button,[role="button"]')].find(b => b.getAttribute('aria-label') === 'Next'); if (!n) return JSON.stringify({ fim: true });
        const q = n.getBoundingClientRect(); return JSON.stringify({ next: { x: q.x + q.width / 2, y: q.y + q.height / 2 } }) }
      const e = li.querySelector('[role="button"]'); const b = e.getBoundingClientRect();
      if (b.x < 0 || b.right > innerWidth) { e.scrollIntoView({ block: 'nearest', inline: 'center' }); return JSON.stringify({ rolou: true }) }
      return JSON.stringify({ x: b.x + b.width / 2, y: b.y + b.height / 2 }) })()`;
    let pos = null;
    for (let k = 0; k < 25; k++) {
      const r = await ev(ACHA);
      if (r.x) { pos = r; break; }
      if (r.fim) break;
      if (r.next) await clica(r.next.x, r.next.y);
      await pausa(500, 900);
    }
    if (!pos) { res.avisos.push(`capa do destaque ${alvo.i + 1} (${alvo.titulo}) não achada`); break; }
    await pausa(400, 900);
    await clica(pos.x, pos.y);
    for (let k = 0; k < 16 && !(await estado()).hl[alvo.id]; k++) await sleep(400);
    await pausa(1500, 2500); // o prefetch dos destaques seguintes chega logo depois
    await tecla('Escape', 'Escape', 27);
    await pausa(700, 1200);
    if (!(await ev('JSON.stringify(location.pathname)')).startsWith(`/${handle}`)) { await run(tab, 'nav', [`https://www.instagram.com/${handle}/`]); await sleep(3000); }
    if (!(await estado()).hl[alvo.id]) { res.avisos.push(`destaque ${alvo.titulo} não carregou`); break; }
  }

  // 2. Grade: rola até passar do começo da janela.
  tempo.destaques = marca();
  await rolar('grade');
  tempo.grade = marca();

  // 3. Aba Reels: clica a aba e rola até passar do começo da janela.
  await run(tab, 'eval', ['window.scrollTo({ top: 0 }); 0']); await pausa(500, 900);
  const aba = await ev(`(() => { const a = document.querySelector('a[href="/${handle}/reels/"]'); if (!a) return JSON.stringify(null); const b = a.getBoundingClientRect(); return JSON.stringify({ x: b.x + b.width / 2, y: b.y + b.height / 2 }) })()`);
  if (aba) await clica(aba.x, aba.y); else await run(tab, 'nav', [`https://www.instagram.com/${handle}/reels/`]);
  await pausa(1500, 2500);
  await rolar('reels');
  tempo.reels = marca();
  s = await estado();
}

const naJanela = ts => ts >= DESDE && ts < ATE;
const grade = s.grade.filter(p => naJanela(p.ts));
const naGrade = new Set(s.grade.map(p => p.code));
const soReels = s.reels.filter(r => !naGrade.has(r.code) && naJanela(r.tsPk));
const stories = Object.values(s.hl).flatMap(h => h.itens).filter(([ts]) => naJanela(ts));
res.grade = { posts: grade.length, imagem: grade.filter(p => p.tipo === 1).length, video: grade.filter(p => p.tipo === 2).length,
  carrossel: grade.filter(p => p.tipo === 8).length, slides_imagem: grade.reduce((a, p) => a + p.simg, 0), slides_video: grade.reduce((a, p) => a + p.svid, 0),
  coautoria: grade.filter(p => p.user !== handle).length, lidos: s.grade.length };
res.so_reels = { reels: soReels.length, lidos: s.reels.length };
res.destaques = { tray: s.tray.length, lidos: Object.keys(s.hl).length, comJanela: Object.values(s.hl).filter(h => h.itens.some(([ts]) => naJanela(ts))).length,
  stories_imagem: stories.filter(([, t]) => t === 1).length, stories_video: stories.filter(([, t]) => t === 2).length };
res.codigos = [...grade.map(p => p.code), ...soReels.map(r => r.code)];
res.segundos = Math.round((Date.now() - t0) / 1000);
res.tempo = tempo;
await run(tab, 'raw', ['Page.removeScriptToEvaluateOnNewDocument', JSON.stringify({ identifier: gancho })]);
fs.writeFileSync(out, JSON.stringify(res, null, 1));
console.log(`${handle}: ${res.status} | grade ${res.grade.posts} (img ${res.grade.imagem}, vid ${res.grade.video}, car ${res.grade.carrossel}) | só reels ${res.so_reels.reels} | stories ${res.destaques.stories_imagem + res.destaques.stories_video} em ${res.destaques.comJanela}/${res.destaques.tray} destaques | ${res.segundos}s (${Object.entries(tempo).map(([k, v]) => k + ' ' + v).join(', ')})${res.avisos.length ? ' | ' + res.avisos.join('; ') : ''}`);
process.exit(0);
