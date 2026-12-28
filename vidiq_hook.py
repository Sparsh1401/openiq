#!/usr/bin/env python3
"""Save vidIQ MCP results into OpenIQ's vidiq_knowledge table (POST /api/vidiq-save).

As a Claude Code PostToolUse hook: reads the hook JSON on stdin.
Backfill a past session:           vidiq_hook.py <session.jsonl> [project]
Short-form posts found by outliers / youtube_search / IG+TikTok search also go to the radar (POST /api/radar-import).
Re-import every saved search:      vidiq_hook.py --radar
"""
import datetime, json, os, re, sys, urllib.request

API = "http://127.0.0.1:8787/api/"
PREFIX = "mcp__vidiq__"
SKIP = {"vidiq_balance", "vidiq_before_scripts_outlines_and_edits",
        "vidiq_before_stating_script_length", "vidiq_before_titles_thumbnails_and_ideas"}  # no data in these


def post(route, body):
    req = urllib.request.Request(API + route, json.dumps(body).encode(),
                                 {"Content-Type": "application/json", "Origin": "http://127.0.0.1:8787"})
    return json.load(urllib.request.urlopen(req, timeout=8))


def text_of(response):
    """MCP results arrive as a string, or as a list / {"content": list} of text blocks."""
    if isinstance(response, dict) and isinstance(response.get("content"), list):
        response = response["content"]
    if isinstance(response, list):
        return "\n".join(b.get("text", "") for b in response if isinstance(b, dict))
    return response if isinstance(response, str) else json.dumps(response)


def save(name, args, response, project=None):
    tool = name.removeprefix(PREFIX)
    result = text_of(response)
    if tool in SKIP or not result.strip():
        return None
    prompt = json.dumps(args, sort_keys=True, ensure_ascii=False)
    if any(k["prompt"] == prompt and k["result"] == result
           for k in post("vidiq-knowledge", {"tool": tool, "limit": 500})["items"]):
        return None
    try:
        credits = json.loads(result)["_credits"]["used"]
    except (ValueError, KeyError, TypeError):
        credits = None
    ref = next((str(args[k]) for k in ("videoId", "channelId", "mcpJobId", "keyword", "query") if args.get(k)), None)
    saved = post("vidiq-save", {"tool": tool, "ref": ref, "prompt": prompt, "result": result,
                                "project": project, "credits": credits})["id"]
    to_radar(tool, args, result)
    return saved


def _num(s):
    """'1M' -> 1000000, '160.3K' -> 160300, 'n/a' -> None."""
    m = re.fullmatch(r"([\d.,]+)\s*([KMB]?)", (s or "").strip(), re.I)
    if not m:
        return None
    try:
        return int(float(m.group(1).replace(",", "")) * {"": 1, "K": 1e3, "M": 1e6, "B": 1e9}[m.group(2).upper()])
    except ValueError:
        return None


def _ts(date):
    return int(datetime.datetime.strptime(date, "%Y-%m-%d").replace(tzinfo=datetime.timezone.utc).timestamp())


def _secs(clock):
    parts = [int(p) for p in clock.split(":")]
    return sum(p * 60 ** i for i, p in enumerate(reversed(parts)))


