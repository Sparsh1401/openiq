// Fetches OpenIQ data for the content script. Only the local server is contacted.
const OPENIQ = "http://127.0.0.1:8787";
const CACHE_MS = 6 * 3600 * 1000; // each video costs ~4 YouTube API units, so reuse results for 6 h

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type === "ig-hashtag") { // Instagram hashtag answers from instagram.js, saved in OpenIQ
    fetch(OPENIQ + "/api/ig-hashtag-save", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tag: msg.tag, info: msg.info, search: msg.search }) })
      .then(async res => { const data = await res.json(); reply(res.ok ? { ok: true, data } : { ok: false, error: data.error }); })
      .catch(() => reply({ ok: false, error: "OpenIQ is not running on this Mac (http://127.0.0.1:8787)" }));
    return true;
  }
  if (msg.type !== "analyze" || !/^[\w-]{11}$/.test(msg.videoId)) return false;
  (async () => {
    const key = "v:" + msg.videoId;
    const hit = (await chrome.storage.local.get(key))[key];
    if (hit && Date.now() - hit.at < CACHE_MS && !msg.fresh) return reply({ ok: true, data: hit.data, cached: true });
    try {
      const res = await fetch(OPENIQ + "/api/analyze-video", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: msg.videoId }) });
      const data = await res.json();
      if (!res.ok) return reply({ ok: false, error: data.error || "OpenIQ error " + res.status });
      await chrome.storage.local.set({ [key]: { at: Date.now(), data } });
      reply({ ok: true, data });
    } catch { reply({ ok: false, error: "OpenIQ is not running on this Mac (http://127.0.0.1:8787)" }); }
  })();
  return true; // async reply
});
