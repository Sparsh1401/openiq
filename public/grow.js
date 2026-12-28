// OpenIQ "Grow" tabs: My channel, Competitors, Ideas, Write, Comments, Thumbnail.
// Loaded after index.html's main script and uses its helpers ($, api, esc, nfmt, ago, dur, meter, toast, showTab, main).
(() => {
"use strict";
const GROW = window.GROW = {};
const style = document.createElement("style");
style.textContent = `
.gw-bars{display:grid;gap:6px}
.gw-bar{display:grid;grid-template-columns:150px 1fr 70px;gap:10px;align-items:center;font-size:13px}
.gw-bar i{display:block;height:10px;border-radius:3px;background:var(--accent);min-width:2px}
.gw-bar.best i{background:var(--green)}
.gw-delta{font:500 12px var(--mono)}.gw-delta.up{color:var(--green)}.gw-delta.down{color:var(--red)}
.gw-alert{display:grid;grid-template-columns:auto 1fr auto;gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line2)}
.gw-alert:last-child{border-bottom:0}.gw-alert.new .gw-t{font-weight:650}
.gw-idea{display:grid;grid-template-columns:90px 1fr auto;gap:12px;align-items:start;padding:12px 0;border-bottom:1px solid var(--line2)}
.gw-idea:last-child{border-bottom:0}
.gw-curve{width:100%;height:180px;background:var(--inset);border-radius:var(--r)}
.gw-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:18px}
.gw-list li{margin:0 0 8px 18px;font-size:13.5px}
.gw-reconnect{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
`;
document.head.appendChild(style);

const settingsTab = main.lastElementChild;
function tab(id, html) {
  const s = document.createElement("section"); s.className = "tab"; s.dataset.tab = id; s.innerHTML = html;
  main.insertBefore(s, settingsTab); return s;
}
const pct = (x, d = 1) => x == null ? "—" : (x * 100).toFixed(d) + "%";
const busy = (el, msg = "Loading…") => { el.innerHTML = `<div class="card muted"><span class="spin"></span> ${esc(msg)}</div>`; };
const failBox = (el, e) => {
  const reconnect = /Connect YouTube/.test(e.message);
  el.innerHTML = `<div class="card"><div class="gw-reconnect"><span>${esc(e.message)}</span>${reconnect ? `<a class="btn" href="/oauth/google/start?back=${(location.hash || "#radar").slice(1)}">Connect YouTube</a><span class="muted">Asks for read-only Analytics (no earnings). You come back here after.</span>` : ""}</div></div>`;
};
function bars(rows, { label, value, fmt = nfmt, best = null }) {
  const max = Math.max(...rows.map(r => value(r) || 0), 1);
  return `<div class="gw-bars">${rows.map(r => `<div class="gw-bar${best && best(r) ? " best" : ""}"><span>${esc(label(r))}</span><span><i style="width:${((value(r) || 0) / max * 100).toFixed(1)}%"></i></span><span class="num muted">${value(r) == null ? "—" : fmt(value(r))}</span></div>`).join("")}</div>`;
}
function delta(now, prev) {
  if (!prev) return "";
  const d = (now - prev) / prev;
  return `<span class="gw-delta ${d >= 0 ? "up" : "down"}">${d >= 0 ? "+" : ""}${(d * 100).toFixed(0)}%</span>`;
}
const TRAFFIC = { ADVERTISING: "Ads", YT_SEARCH: "YouTube search", EXT_URL: "Outside YouTube", SUBSCRIBER: "Home & subscriptions", RELATED_VIDEO: "Suggested videos",
  SHORTS: "Shorts feed", YT_CHANNEL: "Your channel page", NO_LINK_OTHER: "Direct or unknown", PLAYLIST: "Playlists", NOTIFICATION: "Notifications",
  YT_OTHER_PAGE: "Other YouTube pages", END_SCREEN: "End screens", HASHTAGS: "Hashtags", SOUND_PAGE: "Sound pages", CAMPAIGN_CARD: "Campaign cards",
  VIDEO_REMIXES: "Remixes", SHORTS_CONTENT_LINKS: "Links in Shorts", LIVE_REDIRECT: "Live redirects", PRODUCT_PAGE: "Product pages" };
const TYPES = { shorts: "Shorts", videoOnDemand: "Long videos", liveStream: "Live", story: "Stories" };

// ---------- MY CHANNEL ----------
const myTab = tab("mychannel", `
<div class="card"><h2>My channel <small>your YouTube Analytics, last 28 days vs the 28 before · read-only, no earnings</small></h2>
  <div class="row"><button class="go" id="myrun">Refresh</button><span class="muted" id="myrange"></span></div></div>
<div id="myout"></div>
<div class="grid g2">
  <div class="card"><h2>Best time to post <small>from how your past uploads did · ≈4 quota units</small></h2>
    <button class="ghost" id="mybest">Work it out</button><div id="mybestout" style="margin-top:12px"></div></div>
  <div class="card"><h2>Click-through rate <small>impressions and CTR come from YouTube's daily reports</small></h2><div id="myctr" class="muted">Load My channel first.</div></div>
</div>`);
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
async function runMy() {
  const out = $("#myout", myTab); busy(out, "Reading YouTube Analytics…");
  try {
    const d = await api("mychannel", { timeZone: TZ });
    const t = d.totals, p = d.previous;
    $("#myrange", myTab).textContent = `${d.range.startDate} → ${d.range.endDate}`;
    const stat = (v, k, now, prev) => `<div class="stat"><div class="v">${v} ${delta(now, prev)}</div><div class="k">${k}</div></div>`;
    out.innerHTML = `
    <div class="card"><div class="stats">
      ${stat(nfmt(t.views), "views", t.views, p.views)}
      ${stat(nfmt((t.estimatedMinutesWatched || 0) / 60), "watch hours", t.estimatedMinutesWatched, p.estimatedMinutesWatched)}
      ${stat(dur(Math.round(t.averageViewDuration || 0)), "average view", t.averageViewDuration, p.averageViewDuration)}
      ${stat((t.averageViewPercentage || 0).toFixed(1) + "%", "of each video watched", t.averageViewPercentage, p.averageViewPercentage)}
      ${stat(((t.subscribersGained || 0) - (t.subscribersLost || 0) >= 0 ? "+" : "") + nfmt((t.subscribersGained || 0) - (t.subscribersLost || 0)), "subscribers (net)", t.subscribersGained - t.subscribersLost, p.subscribersGained - p.subscribersLost)}
      ${stat(nfmt(t.likes), "likes", t.likes, p.likes)}
    </div></div>
    <div class="grid g2">
      <div class="card"><h2>Where views come from</h2>${bars(d.traffic, { label: r => TRAFFIC[r.insightTrafficSourceType] || r.insightTrafficSourceType, value: r => r.views })}</div>
      <div class="card"><h2>Shorts vs long videos</h2>${bars(d.contentTypes, { label: r => TYPES[r.creatorContentType] || r.creatorContentType, value: r => r.views })}
        <div class="muted" style="margin-top:10px">${d.contentTypes.map(r => `${esc(TYPES[r.creatorContentType] || r.creatorContentType)}: ${r.averageViewPercentage.toFixed(1)}% watched on average`).join(" · ")}</div>
        <h2 style="margin-top:18px">Views by weekday <small>average per day</small></h2>${bars(d.viewersByWeekday, { label: r => r.label, value: r => r.avgViews })}</div>
    </div>
    <div class="card"><h2>Top videos <small>last 28 days · click Retention to see where viewers leave</small></h2>
      <table><tr><th></th><th>video</th><th class="num">views</th><th class="num">avg viewed</th><th class="num">impressions</th><th class="num">CTR</th><th class="num">subs</th><th></th></tr>
      ${d.topVideos.map(v => `<tr><td>${v.thumbnail ? `<a href="https://www.youtube.com/watch?v=${esc(v.video)}" target="_blank" rel="noopener"><img class="thumb" src="${esc(v.thumbnail)}" alt=""></a>` : ""}</td>
        <td>${esc(v.title || v.video)}<div class="muted">${v.publishedAt ? ago(v.publishedAt) : ""}</div></td><td class="num">${nfmt(v.views)}</td>
        <td class="num">${v.averageViewPercentage.toFixed(1)}%</td><td class="num">${v.impressions != null ? nfmt(v.impressions) : "—"}</td><td class="num">${pct(v.ctr)}</td>
        <td class="num">${nfmt(v.subscribersGained)}</td><td><button class="ghost" data-ret="${esc(v.video)}">Retention</button></td></tr>
        <tr hidden data-retrow="${esc(v.video)}"><td colspan="8"></td></tr>`).join("")}</table></div>`;
    renderCtr(d.ctrStatus);
  } catch (e) { failBox(out, e); }
}
function renderCtr(status) {
  const el = $("#myctr", myTab);
  if (status === "not started") {
    el.innerHTML = `YouTube only shares impressions and CTR through daily report files. Turn them on once; the first data arrives in about 24–48 hours, then CTR shows in Top videos.
      <div style="margin-top:10px"><button class="go" id="myctrgo">Start CTR reports</button></div>`;
    $("#myctrgo", myTab).onclick = async () => { const r = await api("mychannel-ctr-start", {}); el.textContent = r.note; };
  } else el.textContent = status === "unavailable" ? "Could not read the CTR reports." : "CTR reports: " + status + ".";
}
async function showRetention(id) {
  const row = myTab.querySelector(`[data-retrow="${CSS.escape(id)}"]`), cell = row.firstElementChild;
  if (!row.hidden) { row.hidden = true; return; }
  row.hidden = false; cell.innerHTML = '<span class="spin"></span>';
  try {
    const d = await api("mychannel-retention", { video: id });
    if (!d.curve.length) { cell.innerHTML = '<span class="muted">Not enough views yet for a retention curve.</span>'; return; }
    const W = 600, H = 160, maxY = Math.max(1, ...d.curve.map(c => c.audienceWatchRatio));
    const pts = d.curve.map(c => `${(c.elapsedVideoTimeRatio * W).toFixed(1)},${(H - c.audienceWatchRatio / maxY * H).toFixed(1)}`).join(" ");
    const dx = d.steepestDrop ? d.steepestDrop.at * W : null;
    cell.innerHTML = `<svg class="gw-curve" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Audience retention curve">
      ${dx != null ? `<line x1="${dx}" x2="${dx}" y1="0" y2="${H}" stroke="var(--red)" stroke-dasharray="4 4"/>` : ""}
      <polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
      <div class="muted">${d.steepestDrop ? `Steepest drop at ${Math.round(d.steepestDrop.at * 100)}% of the video (red line). Look at what happens just before it.` : ""} Curve: share of viewers still watching at each point.</div>`;
  } catch (e) { cell.innerHTML = `<span class="muted">${esc(e.message)}</span>`; }
}
myTab.addEventListener("click", e => { const b = e.target.closest("[data-ret]"); if (b) showRetention(b.dataset.ret); });
$("#myrun", myTab).onclick = runMy;
$("#mybest", myTab).onclick = async () => {
  const out = $("#mybestout", myTab); out.innerHTML = '<span class="spin"></span>';
  try {
    const d = await api("mychannel-besttime", { timeZone: TZ });
    const b = d.best || {};
    out.innerHTML = `<p>${b.day || b.slot ? `Your uploads did best on <b>${esc(b.day ? b.day.label : "—")}</b>, posted <b>${esc(b.slot ? b.slot.label : "—")}</b> (${esc(d.timeZone)}).` : "Not enough uploads yet to compare."}</p>
      <h3 class="muted" style="margin:12px 0 6px">By weekday <small>typical views vs your median</small></h3>${bars(d.byDay, { label: r => `${r.label} (${r.uploads})`, value: r => r.medianMultiple, fmt: x => x.toFixed(2) + "×", best: r => b.day && r.label === b.day.label })}
      <h3 class="muted" style="margin:12px 0 6px">By time posted</h3>${bars(d.bySlot, { label: r => `${r.label} (${r.uploads})`, value: r => r.medianMultiple, fmt: x => x.toFixed(2) + "×", best: r => b.slot && r.label === b.slot.label })}
      <div class="method">${esc(d.method)}</div>`;
  } catch (e) { failBox(out, e); }
};
GROW.mychannel = () => { if (!myTab.dataset.loaded) { myTab.dataset.loaded = 1; runMy(); } };

// ---------- COMPETITORS ----------
const cpTab = tab("competitors", `
<div class="card"><h2>Competitor watchlist <small>checked every hour through free channel feeds · alerts when an upload beats its channel</small></h2>
  <form class="row" id="cpadd"><input type="text" id="cpurl" placeholder="@handle or channel URL" style="flex:3"><button class="go" type="submit">Watch channel</button>
  <button class="ghost" type="button" id="cpcheck">Check now</button><button class="ghost" type="button" id="cpseen">Mark all seen</button></form>
  <div class="muted" id="cprule" style="margin-top:8px"></div></div>
<div class="card"><h2>Alerts <small id="cpcount"></small></h2><div id="cpalerts"></div></div>
<div class="card"><h2>Watched channels</h2><div id="cplist"></div></div>`);
function renderCompetitors(d) {
  $("#cprule", cpTab).textContent = d.rule + " Adding a channel costs about 3 quota units.";
  $("#cpcount", cpTab).textContent = d.unseen ? `${d.unseen} new` : "";
  $("#cpalerts", cpTab).innerHTML = d.alerts.map(a => `<div class="gw-alert${a.seen ? "" : " new"}">
      <span class="badge ${a.reason === "outlier" ? "b-green" : "b-blue"}">${a.multiple.toFixed(1)}× · ${esc(a.reason)}</span>
      <div><a class="gw-t" href="https://www.youtube.com/watch?v=${esc(a.video_id)}" target="_blank" rel="noopener">${esc(a.title)}</a>
        <div class="muted">${esc(a.channel_title || "")} · ${a.published_at ? ago(a.published_at) : ""}</div></div>
      <span class="num muted">${nfmt(a.views)} views</span></div>`).join("") || '<span class="muted">No alerts in the last 14 days. They appear when a watched channel posts something that takes off.</span>';
  $("#cplist", cpTab).innerHTML = d.channels.length ? `<table><tr><th>channel</th><th class="num">median views</th><th class="num">videos seen</th><th>latest upload</th><th></th></tr>
    ${d.channels.map(c => `<tr><td><a href="https://www.youtube.com/channel/${esc(c.channelId)}" target="_blank" rel="noopener">${esc(c.title || c.channelId)}</a></td>
      <td class="num">${nfmt(c.median)}</td><td class="num">${c.videos}</td>
      <td>${c.latest ? `${esc(c.latest.title)}<div class="muted">${ago(c.latest.publishedAt)} · ${nfmt(c.latest.views)} views</div>` : "—"}</td>
      <td><button class="ghost" data-rm="${esc(c.channelId)}" aria-label="Stop watching ${esc(c.title || "")}">Remove</button></td></tr>`).join("")}</table>`
    : '<span class="muted">No channels yet. Add the creators you compete with.</span>';
}
const loadCompetitors = async (route = "competitors", body = {}) => { try { renderCompetitors(await api(route, body)); } catch {} };
$("#cpadd", cpTab).onsubmit = async e => { e.preventDefault(); const url = $("#cpurl", cpTab).value.trim(); if (!url) return;
  await loadCompetitors("competitors-add", { url }); $("#cpurl", cpTab).value = ""; };
$("#cpcheck", cpTab).onclick = async () => { toast("Checking channel feeds…"); await loadCompetitors("competitors-check"); toast("Feeds checked."); };
$("#cpseen", cpTab).onclick = () => loadCompetitors("competitors-seen");
cpTab.addEventListener("click", e => { const b = e.target.closest("[data-rm]"); if (b) loadCompetitors("competitors-remove", { channelId: b.dataset.rm }); });
GROW.competitors = () => loadCompetitors();

// ---------- IDEAS ----------
const idTab = tab("ideas", `
<div class="card"><h2>Today's ideas <small id="iddate"></small></h2><div id="idlist"></div><div class="method" id="idsrc"></div></div>`);
const KIND = { competitor: ["b-green", "Competitor"], short: ["b-blue", "Short"], search: ["b-yellow", "Search"] };
async function loadIdeas() {
  const el = $("#idlist", idTab); busy(el);
  try {
    const d = await api("ideas", {});
    $("#iddate", idTab).textContent = `${new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })} · ${d.considered} candidates looked at`;
    $("#idsrc", idTab).textContent = d.sources;
    el.innerHTML = d.ideas.map(i => `<div class="gw-idea"><span class="badge ${KIND[i.kind][0]}">${KIND[i.kind][1]}</span>
      <div>${i.url ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.title)}</a>` : `<b>${esc(i.title)}</b>`}<div class="muted">${esc(i.why)}</div></div>
      <div style="text-align:right">${meter(i.score / 100, i.score >= 70 ? "green" : i.score >= 50 ? "yellow" : "red", true)}<div><button class="ghost" data-write="${esc(i.title)}">Write titles</button></div></div></div>`).join("")
      || '<span class="muted">Nothing yet. Watch some competitors, add Radar terms or research keywords, and ideas show up here.</span>';
  } catch (e) { failBox(el, e); }
}
idTab.addEventListener("click", e => { const b = e.target.closest("[data-write]"); if (!b) return;
  $("#wtopic", wrTab).value = b.dataset.write; showTab("write"); runTitles(); });
GROW.ideas = loadIdeas;

// ---------- WRITE ----------
const wrTab = tab("write", `
<div class="card"><h2>Write <small>title ideas, description and tags · <span id="waistat">checking for a local AI model…</span></small></h2>
  <div class="grid" style="gap:8px">
    <div class="row"><input type="text" id="wtopic" placeholder="What is the video about? e.g. GTA 6 bank heist with no alarms" style="flex:3"><input type="text" id="wkw" placeholder="focus keyword (optional)" style="flex:1"></div>
    <textarea id="wnotes" rows="2" placeholder="What happens in the video (optional, makes the description better)"></textarea>
    <div class="row"><button class="go" id="wtitles">Title ideas</button><button class="ghost" id="wdesc">Description &amp; tags</button></div>
  </div></div>
<div class="grid g2"><div class="card"><h2>Titles <small id="wsrc"></small></h2><div id="wtout" class="muted">Nothing yet.</div></div>
  <div class="card"><h2>Test your own title</h2><input type="text" id="wmine" placeholder="Type a title to score it as you type" style="width:100%"><div id="wmineout" style="margin-top:10px"></div></div></div>
<div class="card"><h2>Description &amp; tags <small id="wdsrc"></small></h2><div id="wdout" class="muted">Nothing yet.</div></div>`);
const checksHtml = (c) => c.checks.map(k => `<div class="check ${k.pass ? "pass" : "fail"}"><span class="mark">${k.pass ? "✔" : "✘"}</span><span style="flex:1">${esc(k.label)} <span class="muted">(${k.weight})</span></span><span class="muted">${esc(k.detail)}</span></div>`).join("");
const estimateHtml = (v) => `<div class="method">vidIQ-style estimate: <b>${v.score}</b>${v.matched.length ? " · " + v.matched.map(m => `${esc(m.label)} ${m.points > 0 ? "+" : ""}${m.points}`).join(" · ") : ""}. A rough guess from 152 titles vidIQ scored, not a click forecast.</div>`;
async function runTitles() {
  const topic = $("#wtopic", wrTab).value.trim(); if (!topic) return toast("Say what the video is about first.");
  const out = $("#wtout", wrTab); out.innerHTML = '<span class="spin"></span>';
  try {
    const d = await api("write-titles", { topic, keyword: $("#wkw", wrTab).value.trim(), notes: $("#wnotes", wrTab).value.trim() });
    $("#wsrc", wrTab).textContent = "from " + d.source;
    out.innerHTML = `<table>${d.titles.map(t => `<tr><td>${esc(t.title)}<div class="muted">${esc(t.style)}</div></td><td class="num"><span class="badge ${t.score >= 80 ? "b-green" : t.score >= 55 ? "b-yellow" : "b-red"}">${t.score}</span></td>
      <td><button class="ghost" data-copy="${esc(t.title)}">Copy</button></td></tr>`).join("")}</table>
      <div class="method">Sorted by title style, learned from videos saved in OpenIQ: ${d.styles.filter(s => s.lift !== 1).map(s => `${esc(s.id)} ${s.lift}× usual views (${s.videos} videos)`).join(" · ") || "not enough saved videos yet"}. Use it for variety, not to pick a winner: on channels it had not seen, it chose the higher-viewed title only about half the time. The number is the format checklist.</div>`;
  } catch (e) { out.textContent = e.message; }
}
$("#wtitles", wrTab).onclick = runTitles;
$("#wdesc", wrTab).onclick = async () => {
  const title = $("#wmine", wrTab).value.trim() || $("#wtopic", wrTab).value.trim(); if (!title) return toast("Type a topic or a title first.");
  const out = $("#wdout", wrTab); out.innerHTML = '<span class="spin"></span>';
  try {
    const d = await api("write-description", { title, keyword: $("#wkw", wrTab).value.trim() || $("#wtopic", wrTab).value.trim(), notes: $("#wnotes", wrTab).value.trim() });
    $("#wdsrc", wrTab).textContent = "from " + d.source;
    out.innerHTML = `<textarea rows="12" style="width:100%" aria-label="Description">${esc(d.description)}</textarea>
      <div style="margin-top:10px">${d.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div>
      <div class="row" style="margin-top:8px"><button class="ghost" data-copy="${esc(d.description)}">Copy description</button><button class="ghost" data-copy="${esc(d.tags.join(", "))}">Copy tags</button></div>
      <div class="method">Tags are YouTube's own autocomplete for the keyword (free).</div>`;
  } catch (e) { out.textContent = e.message; }
};
let mineTimer = null;
$("#wmine", wrTab).oninput = () => { clearTimeout(mineTimer); mineTimer = setTimeout(async () => {
  const title = $("#wmine", wrTab).value.trim(); if (!title) { $("#wmineout", wrTab).innerHTML = ""; return; }
  const c = await api("title-score", { title, keyword: $("#wkw", wrTab).value.trim() });
  $("#wmineout", wrTab).innerHTML = `<div class="bigscore">${c.score}<small>/100</small></div>${checksHtml(c)}${estimateHtml(c.vidiqEstimate)}`; }, 250); };
document.addEventListener("click", e => { const b = e.target.closest("[data-copy]"); if (!b) return;
  navigator.clipboard.writeText(b.dataset.copy).then(() => toast("Copied.")); });
GROW.write = async () => {
  const s = await api("ai-status", {}).catch(() => null);
  $("#waistat", wrTab).innerHTML = s && s.ready ? `written by ${s.provider === "claude" ? "Claude" : "your AI server"} (${esc(s.model)})` : "AI off, using proven title patterns";
};

// ---------- COMMENTS ----------
const coTab = tab("comments", `
<div class="card"><h2>Comment insights <small>what viewers ask for, question and complain about · 1 quota unit per 100 comments</small></h2>
  <form class="row" id="coform"><input type="text" id="courl" placeholder="YouTube video URL — yours or a competitor's" style="flex:3">
  <select id="comax" aria-label="How many comments"><option value="300">300 comments</option><option value="100">100</option><option value="1000">1000</option></select>
  <button class="go" type="submit">Read comments</button></form></div>
<div id="coout"></div>`);
$("#coform", coTab).onsubmit = async e => {
  e.preventDefault(); const out = $("#coout", coTab); busy(out, "Reading comments…");
  try {
    const d = await api("comments", { url: $("#courl", coTab).value.trim(), max: Number($("#comax", coTab).value) });
    const list = (rows) => rows.length ? `<ul class="gw-list">${rows.map(c => `<li>${esc(c.text.slice(0, 280))} <span class="muted">· ${nfmt(c.likes)} likes</span></li>`).join("")}</ul>` : '<span class="muted">None.</span>';
    out.innerHTML = `<div class="card"><div class="stats">${[["request", "requests"], ["question", "questions"], ["praise", "praise"], ["complaint", "complaints"], ["other", "other"]]
      .map(([k, l]) => `<div class="stat"><div class="v">${d.counts[k]}</div><div class="k">${l}</div></div>`).join("")}</div>
      <div class="muted" style="margin-top:8px">${d.total} comments read.</div>
      ${d.summary ? `<h2 style="margin-top:14px">What viewers want <small>AI summary</small></h2><div style="white-space:pre-wrap">${esc(d.summary)}</div>` : ""}</div>
      <div class="gw-cols">
        <div class="card"><h2>Requests <small>video ideas from your audience</small></h2>${list(d.examples.request)}</div>
        <div class="card"><h2>Questions <small>answer in a pinned comment or the next video</small></h2>${list(d.examples.question)}</div>
        <div class="card"><h2>Complaints</h2>${list(d.examples.complaint)}</div>
        <div class="card"><h2>Repeated words</h2>${d.phrases.map(([p, n]) => `<span class="tag">${esc(p)} <span class="muted">${n}</span></span>`).join("") || '<span class="muted">—</span>'}
          <h2 style="margin-top:14px">Most liked</h2>${list(d.mostLiked.slice(0, 5))}</div>
      </div>`;
  } catch (e) { failBox(out, e); }
};

// ---------- THUMBNAIL ----------
const thTab = tab("thumbs", `
<div class="card"><h2>Thumbnail score <small>checked on this Mac: faces, text, contrast, colour and clutter at feed size · free</small></h2>
  <form class="row" id="thform"><input type="text" id="thin" placeholder="YouTube video URL, or full path to an image e.g. /Users/you/cover.jpg" style="flex:3"><button class="go" type="submit">Score</button></form></div>
<div id="thout"></div>`);
$("#thform", thTab).onsubmit = async e => {
  e.preventDefault(); const out = $("#thout", thTab); busy(out, "Measuring…");
  try {
    const d = await api("thumb-score", { input: $("#thin", thTab).value.trim() });
    out.innerHTML = `<div class="grid g2"><div class="card">${d.imageUrl ? `<img src="${esc(d.imageUrl)}" alt="Thumbnail" style="width:100%;border-radius:var(--r)">` : `<div class="muted">${esc(d.input)}</div>`}
      <div class="muted" style="margin-top:8px">Text found: ${d.measurements.text.length ? d.measurements.text.map(esc).join(" / ") : "none"}</div></div>
      <div class="card"><div class="bigscore">${d.score}<small>/100</small> <span class="badge b-${d.grade}">${d.grade === "green" ? "strong" : d.grade === "yellow" ? "okay" : "weak"}</span></div>${checksHtml(d)}<div class="method">${esc(d.method)}</div></div></div>`;
  } catch (e) { failBox(out, e); }
};
})();
