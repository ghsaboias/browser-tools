#!/usr/bin/env node
// Captura os posts de um perfil do Instagram sem conta: numa aba deslogada (browser-open.js --logged-out), lista os
// códigos dos posts e dos reels pelo imginn.com, um espelho do Instagram que pagina o perfil inteiro sem login, e lê cada
// post da janela por HTTP, como visitante, no lwcloud e no Pi (ig-read-posts.py): a página do post no instagram.com traz
// tudo num <script type="application/json">: data, legenda, coautores, cada slide do carrossel e o endereço do vídeo.
// O Instagram deslogado mostra só os 12 posts mais recentes do perfil e recusa a página seguinte da grade
// ("Unauthorized logged out query"); a página de cada post ele mostra. Um fetch dela de dentro da aba devolve só a casca;
// pedida de fora, com a impressão digital do Chrome, vem inteira.
// Uso: ig-anon.mjs -t=<aba deslogada> <handle> <since YYYY-MM-DD> <until YYYY-MM-DD> <out.json>
//      ig-anon.mjs -t=<aba> --codigos=<code>,<code>... [--pausa=<ms>] <out.json>   (só esses posts, abertos na aba dada:
//      o ig-reels.mjs passa a aba logada para o reel que o visitante não vê)
// Grava o mesmo formato do ig-capture.mjs (code, taken_at, user, coauthors, media_type, product_type, caption, slides),
// com `so_reels: true` no reel que o imginn lista só na aba Reels, como o ig-reels.mjs. Entram os posts da janela e os
// dois mais novos antes dela, que provam que a listagem passou do início da janela.
import { run } from './lib/client.js';
import { paceFrom } from './lib/human.js';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
const tab = args.find(a => a.startsWith('-t='))?.slice(3);
const codigos = args.find(a => a.startsWith('--codigos='))?.slice(10).split(',').filter(Boolean);
// --pausa=<ms>: o intervalo médio entre dois posts (1,5 s por padrão); o ig-reels.mjs passa um maior quando lê pela conta.
const PAUSA = +(args.find(a => a.startsWith('--pausa='))?.slice(8) || 1500);
const pos = args.filter(a => !a.startsWith('-t=') && !a.startsWith('--codigos=') && !a.startsWith('--pausa='));
const [arroba, since, until, out] = codigos ? [null, null, null, pos[0]] : pos;
if (!out) { console.log('Uso: ig-anon.mjs -t=<aba deslogada> <handle> <since> <until> <out.json> | -t=<aba deslogada> --codigos=<c>,<c> <out.json>'); process.exit(1); }
const handle = arroba ? arroba.toLowerCase() : codigos.join(',');
const sleep = ms => new Promise(r => setTimeout(r, ms));
// O código do post é o id em base 64, e id >> 23 são os ms desde 1314220021721 (o envio, até 22 min antes do taken_at).
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const quando = c => { let n = 0n; for (const ch of c.slice(0, 11)) n = n * 64n + BigInt(A.indexOf(ch)); return new Date(Number(n >> 23n) + 1314220021721).toISOString(); };
const DIA = 86400000;
const cortes = [];
// O imginn lista também códigos longos (39 caracteres), de compartilhamento privado, que não abrem para um visitante nem
// são posts da grade; o código de um post tem de 10 a 12 caracteres.
const post_publico = c => /^[A-Za-z0-9_-]{10,12}$/.test(c);
const inicio = since && new Date(Date.parse(since) - DIA).toISOString(), fim = until && new Date(Date.parse(until) + 2 * DIA).toISOString();

async function abrir(url) {
  await run(tab, 'nav', [url]);
  // O imginn mostra o desafio do Cloudflare ("Just a moment...") na primeira visita e quando recebe pedidos demais. Ele se
  // resolve sozinho num navegador de verdade, às vezes em minutos: espera até 3 min, recarregando a página a cada minuto.
  for (let i = 0; i < 120; i++) {
    const t = await run(tab, 'eval', ['document.title']);
    if (!/just a moment|um momento/i.test(t)) return;
    if (i && i % 40 === 0) await run(tab, 'nav', [url]);
    await sleep(1500);
  }
  throw new Error(`${url}: o desafio do Cloudflare não passou em 3 min`);
}