def radar_posts(tool, args, result):
    """Short-form posts in a vidIQ result, as OpenIQ radar-import rows (Shorts ≤ 3 min, Reels, TikToks)."""
    rows = []
    if tool == "vidiq_outliers" and args.get("contentType") == "short":
        try:  # the MCP wraps the markdown as {"answer": "...", "_credits": {...}}
            result = json.loads(result).get("answer", result)
        except (ValueError, AttributeError):
            pass
        for b in re.split(r"\n### \d+\. ", result)[1:]:
            vid = re.search(r"videoId `([\w-]{11})`", b)
            perf = re.search(r"\*\*Performance:\*\* ([\d.,]+[KMB]?) views · ([\d.,]+)x breakout", b)
            if not (vid and perf):
                continue
            ch = re.search(r"\*\*Channel:\*\* (.+?) · ([\d.,]+[KMB]?) subscribers.*?channelId `([\w-]+)`", b)
            det = re.search(r"published (\d{4}-\d\d-\d\d).*?· ([\d:]+)\s*$", b, re.M)
            rows.append({"platform": "youtube", "postId": vid.group(1), "url": f"https://www.youtube.com/shorts/{vid.group(1)}",
                         "caption": b.split("\n", 1)[0].strip(), "creator": ch and ch.group(1), "creatorId": ch and ch.group(3),
                         "followers": ch and _num(ch.group(2)), "views": _num(perf.group(1)), "breakout": float(perf.group(2).replace(",", "")),
                         "postedAt": det and _ts(det.group(1)), "duration": det and _secs(det.group(2))})
    elif tool == "vidiq_youtube_search":
        for v in json.loads(result).get("results", []):
            m = re.fullmatch(r"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", v.get("duration") or "")
            dur = m and int(m.group(1) or 0) * 3600 + int(m.group(2) or 0) * 60 + int(m.group(3) or 0)
            if v.get("kind") != "video" or not dur or dur > 180:
                continue
            rows.append({"platform": "youtube", "postId": v["id"], "url": f"https://www.youtube.com/shorts/{v['id']}",
                         "caption": v.get("title"), "creator": v.get("channelTitle"), "creatorId": v.get("channelId"),
                         "followers": v.get("subscriberCount"), "views": v.get("viewCount"), "likes": v.get("likeCount"),
                         "comments": v.get("commentCount"), "breakout": v.get("outlierScore"), "duration": dur,
                         "postedAt": int(datetime.datetime.fromisoformat(v["publishedAt"].replace("Z", "+00:00")).timestamp())})
    elif tool == "vidiq_instagram_tiktok_outlier_search":
        for b in re.split(r"\n(?=\*\*@)", result):
            head = re.match(r"\*\*@([\w.]+)\*\* — \"(.*?)\"", b, re.S)
            stats = re.search(r"([\d.,]+[KMB]?) views \(([\d.,]+)x their median.*?· ([\d.,]+[KMB]?) followers.*?posted (\d{4}-\d\d-\d\d)", b)
            url = re.search(r"https://www\.(instagram|tiktok)\.com/\S+", b)
            if not (head and stats and url):
                continue
            pid = re.search(r"/(?:reel|video)/([\w-]+)", url.group(0))
            rows.append({"platform": url.group(1), "postId": pid.group(1) if pid else url.group(0), "url": url.group(0),
                         "caption": head.group(2)[:300], "creator": head.group(1), "followers": _num(stats.group(3)),
                         "views": _num(stats.group(1)), "breakout": float(stats.group(2).replace(",", "")), "postedAt": _ts(stats.group(4))})
    return [{k: v for k, v in r.items() if v is not None} for r in rows]


def to_radar(tool, args, result):
    rows = radar_posts(tool, args, result)
    return post("radar-import", {"posts": rows, "source": "vidiq"})["imported"] if rows else 0


def backfill_radar():
    """Re-import every saved vidIQ search into the radar (safe to repeat: posts upsert, snapshots add)."""
    for k in post("vidiq-knowledge", {"limit": 500})["items"]:
        try:
            n = to_radar(k["tool"], json.loads(k["prompt"] or "{}"), k["result"])
        except ValueError:
            continue
        if n:
            print(k["id"], k["tool"], "->", n, "posts")


def backfill(path, project=None):
    calls = {}
    for line in open(path):
        content = (json.loads(line).get("message") or {}).get("content")
        for b in content if isinstance(content, list) else []:
            if b.get("type") == "tool_use" and b["name"].startswith(PREFIX):
                calls[b["id"]] = (b["name"], b["input"])
            elif b.get("type") == "tool_result" and b.get("tool_use_id") in calls and not b.get("is_error"):
                name, args = calls[b["tool_use_id"]]
                print(name.removeprefix(PREFIX), "->", save(name, args, b["content"], project))


if __name__ == "__main__":
    if sys.argv[1:] == ["--radar"]:
        backfill_radar()
    elif len(sys.argv) > 1:
        backfill(*sys.argv[1:3])
    else:
        try:
            h = json.load(sys.stdin)
            save(h["tool_name"], h.get("tool_input") or {}, h.get("tool_response"), os.path.basename(h.get("cwd", "")) or None)
        except Exception as e:  # never block the session; show why it was not saved
            print(f"vidIQ result not saved to OpenIQ: {e}", file=sys.stderr)
            sys.exit(1)
