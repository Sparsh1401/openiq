# OpenIQ — free local vidIQ alternative

Built from a reverse-engineering study of the vidIQ extension (see `../../VIDIQ-ANALYSIS.md`).
Zero npm dependencies. Runs on your own computer only, Mac or Windows (binds `127.0.0.1`).

## Set up with an AI agent

Clone this repo, open it in Claude Code, Codex or another coding agent, and say "set up OpenIQ". The steps for Mac and Windows are in `.claude/skills/setup-openiq/SKILL.md`.

## Run

```bash
node server.js          # needs Node 22.13+ (built-in SQLite)
open http://127.0.0.1:8787
```

First launch: open **Settings** in the left nav and paste your YouTube Data API v3 key
(free, 10,000 units/day). It is stored only in `data/config.json`.

## Features (and how each vidIQ equivalent works)

| Tab | What it does | vidIQ equivalent | Method difference |
|---|---|---|---|
| Account switcher (left rail) | your YouTube and Instagram profile pictures; click one to work in that account: nav, Radar, Upload and Cover follow it | Account switcher | profile name/picture from your own login (`accounts` route, cached 1 h) |
| Radar (home) | Shorts/Reels/TikToks ranked by working score, for **any topic**: type it in the search box (YouTube, last 30 days, ≈130 units, reused for 6 h), or see what your saved search terms collect every 6 h. Two filter rows, both found automatically: **Topic** (words many of the titles share) and **Format** (Tips & how-to, Ranking & lists, Comparison, Secrets & hidden, Reaction, Challenge & experiment, Story & POV, Compilation, Funny). Each chip shows posts and average score. |
| Radar "more like this" | `POST /api/radar {seed: <video id or link>}`: Shorts like that video, its own channel left out (≈101 units, reused 6 h) | Outliers with a seed video | vidIQ matches only the seed's title wording (a "Most Money" title gives money videos); OpenIQ builds the query from title **and tags** (`seedQuery` in `shortform.js`) |
| Hashtag search | type `#gta6` in the Radar search box (`POST /api/radar {hashtag}`): the hashtag's size on YouTube (videos and channels), its Shorts ranked by working score, related hashtags with their own size (click one to search it). Instagram: open the hashtag on instagram.com with the extension and its post count, top posts and related hashtags are saved here (`POST /api/ig-hashtag-save`, kept 7 days) and merged into the same search | Instagram story hashtag search, TikTok hashtag-page overlay | YouTube from the public `/hashtag/<tag>/shorts` page (0 units) + `videos.list` (≈1 unit) instead of `search.list` (100). Instagram exactly as vidIQ's extension does it: same-origin `fetch("/api/v1/tags/search/?q=")` and `/api/v1/tags/web_info/` with your Instagram login (`extension/instagram.js`); the official Graph hashtag API needs Meta App Review. TikTok is blocked on this network |
| Reference reels | `POST /api/reference-save` / `POST /api/references {project?, q?}`: analysed competitor reels with vidIQ's annotation fields (concept, hook 0–3 s, format, execution, audio), beats, picks, verdict and local files (video, transcript, contact sheet); table `ref_reels` | Instagram/TikTok outlier annotations | vidIQ writes these with a vision model on its server; here they are written locally from Whisper + frames, 0 credits |
| Video SEO | 0–100 scorecard + weighted checklist, tags, VPH, outlier multiple, engagement | Scorecard + checklist | vidIQ's SEO score is computed on their server from a crawl DB; OpenIQ's weights are transparent and shown per item |
| Keyword Research | autocomplete expansion + demand/competition/opportunity scores | Keyword research | vidIQ's "search volume" is a modelled estimate from their DB; OpenIQ estimates demand from typing effort (how few letters before YouTube autocomplete suggests the keyword; matched vidIQ's order on 4 test keywords) and competition from live top-result strength (median views + freshness) |
| Channel / Competitors | uploads with views/hour, outlier multiples, engagement | Competitors, Outliers, Most Viewed | same public math; outlier = views ÷ channel-median-views |
| Trending | most-popular by region ranked by VPH | Trending | identical source (public chart) |
| Reels / TikTok lookup | public metadata via yt-dlp | Instagram/TikTok outlier research | same idea (public page metadata, no official API), local instead of hosted |
| Cover | reel cover (9:16) or YouTube thumbnail (16:9) from 1–2 frames of your own clips: headline, second line, red badge, corner text, purple-edged band, game HUD blurred | AI thumbnail generator | no AI and no credits: ffmpeg grabs frames (HDR clips tone-mapped with `~/youtube/.tools/ff`), `cover_render.py` draws with Pillow from `~/youtube/.tools/venv`; output in `data/covers/out/` |
| My channel | your last 28 days vs the 28 before (views, watch hours, average view, % watched, net subscribers), where views come from, Shorts vs long, top videos with a retention curve per video, views by weekday, best time to post | Channel audit, Best time to post | YouTube Analytics API with the read-only scope (no earnings). CTR and impressions are not in that API: **Start CTR reports** creates one YouTube Reporting job (`channel_reach_basic_a1`) and CTR fills in after 24–48 h. Best time compares each upload with your median by weekday and 3-hour slot (≈4 units); the API does not share when your viewers are online |
| Competitors | watch channels; every hour their public RSS feed is read (0 units, new uploads 1 unit per 50) and an alert is raised when a recent upload has 2× its channel's median views, or reaches the median within 48 h | Competitor tracking + alerts | same public data; rule in `compete.js` |
| Ideas | daily ranked list from competitor alerts, Radar Shorts on your saved terms and keywords with demand ≥ 40 and competition ≤ 70, each with its reason | Daily ideas | built from what OpenIQ already collected, 0 units |
| Write | title ideas, description, tags, and a live score for your own title | AI title/description generator | titles from Claude through the Claude Code CLI on this Mac (your plan, model `haiku`, no tools; config `aiProvider` / `aiModel`; `"openai"` + `aiBaseUrl` for an OpenAI-compatible server instead), else proven patterns; tags from YouTube autocomplete; every title scored on a visible checklist |
| Comments | requests, questions, praise and complaints, repeated phrases, most liked; AI summary by Claude | Comment insights | rules in `comments.js`; 1 unit per 100 comments |
| Thumbnail | 0–100 score: contrast, brightness, colour, clutter at feed size, text found and its size, face size | Thumbnail score | measured on this Mac with Apple Vision (`thumb_analyze.swift`, compiled to `data/bin/` on first use) |
| Chrome extension (`extension/`) | card on YouTube watch and Shorts pages: views/hour, outlier ×, views, SEO score, tags to copy; on instagram.com, saves a hashtag's size, top posts and related hashtags when you open it | vidIQ browser extension | asks OpenIQ on this Mac (≈4 units per video, cached 6 h). Install: chrome://extensions → Developer mode → Load unpacked → pick `extension/` |

