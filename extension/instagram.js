// OpenIQ on Instagram: while a hashtag is open (#tag search or /explore/tags/<tag>), the posts Instagram loads for it
// (copied by instagram-hook.js) are saved in OpenIQ on this Mac. Scroll the hashtag to save more.
// (vidIQ's extension called /api/v1/tags/* itself; Instagram retired those addresses, they answer 404.)
(() => {
  const tagOf = () => {
    const u = new URL(location.href);
    const m = u.pathname.match(/^\/explore\/tags\/([^/]+)/);
    const q = u.searchParams.get("q") || "";
    const raw = m ? decodeURIComponent(m[1]) : u.pathname.startsWith("/explore/search") && q.startsWith("#") ? q : "";
    const t = raw.replace(/^#+/, "").trim().toLowerCase();
    return /^[\p{L}\p{N}_]{1,100}$/u.test(t) ? t : null;
  };
  // Badge in the corner; the – button shrinks it to a small "OpenIQ · N" pill (remembered), click the pill to expand.
  let minimized = false, last = "", count = "";
  chrome.storage.local.get("igMinimized").then(s => { minimized = !!s.igMinimized; paint(); });
  function paint() {
    const el = document.getElementById("openiq-ig");
    if (!el) return;
    el.querySelector("span").textContent = minimized ? "OpenIQ" + (count ? " · " + count : "") : last;
    el.querySelector("button").textContent = minimized ? "+" : "–";
    el.title = minimized ? "Expand" : "";
    el.style.maxWidth = minimized ? "none" : "320px";
  }
  function setMin(min) { minimized = min; chrome.storage.local.set({ igMinimized: min }); paint(); }
  function badge(text, n) {
    last = text; if (n != null) count = String(n);
    let el = document.getElementById("openiq-ig");
    if (!el) {
      el = document.createElement("div"); el.id = "openiq-ig";
      el.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:99999;background:#111;color:#fff;font:13px -apple-system,sans-serif;padding:8px 10px 8px 14px;border-radius:10px;border:1px solid #333;display:flex;align-items:center;gap:10px";
      el.innerHTML = '<span></span><button style="all:unset;cursor:pointer;width:20px;height:20px;line-height:20px;text-align:center;border-radius:4px;background:#2a2a2a;font-weight:700"></button>';
      el.onclick = () => setMin(!minimized);
      document.body.appendChild(el);
    }
    paint();
  }
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.source !== "openiq-ig") return;
    const tag = tagOf();
    if (!tag) return;
    let info;
    try { info = JSON.parse(String(e.data.text).replace(/^for \(;;\);/, "")); } catch { return; }
    chrome.runtime.sendMessage({ type: "ig-hashtag", tag, info, search: null }, (r) => {
      if (chrome.runtime.lastError || !r || !r.ok) return badge("OpenIQ: " + ((r && r.error) || "not running on this Mac"));
      const d = r.data;
      if (d.added) badge(`OpenIQ saved #${d.tag}: ${d.posts} posts so far. Scroll to save more.`, d.posts);
    });
  });
})();
