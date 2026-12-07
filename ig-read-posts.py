#!/usr/bin/env python3
# Lê posts do Instagram como visitante, por HTTP, sem navegador: o HTML da página do post, pedido com a impressão digital
# do Chrome (curl_cffi), traz o nó do post num <script type="application/json">, o mesmo que o ig-anon.mjs lê numa aba
# deslogada. Substitui a navegação de uma aba por post, que levava segundos e caía com a aba. A consulta GraphQL que o
# yt-dlp usa (PolarisLoggedOutDesktopWWWPostRootContentQuery) não serve: tem limite próprio, mais curto, e em 06/12/2026
# seguia em "Rate limit exceeded" 15 min depois de uma rajada, quando a página do post respondia normalmente.
#
# Uso: ig-read-posts.py --out=<arquivo.json> [--pausa=<s>] [--sem-espera] [--local [--ultimo]] <code> [<code>...]
#
# Grava o formato do ig-capture.mjs (code, taken_at, user, coauthors, media_type, product_type, caption, slides com
# media_type, image, video e duration). slides[].video é o MP4 com imagem e som, não o áudio separado: os agentes
# tiram quadros dele para ver quem fala e ler o texto queimado no vídeo.
#
# Roda no lwcloud e, quando o Instagram barra o IP dele, no Pi: sem --local, manda o próprio código ao Python do yt-dlp de
# cada máquina de IG_READ_HOSTS ("lwcloud pi" por padrão) pelo ssh (o curl_cffi vem com ele, scripts/update-ytdlp.sh), e a
# seguinte lê o que a anterior não leu por barreira. Os pedidos ao Instagram saem desses IPs, e não do IP do Mac, onde vive
# a conta logada (decisão do Guilherme, 06/12/2026). O Pi só serve longe de casa: em casa ele divide o IP com o Mac. Só a
# última máquina espera o IP voltar (1, 2 e 4 min); as outras passam a vez na primeira barreira. Com --sem-espera a última
# também passa a vez na hora: quem chama tem outra leitura para o resto (o ig-reels.mjs, a aba logada).
#
# Sem rajada: um pedido por vez em toda a máquina (trava em ~/.cache/ig-read-posts.pace), com --pausa segundos em média
# entre dois (2 por padrão, de 0,75 a 1,25 vezes isso). Em 06/12/2026, 365 pedidos em 90 s, oito ao mesmo tempo, deram
# "Rate limit exceeded" (1675004) a tudo que veio depois.
#
# Sai com 0 quando leu todos; 2 quando algum ficou de fora (restrito ao visitante, indisponível ou sem dados), e os que
# vieram estão no arquivo; 4 quando o Instagram barrou todos os IPs, com o resto listado.
import json, os, random, re, subprocess, sys, time

args = sys.argv[1:]
opt = lambda nome: next((a.split('=', 1)[1] for a in args if a.startswith(f'--{nome}=')), None)
LOCAL = '--local' in args
ULTIMO = '--ultimo' in args
SEM_ESPERA = '--sem-espera' in args
OUT = opt('out')
PAUSA = float(opt('pausa') or 2)
codes = [a for a in args if not a.startswith('--')]
if not codes or (not LOCAL and not OUT):
    sys.exit('Uso: ig-read-posts.py --out=<arquivo.json> [--pausa=<s>] [--sem-espera] [--local] <code> [<code>...]')

if not LOCAL:
    hosts = os.environ.get('IG_READ_HOSTS', 'lwcloud pi').split()
    opcoes = [a for a in args if a.startswith('--pausa=')]
    itens, resto, fora = [], codes, []
    for n, host in enumerate(hosts):
        ultimo = n == len(hosts) - 1
        with open(os.path.abspath(__file__), 'rb') as fonte:
            r = subprocess.run(['ssh', '-o', 'ConnectTimeout=10', host, ' '.join(['~/.local/share/uv/tools/yt-dlp/bin/python -I - --local', *(['--ultimo'] if ultimo and not SEM_ESPERA else []), *opcoes, *resto])],
                               stdin=fonte, stdout=subprocess.PIPE)
        try: res = json.loads(r.stdout)
        except ValueError: res = None
        if res is None: print(f'ig-read-posts.py: {host} não devolveu JSON (código {r.returncode})', file=sys.stderr)
        else: itens += res['itens']; fora += res['restritos'] + res['indisponiveis'] + (res['faltaram'] if not res['barrado'] else [])
        if res and not res['barrado']: resto = []; break
        resto = res['faltaram'] if res else resto
        if not ultimo: print(f'ig-read-posts.py: {host} barrado; os {len(resto)} que faltam vão ao {hosts[n + 1]}', file=sys.stderr)
    with open(OUT, 'w') as f: json.dump(itens, f, ensure_ascii=False, indent=1)
    sys.exit(4 if resto else 2 if fora else 0)

import fcntl
from curl_cffi import requests

log = lambda *a: print(*a, file=sys.stderr, flush=True)
A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
def media_id(c):
    n = 0
    for ch in c[:11]: n = n * 64 + A.index(ch)
    return str(n)

