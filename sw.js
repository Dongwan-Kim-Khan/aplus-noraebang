// 한 번 불러온 곡·글꼴·그림은 기기에 남겨 둬서 다음엔 바로 열리게(인터넷이 끊겨도 부른 적 있는 곡은 됨).
// 코드(html·js·css·json)는 늘 새 것부터 받고, 안 되면 남겨 둔 것. 영상(배경)은 이어 받기(Range) 때문에 건드리지 않음.
// 곡 음원을 같은 주소로 바꿔 넣으면(12/7 4곡 다시 만들기) 이름을 올려 옛 음원을 지운다 — 음원은 남겨 둔 것부터 쓰기 때문
const CACHE = "aplus-v4"; // 12/9 아이패드 글꼴(NotoKR woff2)·듣기 모드 force 점수
const KEEP = /\.(mp3|m4a|wav|ttf|woff2?|png|jpg|webp)$/i;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || req.headers.has("range")) return;
  const url = new URL(req.url);
  const font = url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
  if (url.origin !== location.origin && !font) return;
  if (/\.mp4$/i.test(url.pathname)) return;
  if (font || KEEP.test(url.pathname)) {
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === "opaque") c.put(req, res.clone());
      return res;
    })());
    return;
  }
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await c.match(req);
      if (hit) return hit;
      throw err;
    }
  })());
});
