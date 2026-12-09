"""원곡 보컬 → 노래방 '악보 가이드' 음표 블록(songs/<곡>/notes.json) 만들기.

  D:\\코딩\\영상자동화\\.venv\\Scripts\\python.exe -X utf8 tools/make_notes.py [곡 id ...] [--plot]   (없으면 index.json의 모든 곡)

왜 pitch.json(pitchy)이 아니라 pyin인가: pitchy는 맑은 소리(clarity 0.85)만 잡아서 락·하이 구간처럼 거친 보컬은 막대가 성기게 비거나
엉뚱한 높이(44·78 같은 튄 값)가 찍힌다(love_highrock1 81~92초 실측). pyin(librosa)은 거친 소리도 이어서 따라간다.

하는 일
 1. 보컬 → pyin 음정(10ms 칸) + 소리 크기(RMS)로 '부르는 칸'을 가린다.
 2. 가사 낱말(song.json 시각)을 이웃 낱말 사이 경계(소리 크기가 꺼진 자리로 맞춤)로 나눠 그 안의 부르는 칸을 낱말 몫으로 한다.
 3. 낱말 안에서 한글 글자 하나 = 음절 하나로 나눈다. 나눌 자리는 균등 위치 근처의 '소리가 잠깐 꺼진 곳·음이 바뀐 곳'.
 4. 음절마다 중앙값 음정을 반음으로 맞춘다(= 한 블록). 길이가 길고 음이 뚜렷하게 바뀌면 이어진 블록(글자 없음)으로 쪼갠다.
 5. 옥타브 튐을 이웃 블록 기준으로 바로잡고, 악기 멜로디용 옥타브 이동값(shift)을 정한다.
결과 notes.json: {"v":1,"shift":악기 옥타브 이동(반음),"range":[최저,최고],"blocks":[[시작,끝,MIDI,"글자",플래그],…]}
 플래그: 0 = 보통, 1 = 앞 블록에 이어짐(글자 없음), 2 = 소리를 못 잡아 어림한 자리(점수·악기에서 뺌)
song.json에 "notes": "notes.json" 을 넣는다(앱은 이게 있으면 악보 가이드, 없으면 예전 음정 막대).
"""
import json, re, sys
from pathlib import Path
import numpy as np

APP = Path(__file__).resolve().parent.parent
SR, HOPS = 22050, 220          # 10ms 칸 (앱 HOP과 같음)
FRAME = 2048
BIAS = 0.02                      # 블록 시간을 앞으로 당기는 보정(초)

args = [a for a in sys.argv[1:] if not a.startswith("--")]
PLOT = "--plot" in sys.argv
ids = args or json.loads((APP / "songs/index.json").read_text(encoding="utf-8"))["songs"]


def medfilt(x, k):
    """NaN은 건너뛰는 이동 중앙값."""
    out = np.full(len(x), np.nan)
    h = k // 2
    for i in range(len(x)):
        if np.isnan(x[i]):
            continue
        w = x[max(0, i - h): i + h + 1]
        w = w[~np.isnan(w)]
        out[i] = np.median(w)
    return out


def extract(vocal_path):
    import librosa
    y, _ = librosa.load(str(vocal_path), sr=SR, mono=True)
    f0, _, _ = librosa.pyin(y, fmin=65, fmax=1100, sr=SR, frame_length=FRAME, hop_length=HOPS, fill_na=np.nan)
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=HOPS)[0][: len(f0)]
    db = 20 * np.log10(rms + 1e-6)
    midi = 69 + 12 * np.log2(f0 / 440.0)
    thr = np.percentile(db, 95) - 28                     # 이보다 작은 소리는 숨소리·잔향으로 보고 안 부른 칸
    sung = (~np.isnan(midi)) & (db > thr)
    midi = np.where(sung, midi, np.nan)
    midi = medfilt(midi, 5)
    # 이웃과 5반음 넘게 혼자 튀는 칸(옥타브 오검출)은 지움
    for i in range(2, len(midi) - 2):
        if not np.isnan(midi[i]):
            nb = midi[i - 2: i + 3]; nb = nb[~np.isnan(nb)]
            if len(nb) >= 3 and abs(midi[i] - np.median(np.delete(nb, np.argmin(abs(nb - midi[i]))))) > 5:
                midi[i] = np.nan
    return midi, db, thr


HANGUL = re.compile(r"[가-힣]")


def syllables(text):
    """낱말 글자 → 음절 글자 목록. 한글은 글자마다, 영어 낱말은 모음 덩어리 수만큼 글자 덩어리로, 숫자는 글자마다."""
    units = []
    for m in re.finditer(r"[가-힣]|[A-Za-z']+|[0-9]|[+%]", text):
        s = m.group()
        if HANGUL.match(s) or s.isdigit() or s in "+%":
            units.append(s)
        else:
            w = re.sub(r"[^A-Za-z]", "", s)
            if not w:
                continue
            k = max(1, len(re.findall(r"[aeiouyAEIOUY]+", w)))
            if re.fullmatch(r"[A-Z]+", w):
                units += list(w)                      # 약어(GDP)는 글자마다
            else:
                n = len(w); cut = [round(n * j / k) for j in range(k + 1)]
                units += [w[cut[j]:cut[j + 1]] for j in range(k)]
    return units


