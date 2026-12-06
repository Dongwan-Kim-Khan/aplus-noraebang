"""가사 텍스트 + 보컬 스템 → song.json의 줄·낱말 시각 (faster-whisper 낱말 시각 + 글자 맞추기).

진짜 곡(Flow Music)이 오면:
  1) songs/<곡>/ 에 mr.wav(반주)·vocal.wav(보컬)·lyrics.txt(화면 가사: 한 줄 = 화면 한 줄, 낱말은 띄어쓰기) 넣기
  2) python -X utf8 tools/align_lyrics.py <곡> [--model small]
  3) 앱에서 확인하고, 어긋난 줄은 song.json 의 start/end 숫자만 손으로 고치거나 lyricOffset(전체 밀기)로.
whisper는 노래 소리에서 글자를 틀리게 적는 일이 많아서, 받아 적은 글자를 '내 가사' 글자에 맞춰(difflib) 시각만 빌려 온다.
맞춘 글자 비율이 낮은 줄은 끝에 '확인 필요'로 알려 준다.
"""
import argparse, difflib, json, re, wave
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
ap = argparse.ArgumentParser()
ap.add_argument("song")
ap.add_argument("--model", default="small", help="base / small / medium (캐시에 있음)")
ap.add_argument("--vocal", help="기본: song.json의 vocal 또는 vocal.wav")
ap.add_argument("--ignore", action="append", default=[], help="가사에 없는 소리(애드리브·허밍) 구간 '시작-끝'(초), 여러 번 가능")
a = ap.parse_args()
IGN = [tuple(map(float, r.split("-"))) for r in a.ignore]

sdir = APP / "songs" / a.song
lines = [ln.split() for ln in (sdir / "lyrics.txt").read_text(encoding="utf-8").splitlines() if ln.strip()]
sj = sdir / "song.json"
song = json.loads(sj.read_text(encoding="utf-8")) if sj.exists() else {
    "title": a.song, "subtitle": "", "artist": "", "info": [], "mr": "mr.wav", "vocal": "vocal.wav", "lyricOffset": 0.0}
vocal = sdir / (a.vocal or song.get("vocal") or "vocal.wav")

from faster_whisper import WhisperModel  # noqa: E402
import librosa  # noqa: E402  (PyAV 버전 충돌을 피하려고 소리를 배열로 넘김)

audio, _ = librosa.load(str(vocal), sr=16000, mono=True)
model = WhisperModel(a.model, device="cpu", compute_type="int8")
prompt = " ".join(" ".join(l) for l in lines)[:400]
import numpy as np  # noqa: E402
# whisper는 쉰 뒤 첫 낱말이 앞의 무음까지 먹는다 → 보컬 스템 소리 크기로 낱말 앞뒤 무음을 깎는다
hop = 160  # 10ms
rms = np.sqrt(np.convolve(audio ** 2, np.ones(400) / 400, mode="same")[::hop])
thr = 0.12 * np.percentile(rms, 95)
voiced = lambda t: rms[min(len(rms) - 1, max(0, int(t * 100)))] > thr

# 곡 전체를 한 번에 받아쓰면 간주(목소리 없는 긴 구간)에서 whisper가 줄을 건너뛰거나 지어낸다
# → 보컬 스템에서 목소리 나는 덩어리만 잘라 하나씩 받아쓴다(1초 미만 틈은 붙이고, 앞뒤 0.3초 여유)
on = rms > thr
spans, s0 = [], None
for i, x in enumerate(np.append(on, False)):
    if x and s0 is None: s0 = i
    if not x and s0 is not None:
        if i - s0 >= 15: spans.append([s0 / 100, i / 100])
        s0 = None
for g0, g1 in IGN:  # 애드리브 구간은 받아쓰기에서 뺌
    cut = []
    for st, en in spans:
        if en <= g0 or st >= g1: cut.append([st, en]); continue
        if st < g0: cut.append([st, g0])
        if en > g1: cut.append([g1, en])
    spans = cut
chunks = []
for st, en in spans:
    if chunks and st - chunks[-1][1] < 1.0 and not any(chunks[-1][1] <= g0 < st or chunks[-1][1] < g1 <= st for g0, g1 in IGN): chunks[-1][1] = en
    else: chunks.append([st, en])
class _W:  # 덩어리 안 시각 → 곡 시각
    def __init__(self, w, off): self.word, self.start, self.end = w.word, w.start + off, w.end + off
class _S:
    def __init__(self, words): self.words = words
segs = []
for st, en in chunks:
    a0, a1 = max(0.0, st - 0.3), min(len(audio) / 16000, en + 0.3)
    part, _ = model.transcribe(audio[int(a0 * 16000):int(a1 * 16000)], language="ko", word_timestamps=True, initial_prompt=prompt,
                               vad_filter=False, condition_on_previous_text=False)
    for sg in part:
        segs.append(_S([_W(w, a0) for w in (sg.words or [])]))
