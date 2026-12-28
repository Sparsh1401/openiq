"use strict";
/**
 * "Connect YouTube" / "Connect Instagram" — browser OAuth like vidIQ's, on your own Google and Meta apps.
 * Tokens live in data/oauth.json (owner-only). Until a platform is connected, the tokens of the
 * youtube-uploader / instagram MCP servers are used, so nothing breaks before you click Connect.
 *
 * One-time app setup cannot be skipped: vidIQ's buttons use vidIQ's own verified apps.
 *  - Google: an OAuth "Desktop" client (client_secret.json). Loopback redirects need no registration.
 *  - Meta: the app ID + app secret (App settings → Basic). localhost redirects work while the app is in development mode.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const FILE = path.join(__dirname, "data", "oauth.json");
const GOOGLE_SECRET = path.join(os.homedir(), ".config/youtube-uploader-mcp/client_secret.json");
const YT_MCP_CACHE = path.join(os.homedir(), ".config/youtube-uploader-mcp/.youtube_uploader_channels_cache");
const ANALYTICS_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly";
const IG_MCP_ACCOUNTS = path.join(os.homedir(), ".config/instagram-mcp/accounts.json");
const GRAPH = "https://graph.facebook.com/v22.0";
const YT_SCOPES = ["youtube.upload", "youtube.readonly", "youtube.force-ssl", "yt-analytics.readonly"].map(s => "https://www.googleapis.com/auth/" + s);
const IG_SCOPES = ["instagram_basic", "instagram_content_publish", "instagram_manage_insights", "instagram_manage_comments",
  "pages_show_list", "pages_read_engagement", "business_management"];

const fail = (msg, code = "oauth_error") => Object.assign(new Error(msg), { code });
const load = () => { try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return {}; } };
const save = (next) => fs.writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const pending = new Map(); // state -> { platform, verifier, redirect, at }

function newState(platform, redirect, verifier = null, back = "") {
  const state = crypto.randomBytes(16).toString("hex");
  pending.set(state, { platform, verifier, redirect, back, at: Date.now() });
  return state;
}
function takeState(state, platform) {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || p.platform !== platform || Date.now() - p.at > 10 * 60 * 1000) throw fail("login expired or did not start here — click Connect again");
  return p;
}

// ---------- Google / YouTube ----------
const WARN_BEFORE_MS = 2 * 24 * 3600 * 1000;

/** What to store from a Google token reply. loginExpiresAt is set only when Google limits the login (7 days while the app is in "Testing"). */
function tokenFields(t, now = Date.now()) {
  return { accessToken: t.access_token, expiresAt: now + t.expires_in * 1000,
    loginExpiresAt: t.refresh_token_expires_in ? now + t.refresh_token_expires_in * 1000 : null, expired: false };
}

/** "ok", "expiring" (under 2 days left) or "expired". */
function loginState(yt, now = Date.now()) {
  if (yt.expired || (yt.loginExpiresAt && yt.loginExpiresAt <= now)) return "expired";
  return yt.loginExpiresAt && yt.loginExpiresAt - now < WARN_BEFORE_MS ? "expiring" : "ok";
}

function googleClient() {
  const c = readJson(GOOGLE_SECRET);
  const inst = c && (c.installed || c.web);
  if (!inst) throw fail("no Google OAuth client at " + GOOGLE_SECRET);
  return inst;
}

/** back: the OpenIQ tab to return to after login. */
function googleStartUrl(origin, back = "") {
  const client = googleClient();
  const verifier = crypto.randomBytes(32).toString("base64url");
  const redirect = origin + "/oauth/google";
  const state = newState("google", redirect, verifier, /^[a-z-]{1,30}$/.test(back) ? back : "");
  return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirect, response_type: "code", scope: YT_SCOPES.join(" "),
    access_type: "offline", prompt: "consent", state,
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  });
}