// Um perfil listado por vez no imginn, entre todos os processos da máquina: com quatro deputados ao mesmo tempo o imginn
// respondia 429 e mostrava o desafio do Cloudflare (rodada de 04/12/2026 (f)). A trava é um diretório com o pid de quem a
// tem; a de um processo morto é retomada. A leitura dos posts no instagram.com não passa por ela.
const TRAVA = `${process.env.HOME}/.cache/ig-anon-imginn.lock`;
async function comTrava(f) {
  fs.mkdirSync(`${process.env.HOME}/.cache`, { recursive: true });
  for (;;) {
    try { fs.mkdirSync(TRAVA); break; } catch {}
    let dono = 0; try { dono = +fs.readFileSync(`${TRAVA}/pid`, 'utf8'); } catch {}
    let vivo = false; try { if (dono) { process.kill(dono, 0); vivo = true; } } catch {}
    if (dono && !vivo) { fs.rmSync(TRAVA, { recursive: true, force: true }); continue; }
    await sleep(2000);
  }
  fs.writeFileSync(`${TRAVA}/pid`, String(process.pid));
  const soltar = () => fs.rmSync(TRAVA, { recursive: true, force: true });
  process.once('exit', soltar);
  try { return await f(); } finally { soltar(); process.removeListener('exit', soltar); }
}

// Uma aba do imginn (posts ou reels): a primeira página vem no HTML, as seguintes de /api/<tipo>/ com o cursor do botão
// "More". Para quando quatro códigos já passaram do início da janela (até três fixados no topo podem ser antigos) ou
// quando o imginn diz que não há mais.
async function listar(url, api) {
  await abrir(url);
  const prim = JSON.parse(await run(tab, 'eval', [`JSON.stringify({ codes: [...new Set([...document.querySelectorAll('a[href*="/p/"]')].map(a => a.getAttribute('href').split('/p/')[1].split('/')[0]))], more: document.querySelector('.load-more') ? { ...document.querySelector('.load-more').dataset } : null, nada: /no posts|isn't available|private/i.test(document.body.innerText) })`]));
  const codes = [...prim.codes];
  let more = prim.more, paginas = 1;
  const antigos = () => codes.filter(c => quando(c) < inicio).length;
  while (more?.cursor && antigos() < 4) {
    const t0 = Date.now();
    const q = Object.entries(more).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    let j = null, status = 0;
    for (let tentativa = 0; tentativa < 4 && !j; tentativa++) {
      const r = JSON.parse(await run(tab, 'eval', [`fetch('/api/${api}/?${q}&hl=en').then(async r => JSON.stringify({ s: r.status, t: await r.text() }))`]));
      status = r.s;
      try { j = r.s === 200 ? JSON.parse(r.t) : null; } catch { j = null; }
      if (!j) { process.stdout.write(`\n${handle}: /api/${api}/ respondeu ${r.s}, de novo em ${5 * (tentativa + 1)} s`); await sleep(5000 * (tentativa + 1)); }
    }
    // A aba Reels do imginn pode acabar num 404 permanente antes do fim do perfil: em lu.carminatti (04/12/2026) a 8ª página,
    // dos reels de 30/09 para trás, deu 404 em todas as tentativas, também 45 s depois. A grade continua inteira; o que se
    // perde são os reels fora da grade anteriores ao corte, e o aviso diz até onde a aba Reels foi lida.
    if (!j && api === 'reels' && status === 404) {
      const corte = codes.map(quando).sort()[0]?.slice(0, 10) || '-';
      console.log(`\naviso: ${handle}: a aba Reels do imginn parou em ${corte} (404); reels fora da grade anteriores a ${corte} não foram listados`);
      cortes.push(corte);
      break;
    }
    if (!j) throw new Error(`/api/${api}/ não respondeu em quatro tentativas`);
    codes.push(...(j.items || []).map(i => i.code).filter(Boolean));
    paginas++;
    process.stdout.write(`\r${handle} ${api}: ${codes.length} códigos, mais antigo ${codes.map(quando).sort()[0]?.slice(0, 10)}   `);
    more = j.hasNext && j.cursor ? { ...more, cursor: j.cursor } : null;
    await paceFrom(2000, t0);
  }
  console.log(`\n${handle} ${api}: ${codes.length} códigos em ${paginas} páginas${more ? '' : ', fim do perfil'}`);
  return codes;
}