print(f"목소리 덩어리 {len(chunks)}개: " + " ".join(f"{st:.1f}-{en:.1f}" for st, en in chunks))
def trim(st, en):
    s0, e0 = st, en
    # 낱말 안에 0.3초 넘는 무음이 있으면 그 뒤부터가 진짜 시작 (앞 줄 끝소리에 붙어 시작한 경우)
    run, t, cut = 0, st, None
    while t < en - 0.08:
        if voiced(t):
            if run >= 30:
                cut = t
            run = 0
        else:
            run += 1
        t += 0.01
    if cut is not None:
        st = cut
    while st < en - 0.08 and not voiced(st):
        st += 0.01
    while en > st + 0.08 and not voiced(en - 0.01):
        en -= 0.01
    return (st, en) if st < en - 0.05 else (s0, e0)

hyp = []  # (글자, 시작, 끝)
for seg in segs:
    for w in seg.words or []:
        chars = [c for c in w.word if re.match(r"[가-힣A-Za-z0-9]", c)]
        if not chars:
            continue
        w_start, w_end = trim(w.start, w.end)
        d = (w_end - w_start) / len(chars)
        for k, c in enumerate(chars):
            hyp.append((c, w_start + k * d, w_start + (k + 1) * d))
print(f"whisper 글자 {len(hyp)}개")

ref = []  # (글자, 줄, 낱말)
for li, words in enumerate(lines):
    for wi, w in enumerate(words):
        for c in w:
            if re.match(r"[가-힣A-Za-z0-9]", c):
                ref.append((c, li, wi))
sm = difflib.SequenceMatcher(None, [c for c, *_ in ref], [c for c, *_ in hyp], autojunk=False)
times = [None] * len(ref)
for blk in sm.get_matching_blocks():
    for k in range(blk.size):
        times[blk.a + k] = hyp[blk.b + k][1:]
matched = [t is not None for t in times]
# 못 맞춘 글자: 앞뒤 맞춘 글자 사이를 고르게 나눔
known = [i for i, t in enumerate(times) if t]
if not known:
    raise SystemExit("맞춘 글자가 없음: 보컬 파일·가사를 확인하세요")
for i in range(len(times)):
    if times[i]:
        continue
    prev = max([k for k in known if k < i], default=None)
    nxt = min([k for k in known if k > i], default=None)
    if prev is None:
        t = times[nxt][0] - 0.25 * (nxt - i); times[i] = (t, t + 0.2)
    elif nxt is None:
        t = times[prev][1] + 0.25 * (i - prev - 1); times[i] = (t, t + 0.2)
    else:
        span = (times[nxt][0] - times[prev][1]) / (nxt - prev)
        CH = 0.3  # 못 맞춘 글자 한 자 길이(초) — 앞뒤 사이가 간주처럼 길면 그 사이에 흩뿌리지 않고 붙은 줄 쪽에 붙임
        if span > 0.6 and ref[i][1] == ref[prev][1]:
            t = times[prev][1] + CH * (i - prev - 1); times[i] = (t, min(t + CH, times[nxt][0]))
        elif span > 0.6 and ref[i][1] == ref[nxt][1]:
            t = times[nxt][0] - CH * (nxt - i); times[i] = (max(t, times[prev][1]), t + CH)
        else:
            times[i] = (times[prev][1] + span * (i - prev - 1), times[prev][1] + span * (i - prev))

out_lines, warn = [], []
for li, words in enumerate(lines):
    idx = [i for i, r in enumerate(ref) if r[1] == li]
    ws = []
    for wi, w in enumerate(words):
        wid = [i for i in idx if ref[i][2] == wi]
        if not wid:  # 문장 부호만 있는 낱말
            t = ws[-1]["end"] if ws else times[idx[0]][0]
            ws.append({"text": w, "start": round(t, 3), "end": round(t + 0.05, 3)}); continue
        ws.append({"text": w, "start": round(times[wid[0]][0], 3), "end": round(times[wid[-1]][1], 3)})
    for k in range(1, len(ws)):  # 겹침 정리
        ws[k]["start"] = max(ws[k]["start"], ws[k - 1]["end"])
        ws[k]["end"] = max(ws[k]["end"], ws[k]["start"] + 0.05)
    ratio = sum(matched[i] for i in idx) / max(1, len(idx))
    if ratio < 0.5:
        warn.append(f"  {li + 1}줄 ({ratio:.0%} 맞음): {' '.join(words)}  {ws[0]['start']:.2f}~{ws[-1]['end']:.2f}초")
    out_lines.append({"start": ws[0]["start"], "end": ws[-1]["end"], "words": ws})

song["lines"] = out_lines
if not song.get("end"):
    mr = sdir / song.get("mr", "mr.wav")
    if mr.suffix == ".wav":
        with wave.open(str(mr)) as w:
            song["end"] = round(w.getnframes() / w.getframerate(), 3)
sj.write_text(json.dumps(song, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"저장: {sj}  ({len(out_lines)}줄, 맞춘 글자 {sum(matched)}/{len(ref)})")
if warn:
    print("확인 필요한 줄:"); print("\n".join(warn))
