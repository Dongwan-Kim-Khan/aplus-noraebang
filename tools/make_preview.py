"""노래찾기 미리듣기 파일: 첫 후렴부터 20초(반주 + 원곡 보컬) → songs/<곡>/preview.mp3, song.json에 "preview".

  python -X utf8 tools/make_preview.py <곡> [<곡> ...]      # 곡 id 여러 개
  python -X utf8 tools/make_preview.py --all                # songs/index.json 의 곡 전부
  옵션: --len 20 (초)  --start 61.2 (후렴 대신 이 시각부터, 곡 하나일 때)

후렴 시각은 song.json 줄의 part가 "chorus"인 첫 줄(build_songs.py --tag 가 적음). 없으면 곡 길이의 35% 지점.
곡마다 소리 크기를 맞춰서(loudnorm) 목록을 오르내릴 때 갑자기 커지거나 작아지지 않게 한다. 필요한 것: ffmpeg
"""
import argparse, json, subprocess
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
ap = argparse.ArgumentParser()
ap.add_argument("songs", nargs="*")
ap.add_argument("--all", action="store_true")
ap.add_argument("--len", type=float, default=20.0)
ap.add_argument("--start", type=float)
a = ap.parse_args()
ids = json.loads((APP / "songs/index.json").read_text(encoding="utf-8"))["songs"] if a.all else a.songs
if not ids:
    raise SystemExit("곡 id를 적거나 --all")

for sid in ids:
    d = APP / "songs" / sid
    sj = d / "song.json"
    song = json.loads(sj.read_text(encoding="utf-8"))
    off = song.get("lyricOffset", 0) or 0
    end = song.get("end") or 0
    ch = next((ln["start"] + off for ln in song.get("lines", []) if ln.get("part") == "chorus"), None)
    if a.start is not None and len(ids) == 1:
        t0, why = a.start, "직접 지정"
    elif ch is not None:
        t0, why = max(0.0, ch - 0.8), f"첫 후렴 {ch:.1f}초"  # 후렴 첫 소리 앞 0.8초부터(들어가는 맛)
    else:
        t0, why = max(0.0, end * 0.35), "후렴 표시 없음 → 35% 지점"
    dur = min(a.len, max(5.0, (end or t0 + a.len) - t0))
    ins = ["-ss", f"{t0:.3f}", "-t", f"{dur:.3f}", "-i", str(d / song["mr"])]
    if song.get("vocal"):
        ins += ["-ss", f"{t0:.3f}", "-t", f"{dur:.3f}", "-i", str(d / song["vocal"])]
        mix = "[0:a]aformat=channel_layouts=stereo[m];[1:a]aformat=channel_layouts=stereo[v];[m][v]amix=inputs=2:normalize=0:duration=longest"
    else:
        mix = "[0:a]aformat=channel_layouts=stereo"
    fo = max(0.5, min(2.5, dur * 0.15))
    flt = f"{mix},loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:d=0.3,afade=t=out:st={dur - fo:.3f}:d={fo:.3f},aresample=44100[out]"
    out = d / "preview.mp3"
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *ins, "-filter_complex", flt, "-map", "[out]",
                        "-ac", "2", "-b:a", "128k", str(out)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise SystemExit(f"{sid}: ffmpeg 실패\n{r.stderr}")
    song["preview"] = "preview.mp3"
    sj.write_text(json.dumps(song, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{sid}: {t0:.1f}초부터 {dur:.0f}초 ({why}) → {out.stat().st_size // 1024}KB")