TRAVA = os.path.expanduser('~/.cache/ig-read-posts.pace')
os.makedirs(os.path.dirname(TRAVA), exist_ok=True)
def vez():
    """Espera a vez deste pedido entre todos os processos da máquina: o arquivo guarda quando o próximo pode sair."""
    with open(TRAVA, 'a+') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        try: proximo = float(f.read() or 0)
        except ValueError: proximo = 0
        agora = time.time()
        if proximo > agora: time.sleep(proximo - agora)
        f.seek(0); f.truncate(); f.write(str(time.time() + PAUSA * random.uniform(0.75, 1.25))); f.flush()


def achar(o, c):
    """O nó do próprio post (code, taken_at e user) em qualquer ponto do JSON, como o ig-anon.mjs acha na página."""
    pilha = [o]
    while pilha:
        x = pilha.pop()
        if isinstance(x, dict):
            if x.get('code') == c and x.get('taken_at') and x.get('user'): return x
            pilha.extend(x.values())
        elif isinstance(x, list): pilha.extend(x)
    return None

def duracao(s):
    d = re.search(r'mediaPresentationDuration="PT(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?"', s.get('video_dash_manifest') or '')
    return (float(d[1] or 0) * 3600 + float(d[2] or 0) * 60 + float(d[3] or 0)) or None if d else None

def maior(s):
    cands = sorted((s.get('image_versions2') or {}).get('candidates') or [], key=lambda v: -(v.get('width') or 0))
    return cands[0]['url'] if cands else None

def item(o):
    from datetime import datetime, timezone
    return {'code': o['code'], 'taken_at': datetime.fromtimestamp(o['taken_at'], timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
            'user': (o.get('user') or {}).get('username'), 'coauthors': [u.get('username') for u in o.get('coauthor_producers') or []],
            'media_type': o.get('media_type'), 'product_type': o.get('product_type'), 'caption': (o.get('caption') or {}).get('text') or '',
            'slides': [{'media_type': s.get('media_type'), 'image': maior(s), 'video': ((s.get('video_versions') or [{}])[0]).get('url'),
                        'duration': s.get('video_duration') or duracao(s)} for s in (o.get('carousel_media') or [o])]}

s = requests.Session(impersonate='chrome')

def pagina(c):
    """O HTML da página do post, que traz o mesmo nó num <script type="application/json">, e o aviso quando é restrito."""
    vez()
    r = s.get(f'https://www.instagram.com/p/{c}/')
    if r.status_code in (401, 429) or re.search(r'/accounts/login|/challenge', r.url): return 'limite', None
    for bloco in re.findall(r'<script type="application/json"[^>]*>(.*?)</script>', r.text, re.S):
        if c not in bloco: continue
        try: o = achar(json.loads(bloco), c)
        except ValueError: continue
        if o: return 'ok', o
    # Sem o post, a página é a de erro (PolarisErrorRoot), e as props dela dizem por quê. O perfil 16+ dá
    # "failure_reason":"MA","restricted_age":16 em todo post (Keit Lima, 06/12/2026), o aviso "People under 16 can't see this
    # content" que o navegador mostra; outro motivo, ou nenhum, fica sem dados e vai à leitura pela conta no ig-reels.mjs.
    erro = re.search(r'"failure_reason":("?[^,"]*"?)(?:,"restricted_age":(\d+))?', r.text)
    if erro and erro[1] == '"MA"': return 'limite_conta', None
    if r.status_code == 404 and not erro: return 'indisponivel', None
    # A página sem o post e sem a de erro é a casca que o Instagram serve ao IP que pediu demais.
    if not erro: return 'limite', None
    log(f'{c}: página de erro, failure_reason={erro[1]} restricted_age={erro[2]}')
    return 'sem_dados', None

itens, restritos, indisponiveis, faltaram = [], [], [], []
barrado = None
for k, c in enumerate(codes):
    estado, o = pagina(c)
    espera = 60
    while estado == 'limite' and ULTIMO and espera <= 240:
        log(f'{c}: o Instagram limitou o IP; de novo em {espera} s')
        time.sleep(espera); espera *= 2
        estado, o = pagina(c)
    if estado == 'limite': barrado = c; faltaram += codes[k:]; break
    if estado == 'ok': itens.append(item(o))
    elif estado == 'limite_conta':
        # O perfil 16+ mostra o aviso em todo post (Keit Lima, 06/12/2026): o resto vai inteiro à leitura pela conta.
        restritos += codes[k:]
        log(f'{c}: o perfil limita quem o vê (16+); os {len(codes) - k} que faltam ficam para a conta'); break
    elif estado == 'indisponivel': indisponiveis.append(c)
    else: faltaram.append(c)
    log(f'{k + 1}/{len(codes)} posts lidos, {len(faltaram)} sem dados')

log(f'{len(itens)} itens lidos de {len(codes)}' + (f'; restritos ao visitante (só com conta): {" ".join(restritos)}' if restritos else '')
    + (f'; indisponíveis: {" ".join(indisponiveis)}' if indisponiveis else '') + (f'; SEM DADOS: {" ".join(faltaram)}' if faltaram else '')
    + (f'; o Instagram barrou o IP em {barrado}' if barrado else ''))
print(json.dumps({'itens': itens, 'restritos': restritos, 'indisponiveis': indisponiveis, 'faltaram': faltaram, 'barrado': barrado}, ensure_ascii=False))