// A página do post no instagram.com deslogado: o nó com code e taken_at do próprio post, no mesmo formato do
// ig-capture.mjs (a duração do vídeo vem de video_duration ou do manifesto DASH).
// A conta 16+ (Keit Lima, 06/12/2026) mostra ao visitante, em todo post, "People under 16 can't see this content. This account
// has set limits on who can see its profile and content." O aviso é do perfil, não do post: o primeiro basta para mandar todos
// os que faltam à leitura pela conta (ig-reels.mjs), em vez de tentar cada um três vezes, uns 70 s por post.
const LIMITE_CONTA_FONTE = String.raw`under 1[68] can.t see|set limits on who can see|menos de 1[68] anos n[aã]o podem ver|limites? (para|de) quem pode ver`;
const LER = c => `(() => { const LIMITE_CONTA = new RegExp(${JSON.stringify(LIMITE_CONTA_FONTE)}, 'i'); const best = v => { const c = (v?.image_versions2?.candidates || []).slice().sort((a, b) => b.width - a.width)[0]; return c?.url || null };
 const dash = s => { const d = /mediaPresentationDuration="PT(?:([\\d.]+)H)?(?:([\\d.]+)M)?(?:([\\d.]+)S)?"/.exec(s.video_dash_manifest || ''); return d ? (+d[1] || 0) * 3600 + (+d[2] || 0) * 60 + (+d[3] || 0) || null : null };
 let achado = null; const walk = o => { if (achado || !o || typeof o !== 'object') return; if (o.code === ${JSON.stringify(c)} && o.taken_at && o.user) { achado = o; return } for (const k in o) walk(o[k]) };
 for (const s of document.querySelectorAll('script[type="application/json"]')) { if (achado) break; if (!s.textContent.includes(${JSON.stringify(c)})) continue; try { walk(JSON.parse(s.textContent)) } catch (e) {} }
 if (!achado) return JSON.stringify({ falta: true, titulo: document.title, texto: document.body.innerText.slice(0, 160), restrito: /age-restricted|restri[cç][aã]o de idade|restrito por idade/i.test(document.body.innerText) || LIMITE_CONTA.test(document.body.innerText), limite_conta: LIMITE_CONTA.test(document.body.innerText), bloqueio: /\\/(challenge|accounts\\/(login|suspended))/.test(location.pathname) || /try again later|tente novamente mais tarde|restrict certain activity|restringimos determinadas atividades/i.test(document.body.innerText) });
 const o = achado; return JSON.stringify({ code: o.code, taken_at: new Date(o.taken_at * 1000).toISOString(), user: o.user?.username, coauthors: (o.coauthor_producers || []).map(u => u.username), media_type: o.media_type, product_type: o.product_type, caption: o.caption?.text || '', slides: (o.carousel_media || [o]).map(s => ({ media_type: s.media_type, image: best(s), video: (s.video_versions || [])[0]?.url || null, duration: s.video_duration || dash(s) || null })) }) })()`;

async function post(c) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    await run(tab, 'nav', [`https://www.instagram.com/p/${c}/`]);
    for (let i = 0; i < 6; i++) {
      const r = JSON.parse(await run(tab, 'eval', [LER(c)]));
      if (!r.falta) return r;
      if (/página não está disponível|page isn't available|not available/i.test(r.texto)) return { indisponivel: c };
      // O reel restrito por idade mostra ao visitante só o aviso "Age-restricted content ... Log in to continue".
      if (r.restrito) return { restrito: c, limite_conta: r.limite_conta };
      // Login, desafio, suspensão ou "tente novamente mais tarde": a conta (ou o IP) foi barrada, e insistir piora.
      if (r.bloqueio) return { bloqueio: c };
      await sleep(1000);
    }
    process.stdout.write(`\n${handle}: ${c} sem dados na página, de novo em ${10 * (tentativa + 1)} s`);
    await sleep(10000 * (tentativa + 1));
  }
  return null;
}