async function googleCallback({ code, state }) {
  const p = takeState(state, "google");
  const client = googleClient();
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({
    code, client_id: client.client_id, client_secret: client.client_secret, redirect_uri: p.redirect,
    grant_type: "authorization_code", code_verifier: p.verifier }) });
  const t = await r.json();
  if (!t.refresh_token) throw fail("Google did not return a refresh token: " + (t.error_description || t.error || "unknown"));
  const ch = await (await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
    { headers: { Authorization: "Bearer " + t.access_token } })).json();
  const item = ch.items && ch.items[0];
  save({ ...load(), youtube: {
    refreshToken: t.refresh_token, ...tokenFields(t),
    channelId: item ? item.id : null, channelTitle: item ? item.snippet.title : null, scope: t.scope || "", connectedAt: new Date().toISOString() } });
  profileCache = null;
  return { name: item ? item.snippet.title : "YouTube", back: p.back };
}

async function refreshGoogle(refreshToken) {
  const client = googleClient();
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({
    client_id: client.client_id, client_secret: client.client_secret, refresh_token: refreshToken, grant_type: "refresh_token" }) });
  const t = await r.json();
  if (t.access_token) return t;
  if (t.error === "invalid_grant") throw fail("YouTube login expired — click Connect YouTube to log in again", "needs_reconnect");
  throw fail("Google could not refresh the YouTube login: " + (t.error_description || t.error || r.status));
}

// Writes only if the login is still the one that was refreshed (not replaced or disconnected meanwhile).
function patchYoutube(refreshToken, patch) {
  const s = load();
  if (s.youtube && s.youtube.refreshToken === refreshToken) save({ ...s, youtube: { ...s.youtube, ...patch } });
}

let refreshing = null; // one refresh at a time, shared by every caller
function refreshOwn(own) {
  refreshing = refreshing || refreshGoogle(own.refreshToken).then(
    t => { patchYoutube(own.refreshToken, { ...tokenFields(t), refreshToken: t.refresh_token || own.refreshToken }); return t.access_token; },
    e => { if (e.code === "needs_reconnect") patchYoutube(own.refreshToken, { expired: true }); throw e; },
  ).finally(() => { refreshing = null; });
  return refreshing;
}

/** A valid YouTube access token: OpenIQ's own connection first, else youtube-uploader-mcp's. null if neither. */
async function youtubeToken() {
  const own = load().youtube;
  if (own) return own.accessToken && own.expiresAt - Date.now() > 120000 ? own.accessToken : refreshOwn(own);
  const mcp = Object.values(readJson(YT_MCP_CACHE) || {})[0];
  const tok = mcp && mcp.token;
  if (!tok || !tok.refresh_token) return null;
  if (tok.access_token && new Date(tok.expiry).getTime() - Date.now() > 120000) return tok.access_token;
  return (await refreshGoogle(tok.refresh_token)).access_token;
}

/** Refreshes OpenIQ's own login so it stays in use and an ended login is noticed before you need it. */
async function keepAlive() {
  const own = load().youtube;
  if (own && !own.expired) await refreshOwn(own);
}

/** YouTube token that can read Analytics (read-only, no earnings). Only OpenIQ's own login; throws needs_reconnect otherwise. */
async function analyticsToken() {
  const own = load().youtube;
  if (!own || !String(own.scope || "").includes(ANALYTICS_SCOPE))
    throw fail("My channel needs read-only Analytics access — click Connect YouTube in Settings once more", "needs_reconnect");
  return youtubeToken();
}

// ---------- Meta / Instagram ----------
function metaStartUrl(origin, cfg) {
  if (!cfg.metaAppId || !cfg.metaAppSecret) throw fail("add your Meta app ID and app secret in Settings first", "bad_request");
  const redirect = origin.replace("127.0.0.1", "localhost") + "/oauth/meta";
  const state = newState("meta", redirect);
  return "https://www.facebook.com/v22.0/dialog/oauth?" + new URLSearchParams({
    client_id: cfg.metaAppId, redirect_uri: redirect, state, scope: IG_SCOPES.join(","), response_type: "code" });
}

async function metaGet(endpoint, params) {
  const j = await (await fetch(`${GRAPH}/${endpoint}?${new URLSearchParams(params)}`)).json();
  if (j.error) throw fail("Meta: " + (j.error.error_user_msg || j.error.message));
  return j;
}

