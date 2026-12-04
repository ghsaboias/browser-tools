#!/usr/bin/env node
// Captura o feed de um perfil do Instagram pelo navegador logado: grava as respostas que a
// própria página busca (fetch/XHR) e rola com eventos reais de roda, num ritmo de pessoa,
// até o post mais antigo passar de --since. Uso: ig-capture.mjs -t=<tab> <handle> <since YYYY-MM-DD> <out.json>
import { run } from './lib/client.js';
import { scrollFeed } from './lib/scroll.js';
import { paceFrom } from './lib/human.js';
import fs from 'node:fs';
const args = process.argv.slice(2);
const tab = args.find(a => a.startsWith('-t='))?.slice(3);
const [arroba, since, out] = args.filter(a => !a.startsWith('-t='));
// O Instagram devolve o username em minúsculas; o @ recebido pode vir com maiúsculas.
const handle = arroba.toLowerCase();
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Cada página da grade é uma resposta xdt_api__v1__feed__user_timeline_graphql_connection, e a última traz
// page_info.has_next_page = false: é o fim do perfil, sem esperar rolagens em vão.
const HOOK = `(() => { if (window.__igCap) return; window.__igCap = []; window.__igPag = [];
 const pag = t => { if (!t.includes('user_timeline_graphql_connection')) return; const walk = o => { if (!o || typeof o !== 'object') return; const c = o.xdt_api__v1__feed__user_timeline_graphql_connection; if (c?.page_info) window.__igPag.push({ next: c.page_info.has_next_page, users: [...new Set((c.edges || []).map(e => e.node?.user?.username).filter(Boolean))] }); for (const k in o) walk(o[k]) }; for (const line of t.split('\\n')) { try { walk(JSON.parse(line)) } catch (e) {} } };
 const keep = t => { if (!t) return; if (t.includes('taken_at')) window.__igCap.push(t); pag(t) };
 const of = window.fetch; window.fetch = async (...a) => { const r = await of(...a); try { r.clone().text().then(keep) } catch(e){}; return r };
 const os = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function(...a){ this.addEventListener('load', () => { try { keep(this.responseText) } catch(e){} }); return os.apply(this, a) };
 document.addEventListener('DOMContentLoaded', () => { for (const s of document.querySelectorAll('script[type="application/json"]')) keep(s.textContent) }); })()`;
// A grade do perfil não traz video_duration; a duração vem no mediaPresentationDuration do manifesto DASH (PT68.938591S).
const SUM = `(() => { const m = new Map(); const best = v => { const c = (v?.image_versions2?.candidates || []).slice().sort((a, b) => b.width - a.width)[0]; return c?.url || null };
 const dash = s => { const d = /mediaPresentationDuration="PT(?:([\\d.]+)H)?(?:([\\d.]+)M)?(?:([\\d.]+)S)?"/.exec(s.video_dash_manifest || ''); return d ? (+d[1] || 0) * 3600 + (+d[2] || 0) * 60 + (+d[3] || 0) || null : null };
 const walk = o => { if (!o || typeof o !== 'object') return; if (o.code && o.taken_at) { if (!m.has(o.code)) m.set(o.code, { code: o.code, taken_at: new Date(o.taken_at * 1000).toISOString(), user: o.user?.username, coauthors: (o.coauthor_producers || []).map(u => u.username), media_type: o.media_type, product_type: o.product_type, caption: o.caption?.text || '', slides: (o.carousel_media || [o]).map(s => ({ media_type: s.media_type, image: best(s), video: (s.video_versions || [])[0]?.url || null, duration: s.video_duration || dash(s) || null })) }); return } for (const k in o) walk(o[k]) };
 for (const t of window.__igCap || []) for (const line of t.split('\\n')) { try { walk(JSON.parse(line)) } catch (e) {} }
 return JSON.stringify([...m.values()]) })()`;
await run(tab, 'injecton', [HOOK]);
await run(tab, 'nav', [`https://www.instagram.com/${handle}/`]);
// A janela precisa estar visível (browser-window.js --tile): numa janela minimizada ou coberta o Brave não entrega o
// evento de roda e o feed para de carregar; o scrollFeed então a restaura e a traz para a frente.
await paceFrom(4000);
let last = 0, stale = 0, items = [];
for (let i = 0; i < 200; i++) {
  items = JSON.parse(await run(tab, 'eval', [SUM]));
  const own = items.filter(p => p.user === handle);
  const oldest = own.map(p => p.taken_at).sort()[0] || '9999';
  process.stdout.write(`\r${handle}: ${own.length} posts, mais antigo ${oldest.slice(0, 10)}   `);
  // Até 3 posts fixados no topo podem ser antigos: só para quando 4 já passaram de --since.
  if (own.filter(p => p.taken_at < since).length >= 4) break;
  const pags = JSON.parse(await run(tab, 'eval', ['JSON.stringify(window.__igPag || [])']));
  if (pags.some(g => g.next === false && (g.users.length === 0 || g.users.includes(handle)))) { console.log('\nfim da grade: o Instagram diz que não há mais posts'); break; }
  stale = items.length === last ? stale + 1 : 0; last = items.length;
  if (stale >= 12) { console.log('\nparou de carregar: a janela está visível?'); break; }
  const t0 = Date.now();
  try { await scrollFeed(tab, 1800, { releitura: 0.1 }); }
  catch (e) { console.log(`\n${e.message}: a aba não voltou para a frente; nada foi gravado.`); process.exit(1); }
  await paceFrom(2800, t0);
}
fs.writeFileSync(out, JSON.stringify(items, null, 1));
console.log(`\n${handle}: ${items.length} itens gravados em ${out}`);
process.exit(0);
