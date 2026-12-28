"""오늘 체육 뭐 하지 — 클라우드 수집기 (GitHub Actions에서 매일 실행).
PC의 run_api_v.ps1과 같은 동작: queue.tsv의 영상을 무료 Gemini API로 보고 정리해 out/api_out_cloud.jsonl에 쌓는다.
- 키는 저장소 Secrets의 GEMINI_API_KEY_PE(환경 변수)로만 받는다. 파일에 쓰지 않는다.
- 처리한 영상(성공·403 건너뜀·계속 실패)은 done.txt에 적어 다시 시도하지 않는다.
- 모든 무료 모델이 하루 한도에 걸리거나, 대기열이 비거나, 시간 예산이 끝나면 멈춘다.
"""
import json, os, sys, time, urllib.request, urllib.error
W = os.path.dirname(os.path.abspath(__file__))
KEY = os.environ.get('GEMINI_API_KEY_PE', '').strip()
if not KEY:
    print('GEMINI_API_KEY_PE 비밀값이 없어 건너뜁니다.'); sys.exit(0)
MODELS = os.environ.get('PE_MODELS', 'gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',')
BUDGET = float(os.environ.get('PE_BUDGET_MIN', '330')) * 60
system = open(os.path.join(W, 'skill_v4v.md'), encoding='utf-8').read().split('---', 1)[1].strip()
ASK = ('위 영상을 직접 보고(화면) 지시문 양식의 TSV 코드 블록 하나로 정리해 줘. 머리글 1줄 + 영상 1줄(videoId: {v}). '
       '자막·말 설명이 거의 없는 영상일 수 있어. 화면에서 실제로 확인되는 진행 순서·동작·대형·교구만 근거로 basis=영상으로 써. '
       '화면으로 확인되지 않는 점수·인원·시간 숫자나 승패 규칙은 지어내지 말고 비워 둬. quote에는 [mm:ss] 그 장면에서 보이는 것을 짧게 적어. '
       '말 설명(자막·음성)이 있으면 basis=자막으로 쓰고 quote에 실제 대사를 옮겨. 판단할 수 없으면 videoId, basis=불가, note=확인 불가만 써.')
OUT = os.path.join(W, 'out', 'api_out_cloud.jsonl')
DONE = os.path.join(W, 'done.txt')
LOG = os.path.join(W, 'out', 'collect.log')
T0 = time.time()

def log(m):
    line = time.strftime('%m-%d %H:%M:%S ', time.gmtime(time.time() + 9 * 3600)) + m
    print(line, flush=True)
    with open(LOG, 'a', encoding='utf-8') as f: f.write(line + '\n')

def call(v, model):
    body = {'systemInstruction': {'parts': [{'text': system}]},
            'contents': [{'role': 'user', 'parts': [{'text': f'1번 영상 videoId={v}'},
                {'fileData': {'fileUri': f'https://www.youtube.com/watch?v={v}'}, 'videoMetadata': {'fps': 1}},
                {'text': ASK.format(v=v)}]}],
            'generationConfig': {'temperature': 0.2}}
    req = urllib.request.Request(f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
        data=json.dumps(body).encode(), headers={'Content-Type': 'application/json', 'x-goog-api-key': KEY})
    with urllib.request.urlopen(req, timeout=300) as r: return json.loads(r.read().decode())

def mark_done(v):
    with open(DONE, 'a', encoding='utf-8') as f: f.write(v + '\n')

done = set(l.strip() for l in open(DONE, encoding='utf-8') if l.strip())
rows = [l.rstrip('\n').split('\t') for l in open(os.path.join(W, 'queue.tsv'), encoding='utf-8')][1:]
todo = [r for r in rows if r and r[0].strip() and r[0].strip() not in done]
log(f'대기열 {len(todo)}개 (이미 처리 {len(done)})')
mi = 0; n = 0; f403 = 0; keyfail = False
for r in todo:
    if time.time() - T0 > BUDGET: log('시간 예산 끝 → 다음 실행 때 이어서'); break
    if mi >= len(MODELS): break
    v = r[0].strip(); dur = r[3] if len(r) > 3 else ''
    d = None; t0 = time.time(); model = MODELS[mi]; forbid = False
    while mi < len(MODELS) and d is None:
        model = MODELS[mi]; daily = False; busy = False; code = 0
        for att in range(4):
            try:
                d = call(v, model); break
            except urllib.error.HTTPError as e:
                code = e.code; msg = e.read().decode(errors='replace')
                log(f'HTTP {code} {model} {v} try {att}')
                if code not in (429,) and msg: log('  사유: ' + ' '.join(msg.split())[:240])
                if code in (401, 402):
                    # 키·결제·프로젝트 문제 — 영상 탓이 아니므로 건너뜀 목록에 넣지 않고 오늘은 멈춤
                    log(f'HTTP {code} → 키/프로젝트 확인 필요. 대기열은 그대로 두고 멈춤'); keyfail = True; break
                if code == 403: forbid = True; break
                if code == 429:
                    if 'PerDay' in msg or 'per day' in msg.lower(): daily = True; break
                    time.sleep(65); continue
                if code >= 500: busy = True; time.sleep(20 * (att + 1)); continue
                break
            except Exception as e:
                log(f'ERR {v} {str(e)[:120]}'); busy = True; time.sleep(20)
        if keyfail: break
        if d is None and code == 429: daily = True
        if d is None and forbid:
            for alt in MODELS[mi + 1:]:
                try: d = call(v, alt); model = alt; break
                except Exception: log(f'HTTP alt {alt} {v}')
            if d is None:
                f403 += 1; mark_done(v); done.add(v); log(f'403 건너뜀 {v} (연속 {f403})')
                if f403 >= 3: log('403이 3번 연달아 남 → 키 확인 필요'); mi = len(MODELS)
            break
        if d is None:
            if daily:
                mi += 1
                if mi < len(MODELS): log(f'-> 다음 모델 {MODELS[mi]}')
            else:
                if busy:
                    for alt in MODELS[mi + 1:]:
                        try: d = call(v, alt); model = alt; break
                        except Exception: log(f'HTTP alt {alt} {v}')
                if d is None:
                    # 같은 영상을 매일 다시 시도해 한도를 낭비하지 않도록 건너뜀 목록에 넣음
                    mark_done(v); done.add(v); log(f'건너뜀 {v}')
                break
    if keyfail: break
    if d is None: continue
    txt = ''.join(p.get('text', '') for c in d.get('candidates', []) for p in c.get('content', {}).get('parts', []))
    if '```' in txt:
        seg = txt.split('```', 2)[1]; txt = seg.split('\n', 1)[1] if '\n' in seg else seg
    L = [x.rstrip('\r') for x in txt.strip().split('\n') if x.strip()]
    head = L[0] if L else ''
    row = next((x for x in L[1:] if x.split('\t')[0].strip() == v), '')
    u = d.get('usageMetadata', {})
    rec = {'vid': v, 'tsv': head + '\n' + row if row else '', 'usage': {'promptTokenCount': u.get('promptTokenCount'), 'candidatesTokenCount': u.get('candidatesTokenCount')},
           'model': model, 'dur': dur, 'n': 1, 't': time.time(), 'src': 'cloud'}
    with open(OUT, 'a', encoding='utf-8') as o: o.write(json.dumps(rec, ensure_ascii=False) + '\n')
    mark_done(v); done.add(v); n += 1; f403 = 0
    sec = time.time() - t0
    log(f'{n} {model} {v} {sec:.0f}s {"ok" if row else "empty"}')
    time.sleep(max(0, 7 - sec))
if mi >= len(MODELS): log('모든 무료 모델이 오늘 한도에 걸림 → 내일 다시')
log(f'끝: 이번에 {n}개 정리')