def snap_boundary(b, db, lo, hi):
    """낱말 경계 b(초) 근처(±0.12초)에서 소리가 가장 작은 칸으로."""
    a, z = max(lo, int((b - 0.12) / 0.01)), min(hi, int((b + 0.12) / 0.01))
    if z <= a:
        return b
    seg = db[a:z + 1]
    # 가장 작은 칸이 여럿이면 b에 가까운 쪽
    mn = seg.min()
    idx = np.where(seg <= mn + 0.5)[0]
    best = idx[np.argmin(abs((idx + a) * 0.01 - b))]
    return (a + best) * 0.01


def build(sid):
    sd = APP / "songs" / sid
    song = json.loads((sd / "song.json").read_text(encoding="utf-8"))
    if not song.get("vocal"):
        print(sid, "보컬 없음 → 건너뜀"); return None
    midi, db, thr = extract(sd / song["vocal"])
    n = len(midi)
    off = song.get("lyricOffset", 0)
    words = []
    for ln in song["lines"]:
        for w in ln["words"]:
            words.append((w["start"] + off, w["end"] + off, w["text"]))
    words.sort()
    # 낱말 경계: 이웃 낱말 사이 가운데를 소리 꺼진 자리로 맞춤
    bounds = []
    for i in range(len(words) - 1):
        gap_mid = (words[i][1] + words[i + 1][0]) / 2
        bounds.append(snap_boundary(gap_mid, db, 0, n - 1))
    blocks = []                                           # [start, end, midi(float), text, flag]
    for i, (ws, we, tx) in enumerate(words):
        left = max(ws - 0.2, bounds[i - 1] if i else 0)
        right = min(we + 0.2, bounds[i] if i < len(bounds) else 1e9)
        a, z = max(0, int(round(left / 0.01))), min(n, int(round(right / 0.01)))
        fr = np.where(~np.isnan(midi[a:z]))[0] + a
        us = syllables(tx)
        if not us:
            continue
        k = len(us)
        if len(fr) < 3:                                   # 소리를 못 잡음 → 낱말 시각대로 어림(점수·악기에서 뺌)
            d = (we - ws) / k
            for j, u in enumerate(us):
                blocks.append([ws + j * d, ws + (j + 1) * d, None, u, 2])
            continue
        # 낱말 몫의 부르는 구간: 첫~마지막 부르는 칸. 낱말 시각과 너무 멀리 떨어진 꼬리(잔향·화음)는 잘라 냄
        fs, le = fr[0], fr[-1] + 1
        span_a, span_b = fs * 0.01, le * 0.01
        cuts = [span_a]
        d = (span_b - span_a) / k
        for j in range(1, k):
            p = span_a + d * j
            lo_i, hi_i = int((p - 0.35 * d) / 0.01), int((p + 0.35 * d) / 0.01)
            best, bs = p, 1.5
            for c in range(max(lo_i, fs + 1), min(hi_i, le - 1) + 1):
                loc = db[max(0, c - 6): c + 7].max()
                valley = loc - db[c]                                # 소리가 잠깐 꺼진 정도(dB)
                l = midi[max(0, c - 7): c - 1]; r = midi[c + 1: c + 7]
                l = l[~np.isnan(l)]; r = r[~np.isnan(r)]
                jump = abs(np.median(r) - np.median(l)) if len(l) >= 2 and len(r) >= 2 else 0.0
                sc = valley + 2.0 * min(jump, 6) - 8.0 * abs(c * 0.01 - p) / max(d, 1e-3)
                if sc > bs:
                    best, bs = c * 0.01, sc
            cuts.append(max(best, cuts[-1] + 0.04))
        cuts.append(span_b)
        for j, u in enumerate(us):
            sa, sb = cuts[j], max(cuts[j + 1], cuts[j] + 0.04)
            ia, ib = int(round(sa / 0.01)), int(round(sb / 0.01))
            v = midi[ia:ib]; v = v[~np.isnan(v)]
            if len(v) == 0:
                blocks.append([sa, sb, None, u, 2]); continue
            parts = split_melisma(midi, ia, ib)
            if len(parts) == 1:
                blocks.append([sa, sb, float(np.median(v)), u, 0])
            else:
                for q, (pa, pb, pm) in enumerate(parts):
                    blocks.append([pa * 0.01 if q else sa, pb * 0.01 if q < len(parts) - 1 else sb, pm, u if q == 0 else "", 0 if q == 0 else 1])
    # 소리를 못 잡은 블록의 높이: 앞뒤 블록에서 빌림
    for i, b in enumerate(blocks):
        if b[2] is None:
            pv = next((blocks[j][2] for j in range(i - 1, -1, -1) if blocks[j][2] is not None), None)
            nx = next((blocks[j][2] for j in range(i + 1, len(blocks)) if blocks[j][2] is not None), None)
            b[2] = pv if pv is not None else (nx if nx is not None else 60.0)
    # 반음으로 + 옥타브 튐 바로잡기
    hist = []
    for b in blocks:
        m = int(round(b[2]))
        ref = [h[1] for h in hist if b[0] - h[0] < 4.0][-5:]
        if ref:
            r = float(np.median(ref))
            while m - r > 7: m -= 12
            while m - r < -7: m += 12
        b[2] = m
        if b[4] != 2:
            hist.append((b[1], m))
    # 겹침 정리(앞 블록 끝 ≤ 다음 블록 시작), 블록 사이 보이는 틈 0.02초
    for i in range(len(blocks) - 1):
        if blocks[i][1] > blocks[i + 1][0]:
            mid_t = (blocks[i][1] + blocks[i + 1][0]) / 2
            blocks[i][1] = mid_t; blocks[i + 1][0] = mid_t
    ms = np.array([b[2] for b in blocks if b[4] != 2])
    med = float(np.median(ms))
    shift = int(12 * round((66 - med) / 12))
    while ms.max() + shift > 88 and shift > -24: shift -= 12
    while ms.min() + shift < 45 and shift < 24: shift += 12
    # 측정(tools/measure_lane_timing.py): 부르는 칸의 첫 칸은 자음이 시작된 뒤라서 블록 시작이 실제 온셋보다 평균 +20ms 늦음 → 전체를 BIAS만큼 당김
    for b in blocks:
        b[0] = max(0.0, b[0] - BIAS); b[1] = max(b[0] + 0.03, b[1] - BIAS)
    out = {"v": 1, "shift": shift, "range": [int(ms.min()), int(ms.max())],
           "blocks": [[round(b[0], 3), round(b[1], 3), int(b[2]), b[3], b[4]] for b in blocks]}
    (sd / "notes.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if song.get("notes") != "notes.json":
        song["notes"] = "notes.json"
        (sd / "song.json").write_text(json.dumps(song, ensure_ascii=False, indent=1), encoding="utf-8")
    est = sum(1 for b in blocks if b[4] == 2)
    sung_s = float(np.sum(~np.isnan(midi))) * 0.01
    cov = sum(min(b[1], 1e9) - b[0] for b in blocks if b[4] != 2)
    print(f"{sid}: 블록 {len(blocks)}개(어림 {est}, 이어짐 {sum(1 for b in blocks if b[4] == 1)}), 음역 {int(ms.min())}~{int(ms.max())}, 악기 옥타브 이동 {shift:+d}, 부르는 소리 {sung_s:.0f}초 중 블록이 덮는 {cov:.0f}초")
    return out


def split_melisma(midi, ia, ib):
    """한 음절 안에서 음이 뚜렷하게(2반음↑) 바뀌어 0.15초 넘게 이어지면 [(시작칸, 끝칸, 중앙값)…]로 쪼갬. 아니면 한 덩어리."""
    seg = midi[ia:ib]
    v = seg[~np.isnan(seg)]
    if (ib - ia) < 45 or len(v) < 30:
        return [(ia, ib, float(np.median(v)))]
    r = np.round(seg)
    runs, cur = [], None
    for i, x in enumerate(r):
        if np.isnan(x):
            continue
        if cur and abs(x - cur["m"]) <= 1 and i - cur["e"] <= 6:
            cur["e"] = i; cur["v"].append(seg[i]); cur["m"] = float(np.median(cur["v"]))
        else:
            if cur: runs.append(cur)
            cur = {"s": i, "e": i, "v": [seg[i]], "m": x}
    if cur: runs.append(cur)
    runs = [c for c in runs if c["e"] - c["s"] >= 15]
    if len(runs) < 2:
        return [(ia, ib, float(np.median(v)))]
    merged = [runs[0]]
    for c in runs[1:]:
        if abs(np.median(c["v"]) - np.median(merged[-1]["v"])) < 2:
            merged[-1]["e"] = c["e"]; merged[-1]["v"] += c["v"]
        else:
            merged.append(c)
    if len(merged) < 2:
        return [(ia, ib, float(np.median(v)))]
    out = []
    for q, c in enumerate(merged):
        pa = ia + (c["s"] if q else 0)
        pb = ia + (merged[q + 1]["s"] if q < len(merged) - 1 else (ib - ia))
        out.append((pa, pb, float(np.median(c["v"]))))
    return out


if __name__ == "__main__":
    for sid in ids:
        try:
            build(sid)
        except Exception as e:  # 한 곡이 틀려도 나머지는 계속
            import traceback; traceback.print_exc(); print(sid, "실패:", e)
