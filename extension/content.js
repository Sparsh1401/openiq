// OpenIQ card on YouTube watch and Shorts pages. Data comes from OpenIQ on this computer via background.js.
(() => {
  let current = null;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (n) => n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : String(Math.round(n));
  const videoIdOf = () => {
    const u = new URL(location.href);
    if (u.pathname === "/watch") return u.searchParams.get("v");
    const m = u.pathname.match(/^\/shorts\/([\w-]{11})/); return m ? m[1] : null;
  };
  function card() {
    let el = document.getElementById("openiq-card");
    if (!el) {
      el = document.createElement("div"); el.id = "openiq-card";
      el.innerHTML = '<header title="Minimize / expand"><b>Open<i>IQ</i></b><span></span><button class="oq-btn" aria-label="Minimize">–</button></header><div class="oq-body"></div>';
      const setMin = (min) => { el.classList.toggle("oq-min", min); const b = el.querySelector(".oq-btn"); b.textContent = min ? "+" : "–"; b.setAttribute("aria-label", min ? "Expand" : "Minimize"); };
      el.querySelector("header").onclick = () => { const min = !el.classList.contains("oq-min"); setMin(min); chrome.storage.local.set({ minimized: min }); };
      chrome.storage.local.get("minimized").then(s => setMin(!!s.minimized));
      el.addEventListener("click", e => { const t = e.target.closest("[data-tag]"); if (t) { navigator.clipboard.writeText(t.dataset.tag); t.textContent = "copied"; } });
      document.body.appendChild(el);
    }
    return el;
  }
  const grade = (x, good, ok) => x == null ? "" : x >= good ? "oq-green" : x >= ok ? "oq-yellow" : "oq-red";
  function render(d) {
    const v = d.video, c = d.scorecard, el = card();
    el.querySelector("header span").textContent = "SEO " + c.score + "/100";
    el.querySelector(".oq-body").innerHTML = `
      <div class="oq-grid">
        <div class="oq-stat"><b class="${grade(v.vph, 100, 10)}">${v.vph != null ? num(v.vph) : "—"}</b><small>views / hour</small></div>
        <div class="oq-stat"><b class="${grade(v.outlier, 3, 1.5)}">${v.outlier != null ? v.outlier.toFixed(2) + "×" : "—"}</b><small>vs channel median</small></div>
        <div class="oq-stat"><b>${num(v.views)}</b><small>views</small></div>
        <div class="oq-stat"><b class="${grade(c.score, 70, 40)}">${c.score}</b><small>SEO score</small></div>
      </div>
      <div class="oq-muted" style="margin-bottom:6px">Tags (click to copy)</div>
      <div class="oq-tags">${(v.tags || []).slice(0, 30).map(t => `<button data-tag="${esc(t)}">${esc(t)}</button>`).join("") || '<span class="oq-muted">no public tags</span>'}</div>
      <div style="margin-top:8px"><a href="http://127.0.0.1:8787/#video" target="_blank" rel="noopener">Open in OpenIQ ↗</a></div>`;
  }
  function show(msg) { const el = card(); el.querySelector("header span").textContent = ""; el.querySelector(".oq-body").innerHTML = `<div class="oq-muted">${esc(msg)}</div>`; }
  function update() {
    const id = videoIdOf();
    const el = document.getElementById("openiq-card");
    if (!id) { if (el) el.remove(); current = null; return; }
    if (id === current) return;
    current = id; show("Loading…");
    chrome.runtime.sendMessage({ type: "analyze", videoId: id }, (r) => {
      if (current !== id) return;
      if (!r) return show("OpenIQ extension error");
      r.ok ? render(r.data) : show(r.error);
    });
  }
  window.addEventListener("yt-navigate-finish", update);
  update();
})();
