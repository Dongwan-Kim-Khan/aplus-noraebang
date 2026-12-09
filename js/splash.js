// 처음 열 때 랜딩: 가운데 큰 로고 → 1.8초 뒤(또는 누르면·키 누르면) 사라짐. 그동안 앱은 뒤에서 읽힌다.
// 렌더(clock=manual)·?nosplash=1 에서는 안 뜬다. 로고 그림은 Antigravity로 만든 assets/logo.png (12/9)
const qs = new URLSearchParams(location.search);
const el = document.getElementById("splash");
if (el) {
  if (qs.get("clock") === "manual" || qs.has("nosplash")) el.remove();
  else {
    let gone = false;
    const hide = () => {
      if (gone) return;
      gone = true;
      el.classList.add("out");
      setTimeout(() => el.remove(), 600);
    };
    const img = el.querySelector("img");
    const start = () => { el.classList.add("in"); setTimeout(hide, 1800); };
    if (img.complete) start(); else { img.addEventListener("load", start, { once: true }); img.addEventListener("error", start, { once: true }); }
    setTimeout(hide, 4000); // 그림이 늦어도 4초엔 닫음
    el.addEventListener("pointerdown", hide); // 눌러도 아래로 전달 → 앱의 첫 누름 소리 깨우기는 그대로
    addEventListener("keydown", hide, { capture: true, once: true });
  }
}

// 첫 화면이 안 뜰 때 원인을 화면에 보여 줌(12/9 아이패드 검정 화면): 오류가 나거나 8초 넘게 준비가 안 끝나면 아래에 작은 빨간 상자
(() => {
  if (qs.get("clock") === "manual") return;
  let box = null;
  const show = (msg) => {
    if (!box) {
      box = document.createElement("div");
      box.style.cssText = "position:fixed;left:8px;right:8px;bottom:8px;z-index:10000;background:rgba(160,20,40,.92);color:#fff;font:13px/1.4 -apple-system,sans-serif;padding:8px 10px;border-radius:8px;white-space:pre-wrap;word-break:break-all;max-height:40vh;overflow:auto";
      document.body.appendChild(box);
    }
    box.textContent = (box.textContent ? box.textContent + "\n" : "앱 오류 — 이 화면을 캡처해서 보내 주세요\n") + msg;
  };
  addEventListener("error", (e) => show(`${e.message} @ ${(e.filename || "").split("/").pop()}:${e.lineno}:${e.colno}`));
  addEventListener("unhandledrejection", (e) => show("약속 실패: " + (e.reason && e.reason.message ? `${e.reason.name || ""}: ${e.reason.message}
${e.reason.stack || ""}` : String(e.reason))));
  setTimeout(() => { if (window.__boot !== "ok") show(`8초가 지나도 준비가 안 끝남 — 멈춘 단계: ${window.__boot || "시작 전(main.js 못 읽음)"} · ${navigator.userAgent}`); }, 8000);
})();