async function metaCallback({ code, state }, cfg) {
  const p = takeState(state, "meta");
  const short = await metaGet("oauth/access_token", { client_id: cfg.metaAppId, client_secret: cfg.metaAppSecret, redirect_uri: p.redirect, code });
  const long = await metaGet("oauth/access_token", { grant_type: "fb_exchange_token", client_id: cfg.metaAppId,
    client_secret: cfg.metaAppSecret, fb_exchange_token: short.access_token });
  const pages = await metaGet("me/accounts", { fields: "name,access_token,instagram_business_account{id,username}", access_token: long.access_token });
  const page = (pages.data || []).find(pg => pg.instagram_business_account);
  if (!page) throw fail("no Facebook Page with a linked Instagram professional account was granted");
  const ig = page.instagram_business_account;
  // A Page token made from a long-lived user token does not expire.
  save({ ...load(), instagram: { userId: ig.id, username: ig.username, pageToken: page.access_token, pageName: page.name, connectedAt: new Date().toISOString() } });
  return "@" + ig.username;
}

/** { user_id, access_token, username } for Instagram: OpenIQ's own connection first, else instagram-mcp's. */
function instagramAccount() {
  const own = load().instagram;
  if (own) return { user_id: own.userId, access_token: own.pageToken, username: own.username };
  const a = (readJson(IG_MCP_ACCOUNTS) || [])[0];
  if (!a || !a.access_token) throw fail("Instagram is not connected — click Connect Instagram in Settings");
  return { user_id: a.user_id, access_token: a.access_token, username: a.account_name };
}

function status(cfg) {
  const s = load();
  const ytMcp = readJson(YT_MCP_CACHE), igMcp = readJson(IG_MCP_ACCOUNTS);
  return {
    youtube: s.youtube ? { connected: true, via: "openiq", name: s.youtube.channelTitle,
      login: loginState(s.youtube), loginExpiresAt: s.youtube.loginExpiresAt || null }
      : ytMcp ? { connected: true, via: "youtube-uploader MCP", name: (Object.values(ytMcp)[0] || {}).name } : { connected: false },
    instagram: s.instagram ? { connected: true, via: "openiq", name: "@" + s.instagram.username }
      : igMcp && igMcp[0] ? { connected: true, via: "instagram MCP", name: "@" + igMcp[0].account_name } : { connected: false },
    metaAppReady: !!(cfg.metaAppId && cfg.metaAppSecret),
    googleClientReady: !!readJson(GOOGLE_SECRET),
  };
}

function disconnect(platform) {
  if (!["youtube", "instagram"].includes(platform)) throw fail("platform must be youtube or instagram", "bad_request");
  const { [platform]: _gone, ...rest } = load();
  save(rest);
  profileCache = null;
}

// ---------- Account profiles (name + picture for the account switcher) ----------
const PROFILE_TTL = 60 * 60 * 1000;
let profileCache = null; // { at, value }

async function youtubeProfile() {
  const token = await youtubeToken();
  if (!token) return null;
  const j = await (await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
    { headers: { Authorization: "Bearer " + token } })).json();
  const c = j.items && j.items[0];
  if (!c) throw fail("YouTube: " + ((j.error && j.error.message) || "no channel on this login"));
  return { name: c.snippet.title, handle: c.snippet.customUrl || null,
    avatar: (c.snippet.thumbnails.default || {}).url || null, followers: Number(c.statistics.subscriberCount) || null };
}

async function instagramProfile() {
  let acct;
  try { acct = instagramAccount(); } catch { return null; }
  const j = await metaGet(acct.user_id, { fields: "username,name,profile_picture_url,followers_count", access_token: acct.access_token });
  return { name: j.name || j.username, handle: "@" + j.username, avatar: j.profile_picture_url || null, followers: j.followers_count ?? null };
}

/** Each connected account's name, handle, picture and follower count; null for one not connected. Cached 1 h. */
async function profiles({ fresh = false } = {}) {
  if (!fresh && profileCache && Date.now() - profileCache.at < PROFILE_TTL) return profileCache.value;
  const settle = (pr) => pr.then(v => v, e => ({ error: e.message }));
  const [youtube, instagram] = await Promise.all([settle(youtubeProfile()), settle(instagramProfile())]);
  const value = { youtube, instagram };
  profileCache = { at: Date.now(), value };
  return value;
}

module.exports = { googleStartUrl, googleCallback, tokenFields, loginState, keepAlive, youtubeToken, analyticsToken, metaStartUrl, metaCallback, instagramAccount, status, disconnect, profiles };
