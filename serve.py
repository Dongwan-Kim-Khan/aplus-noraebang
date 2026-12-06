"""에쁠노래방 로컬 서버 (파이썬 표준 라이브러리만).

실행: python serve.py [포트=8770]  →  http://localhost:8770
마이크는 localhost에서만 켜진다(브라우저 보안 규칙). 영상 탐색을 위해 Range 요청을 지원한다.
"""
import mimetypes, os, re, sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
for ext, typ in {".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
                 ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".webm": "audio/webm",
                 ".mp4": "video/mp4", ".ttf": "font/ttf", ".otf": "font/otf", ".webmanifest": "application/manifest+json"}.items():
    mimetypes.add_type(typ, ext)


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    def send_head(self):
        rng = self.headers.get("Range")
        path = self.translate_path(self.path)
        if not rng or not os.path.isfile(path):
            return super().send_head()
        m = re.match(r"bytes=(\d*)-(\d*)", rng)
        size = os.path.getsize(path)
        start = int(m.group(1)) if m and m.group(1) else 0
        end = int(m.group(2)) if m and m.group(2) else size - 1
        if start >= size:
            self.send_error(416)
            return None
        end = min(end, size - 1)
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        self._remaining = end - start + 1
        return f

    def copyfile(self, source, outputfile):
        rem = getattr(self, "_remaining", None)
        if rem is None:
            return super().copyfile(source, outputfile)
        try:
            while rem > 0:
                buf = source.read(min(65536, rem))
                if not buf:
                    break
                outputfile.write(buf)
                rem -= len(buf)
        except (ConnectionResetError, BrokenPipeError):
            pass
        finally:
            self._remaining = None

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8770
    srv = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=ROOT))
    print(f"에쁠노래방: http://localhost:{port}  (끄기: Ctrl+C)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