let pedir, naGrade;
if (codigos) { pedir = codigos; naGrade = new Set(codigos); }
else {
  const [grade, reels] = await comTrava(async () => [await listar(`https://imginn.com/${handle}/`, 'posts'), await listar(`https://imginn.com/reels/${handle}/`, 'reels')]);
  naGrade = new Set(grade);
  const todos = [...new Set([...grade, ...reels])].filter(post_publico);
  const janela = todos.filter(c => quando(c) >= inicio && quando(c) <= fim);
  const antes = todos.filter(c => quando(c) < inicio).sort((a, b) => quando(b).localeCompare(quando(a))).slice(0, 2);
  pedir = [...janela, ...antes];
  console.log(`${handle}: ${janela.length} códigos na janela (${janela.filter(c => !naGrade.has(c)).length} só na aba Reels) e ${antes.length} antes dela`);
  // Os posts listados vêm por HTTP, como visitante, no lwcloud e no Pi (ig-read-posts.py): a aba deslogada daqui fica só
  // com o imginn, que pede um navegador por causa do Cloudflare. Abrir cada post na aba levava segundos e caía com ela.
  const http = `${out}.http.json`;
  let rc = 0;
  try { execFileSync('python3', [new URL('./ig-read-posts.py', import.meta.url).pathname, `--out=${http}`, ...pedir], { stdio: ['ignore', 'inherit', 'inherit'] }); }
  catch (e) { rc = e.status; }
  let lidos = []; try { lidos = JSON.parse(fs.readFileSync(http, 'utf8')); fs.rmSync(http); } catch {}
  const itens = lidos.map(p => naGrade.has(p.code) ? p : { ...p, so_reels: true });
  const sem = pedir.filter(c => !itens.some(p => p.code === c));
  fs.writeFileSync(out, JSON.stringify(itens, null, 1));
  const own = itens.filter(p => p.user === handle);
  console.log(`\n${handle}: ${itens.length} itens gravados em ${out}; mais antigo ${own.map(p => p.taken_at).sort()[0]?.slice(0, 10) || '-'}` +
    (sem.length ? `; SEM DADOS: ${sem.join(' ')}` : '') + (cortes.length ? `; aviso: aba Reels lida só até ${cortes.join(' ')}` : ''));
  process.exit(rc === 4 ? 4 : sem.length ? 2 : 0);
}
// --codigos: a página de cada post aberta na aba dada, que é a logada quando o ig-reels.mjs lê pela conta o reel que o
// visitante não vê.
const itens = [], faltaram = [], indisponiveis = [], restritos = [];
let bloqueado = false;
for (const [k, c] of pedir.entries()) {
  const t0 = Date.now();
  const r = await post(c);
  if (r?.bloqueio) { console.log(`\n${handle}: o Instagram barrou a leitura em ${c} (login, desafio ou "tente mais tarde"); parando`); faltaram.push(...pedir.slice(k)); bloqueado = true; break; }
  if (r?.indisponivel) indisponiveis.push(c);
  else if (r?.limite_conta) {
    restritos.push(...pedir.slice(k));
    console.log(`\n${handle}: o perfil limita quem o vê (16+); os ${pedir.length - k} posts que faltam vão à leitura pela conta`);
    break;
  }
  else if (r?.restrito) restritos.push(c);
  else if (!r) faltaram.push(c);
  else itens.push(naGrade.has(c) ? r : { ...r, so_reels: true });
  process.stdout.write(`\r${handle}: ${k + 1}/${pedir.length} posts lidos, ${faltaram.length} sem dados   `);
  await paceFrom(PAUSA, t0);
}
fs.writeFileSync(out, JSON.stringify(itens, null, 1));
const own = itens.filter(p => codigos || p.user === handle);
console.log(`\n${handle}: ${itens.length} itens gravados em ${out}; mais antigo ${own.map(p => p.taken_at).sort()[0]?.slice(0, 10) || '-'}` +
  (indisponiveis.length ? `; indisponíveis: ${indisponiveis.join(' ')}` : '') + (restritos.length ? `; restritos por idade (só com conta): ${restritos.join(' ')}` : '') + (faltaram.length ? `; SEM DADOS: ${faltaram.join(' ')}` : '') +
  (cortes.length ? `; aviso: aba Reels lida só até ${cortes.join(' ')}` : ''));
process.exit(bloqueado ? 4 : faltaram.length || restritos.length ? 2 : 0);
