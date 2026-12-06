"""원곡 보컬 음정 막대를 미리 계산해 songs/<곡>/pitch.json 으로 저장 (폰·아이패드에서 곡을 열 때 분석 기다림 없음).

  python -X utf8 tools/precompute_pitch.py [곡 id ...]   (없으면 index.json의 모든 곡)

앱과 똑같은 결과가 나오게 앱 코드(js/pitch.js의 analyzeBuffer + segmentNotes)를 헤드리스 크롬에서 그대로 돌린다.
서버는 이 스크립트가 잠깐 띄운다(표준 라이브러리). 시스템 파이썬의 Playwright를 쓴다(render.py와 같음).
"""
import json, sys, threading
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
ids = sys.argv[1:] or json.loads((APP / "songs/index.json").read_text(encoding="utf-8"))["songs"]

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(APP)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{srv.server_address[1]}/"

from playwright.sync_api import sync_playwright  # noqa: E402
with sync_playwright() as pw:
    br = pw.chromium.launch()
    pg = br.new_page()
    pg.goto(base + "manifest.webmanifest")  # 같은 출처 페이지면 됨 (앱 화면은 안 띄움)
    for sid in ids:
        sj = APP / "songs" / sid / "song.json"
        song = json.loads(sj.read_text(encoding="utf-8"))
        if not song.get("vocal"):
            print(sid, "보컬 없음 → 건너뜀"); continue
        notes = pg.evaluate("""async (u) => {
            const { analyzeBuffer, segmentNotes } = await import('/js/pitch.js');
            const ctx = new OfflineAudioContext(1, 1, 44100);
            const buf = await ctx.decodeAudioData(await (await fetch(u)).arrayBuffer());
            return segmentNotes(await analyzeBuffer(buf));
        }""", f"/songs/{sid}/{song['vocal']}")
        notes = [{"start": round(n["start"], 3), "end": round(n["end"], 3), "midi": n["midi"]} for n in notes]
        (APP / "songs" / sid / "pitch.json").write_text(json.dumps({"notes": notes}, separators=(",", ":")), encoding="utf-8")
        song["pitch"] = "pitch.json"
        sj.write_text(json.dumps(song, ensure_ascii=False, indent=1), encoding="utf-8")
        lo = min((n["midi"] for n in notes), default=0); hi = max((n["midi"] for n in notes), default=0)
        print(f"{sid}: 음정 막대 {len(notes)}개, 음역 MIDI {lo}~{hi}")
    br.close()
srv.shutdown()
