"""Flow Music 스템 zip(또는 폴더) → songs/<곡>/ (반주 mr.mp3 + 보컬 vocal.mp3 + song.json 뼈대 + lyrics.txt).

  python -X utf8 tools/add_song.py <stems.zip|폴더> <곡 id> --number 51001 --title "제목" --artist "가수" --lyrics 가사.txt
  → 이어서 tools/align_lyrics.py <곡 id> 로 낱말 시각, tools/precompute_pitch.py 로 음정 막대.

- 반주 = 보컬 말고 나머지 스템(드럼·베이스·기타 등)을 그대로 더함(normalize 없음 → 원곡 균형 그대로).
- 웹(아이패드 사파리 포함)에서 다 열리게 mp3로 저장. 반주 192k, 보컬 128k(가이드 보컬·음정 분석용).
- 이미 song.json이 있으면 lines·lyricOffset 등은 두고 번호·제목·가수·파일 이름만 고친다.
"""
import argparse, json, shutil, subprocess, tempfile, zipfile
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
ap = argparse.ArgumentParser()
ap.add_argument("stems")
ap.add_argument("song")
ap.add_argument("--number", required=True)
ap.add_argument("--title", required=True)
ap.add_argument("--artist", default="")
ap.add_argument("--subtitle", default="")
ap.add_argument("--lyrics", help="화면 가사 txt(한 줄 = 화면 한 줄)")
ap.add_argument("--info", default="[]", help='JSON 목록 예: [["작사","..."],["작곡","..."]]')
a = ap.parse_args()

src = Path(a.stems)
tmp = None
if src.suffix.lower() == ".zip":
    tmp = Path(tempfile.mkdtemp())
    with zipfile.ZipFile(src) as z:
        z.extractall(tmp)
    src = tmp
files = [p for p in src.rglob("*") if p.suffix.lower() in (".m4a", ".wav", ".mp3", ".flac", ".ogg")]
vocal = [p for p in files if p.stem.lower().startswith("vocal")]
rest = [p for p in files if p not in vocal]
if len(vocal) != 1 or not rest:
    raise SystemExit(f"보컬 스템 1개 + 나머지가 필요함: {[p.name for p in files]}")

out = APP / "songs" / a.song
out.mkdir(parents=True, exist_ok=True)
ff = ["ffmpeg", "-nostdin", "-y", "-v", "error"]
ins = sum((["-i", str(p)] for p in rest), [])
subprocess.run(ff + ins + ["-filter_complex", f"amix=inputs={len(rest)}:normalize=0:duration=longest,alimiter=limit=0.98:level=disabled",
                           "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "192k", str(out / "mr.mp3")], check=True)
subprocess.run(ff + ["-i", str(vocal[0]), "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", str(out / "vocal.mp3")], check=True)
if a.lyrics:
    shutil.copyfile(a.lyrics, out / "lyrics.txt")

sj = out / "song.json"
song = json.loads(sj.read_text(encoding="utf-8")) if sj.exists() else {"lyricOffset": 0.0, "lines": []}
song.update({"number": a.number, "title": a.title, "subtitle": a.subtitle, "artist": a.artist, "info": json.loads(a.info),
             "mr": "mr.mp3", "vocal": "vocal.mp3", "background": song.get("background", "../../assets/bg_default.mp4")})
dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(out / "mr.mp3")],
                           capture_output=True, text=True, check=True).stdout)
song["end"] = round(dur, 3)
sj.write_text(json.dumps(song, ensure_ascii=False, indent=1), encoding="utf-8")

idx = APP / "songs" / "index.json"
ix = json.loads(idx.read_text(encoding="utf-8")) if idx.exists() else {"songs": []}
if a.song not in ix["songs"]:
    ix["songs"].append(a.song)
    idx.write_text(json.dumps(ix, ensure_ascii=False, indent=1), encoding="utf-8")
if tmp:
    shutil.rmtree(tmp, ignore_errors=True)
print(f"{a.song}: {a.number} {a.title} / {a.artist}  {dur:.1f}초  반주 스템 {[p.stem for p in rest]}")