VPH follows vidIQ's own client rule (recovered from `bundle.bundle.js`, module 58551):
`views ÷ hours-since-publish`, shown only for videos younger than 7 days.

## API quota budget (10,000 units/day)

- video analyze ≈ 4–5 units · channel audit (100 videos) ≈ 8 units · trending 1 unit
- keyword research ≈ 100 units per scored keyword (max 12 per run)
- everything is cached in `data/openiq.db` (stats 6 h, keywords 24 h, trending 1 h) — repeat calls are free

## Local database (`data/openiq.db`, SQLite, built into Node)

- `cache` — API/scrape responses with TTLs (replaces the old JSON files)
- `quota` — YouTube API units spent per day
- `video_snapshots`, `channel_snapshots` — every public stat OpenIQ fetches is stored, so we build our own history over time (the way vidIQ built theirs)
- `keyword_snapshots` — each keyword score, `source` = `openiq` or `vidiq` (paid vidIQ results are kept permanently)
- `tracked` — channels/keywords to follow; tracked channels are re-snapshotted every 6 h while the server runs (~3 units each)

Views/hour for videos older than 7 days uses a snapshot 12–168 h old (vidIQ's own method).
Endpoints: `POST /api/track {kind, ref}`, `/api/untrack`, `/api/tracked`, `/api/history {kind: video|channel|keyword, ref}`, `/api/snapshot`.
Query it directly: `sqlite3 data/openiq.db "select * from channel_snapshots"`.

Shorts, Reels and TikToks in paid vidIQ searches (outliers, youtube_search, IG/TikTok search) also go into the radar via `vidiq_hook.py` (`--radar` to backfill); see `../../VIDIQ-ANALYSIS.md` §7 for how those searches work.

Paid vidIQ keyword results are stored in `keyword_snapshots` with `source = vidiq` (one row per keyword per day), whether the call was fresh or answered from the 24 h cache.

## Shorts benchmarks (`bench_shorts` table)

An imported research dataset, kept apart from the radar's niche posts: YTShorts-92K (Kaggle, CC0), 92,654 public Shorts from 340 channels in 12 topics, published January 2025 – April 2026. The Radar page shows its medians for Tech / Gaming by channel size and by length.

```bash
curl -d '{"file":"/absolute/path/YTShorts-92K_raw_data.json"}' -X POST http://127.0.0.1:8787/api/bench-import   # once; pages of 5,000 rows, re-running is harmless
curl -d '{"topic":"Tech / Gaming"}' -X POST http://127.0.0.1:8787/api/benchmarks   # omit topic for all topics
```

Caveats: view counts were read once per video at varying ages, and channels with under 10k subscribers are few (65 in Tech / Gaming), so that row is a weak guide.

## Upload tab (Instagram Reel + YouTube)

Give the full path of an .mp4/.mov on this Mac.
- **Instagram**: "Upload & stage" uploads but posts nothing; "Publish" (click twice) posts it. Every reel is hosted on vidIQ first (`vidiq_video_upload`, 0 credits) and Meta fetches it by link, the same route vidIQ uses. Meta's direct upload is not used: it is intermittent and rejects reels over ~60 s.
- **YouTube**: uploads private by default (or unlisted/public, or scheduled with an ISO time). After a private or unlisted upload, "Make public" (click twice) makes it public.

## Connections (Settings → Connect YouTube / Connect Instagram)

Browser login like vidIQ's, on your own Google OAuth client and Meta app (`oauth.js`; tokens in `data/oauth.json`, owner-only). Until you connect, the youtube-uploader and instagram MCP tokens are used. Once YouTube is connected, the YouTube API key is optional: Data API calls use the login instead. Scopes: upload, read-only, comments (`force-ssl`) and read-only Analytics — no earnings and no full account management (vidIQ asks for both).
- YouTube login length: OpenIQ refreshes the login every 6 h, shows how long it lasts, and offers **Log in again** 2 days before it ends. While the Google app's publishing status is "Testing", Google ends every login after 7 days; set it to "In production" (Google Cloud console → Google Auth Platform → Audience) and log in once more to remove that limit.
- Google: uses `~/.config/youtube-uploader-mcp/client_secret.json` (Desktop client); redirect `http://127.0.0.1:8787/oauth/google`.
- Meta: paste the app ID + secret once (Settings → Meta app); redirect `http://localhost:8787/oauth/meta` (allowed automatically while the app is in development mode).
- Code: `publish.js`; routes `publish-probe`, `publish-ig-stage`, `publish-ig-status`, `publish-ig-go`, `publish-yt`, `publish-yt-privacy` (Make public after a private upload).

## Files

- `server.js` — all backend logic, scoring formulas, cache, quota tracker
- `public/index.html` — the whole UI
- `db.js` — the SQLite store
- `shortform.js` — short-form radar (Shorts / Reels / TikTok ranking)
- `publish.js` — Instagram Reel + YouTube uploads
- `oauth.js` — Connect buttons (Google + Meta OAuth) and token store
- `compete.js` — competitor feeds and alerts
- `analytics.js` — My channel (Analytics + Reporting APIs), best time to post
- `ideas.js` — daily ideas
- `ai.js`, `writer.js` — optional local AI, titles, descriptions, tags, title score
- `comments.js` — comment insights
- `thumbscore.js`, `thumb_analyze.swift` — thumbnail score
- `public/grow.js` — the Grow tabs (My channel, Competitors, Ideas, Write, Comments, Thumbnail)
- `extension/` — Chrome extension
- `data/` — config.json (your keys), openiq.db

## Tests

`node --test test/*.test.js` (no packages): formats, topic suggestion, working score, and the Grow rules (alerts, feeds, best time, CTR, title, comment, thumbnail and idea scoring).

## Security

The API only accepts POSTs from OpenIQ's own page or a Chrome extension; any other website is refused (403), so a page you visit cannot drive uploads or settings through your browser.
