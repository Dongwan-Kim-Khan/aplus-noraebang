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
