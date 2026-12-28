---
name: setup-openiq
description: Install, configure, verify or repair OpenIQ (the local YouTube/Instagram research and upload tool in this repo) on a new Mac or Windows PC. Use for "set up OpenIQ", "install this", "connect YouTube", "OpenIQ is not opening", "start OpenIQ at login" or "the login expired".
---

# Set up OpenIQ

OpenIQ is a small Node server with no npm packages. It runs only on the user's computer at http://127.0.0.1:8787 and keeps everything in `data/`.

## Rules

- **The user handles secrets.** Never ask for a key, client secret or token in chat. The user pastes keys into OpenIQ's Settings page and signs in to Google and Meta. Do not print `data/config.json`, `data/oauth.json` or `client_secret.json`.
- Never commit `data/`. It is in `.gitignore`; leave it there.
- Ask before installing software, and before adding a start-at-login entry.
- Never upload, publish or make anything public as a test.
- Do each step, run its check, and move on only when it passes. Skip optional parts the user does not want.

Run all commands from the repo folder.

## 1. Install the tools

| Tool | Needed for | Mac (Homebrew) | Windows (winget, PowerShell) |
|---|---|---|---|
| Node 22.13 or newer | everything (built-in SQLite) | `brew install node` | `winget install OpenJS.NodeJS.LTS` |
| ffmpeg with ffprobe | Upload, Cover | `brew install ffmpeg` | `winget install Gyan.FFmpeg` |
| yt-dlp | Reels/TikTok lookup | `brew install yt-dlp` | `winget install yt-dlp.yt-dlp` |
| Python 3 | Cover | `brew install python` | `winget install Python.Python.3.13` |
| Xcode command line tools | Thumbnail score (Mac only) | `xcode-select --install` | not available |

Only Node is required to start. On Windows, open a new terminal after winget so PATH updates.

For Cover, create the Python environment OpenIQ looks for:

```bash
# Mac
python3 -m venv data/venv && data/venv/bin/python -m pip install pillow
```
```powershell
# Windows
py -m venv data\venv; data\venv\Scripts\python.exe -m pip install pillow
```

**Check:** `node --version` is 22.13 or newer, and the tests pass:

```bash
node --test
```

## 2. Start it

```bash
node server.js
```

Port in use? First see whether OpenIQ is already running there. To use another port, set `PORT` (Mac: `PORT=8790 node server.js`; PowerShell: `$env:PORT=8790; node server.js`). The Chrome extension and `vidiq_hook.py` only work on 8787.

**Check:** this answers with JSON such as `{"hasKey":false,...}`. On Windows PowerShell use `curl.exe`, not `curl`.

```bash
curl http://127.0.0.1:8787/api/settings
```

## 3. Connect YouTube

Pick one. B is needed for uploads and My channel.

**A. API key, research only.** The user opens https://console.cloud.google.com, creates a project, enables **YouTube Data API v3**, creates an **API key**, and pastes it into OpenIQ > Settings.

**B. Google login.** The user does this in the same console:
1. Enable **YouTube Data API v3**, **YouTube Analytics API** and **YouTube Reporting API**.
2. Google Auth Platform: create the app with audience **External**, and add their own Google account under **Test users**.
3. Clients > Create client > type **Desktop app** > download the JSON.
4. Save that file, without opening it in chat, as:
   - Mac: `~/.config/youtube-uploader-mcp/client_secret.json`
   - Windows: `%USERPROFILE%\.config\youtube-uploader-mcp\client_secret.json`
5. In OpenIQ > Settings, click **Connect YouTube** and allow access. Google may warn that the app is not verified: it is the user's own app.

**Login length:** while the Google app is in **Testing**, Google ends each login after 7 days. OpenIQ shows a **Log in again** bar 2 days before. To remove the limit, the user clicks **Publish app** under Audience, then connects once more.

**Check:** `youtube.connected` is true and, for B, `login` is `ok`.

```bash
curl -X POST http://127.0.0.1:8787/api/oauth-status
```

## 4. Connect Instagram (optional)

Needs an Instagram professional account linked to a Facebook Page, and the user's own Meta app.
1. At https://developers.facebook.com the user creates an app and leaves it in development mode.
2. In OpenIQ > Settings > Meta app, they paste the **App ID** and **App secret**.
3. They click **Connect Instagram**. It returns to `http://localhost:8787/oauth/meta`.

Reel uploads also need a vidIQ key in Settings, because the file is hosted on vidIQ for Meta to fetch.

**Check:** the same `oauth-status` call shows `instagram.connected` true.

## 5. Extras (optional)

- **Chrome extension:** chrome://extensions > Developer mode > Load unpacked > choose the `extension` folder.
- **AI titles and comment summaries:** used automatically if Claude Code is installed and logged in. For another OpenAI-compatible server, set `aiProvider: "openai"`, `aiBaseUrl` and `aiModel` in `data/config.json`.
- **Radar searches:** every 6 h it searches the user's saved terms, about 100 of the 10,000 free daily units each. Set `"autoCrawl": false` in `data/config.json` to stop that.
- **Save vidIQ results:** if the user has the vidIQ MCP in Claude Code, add a `PostToolUse` hook with matcher `mcp__vidiq__.*` that runs `vidiq_hook.py` by its full path.

## 6. Start at login (optional, ask first)

**Mac:** write `~/Library/LaunchAgents/local.openiq.plist` with real absolute paths (`which node`, `pwd`), then load it.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.openiq</string>
  <key>ProgramArguments</key><array><string>NODE_PATH</string><string>REPO_PATH/server.js</string></array>
  <key>WorkingDirectory</key><string>REPO_PATH</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>REPO_PATH/server.log</string>
  <key>StandardErrorPath</key><string>REPO_PATH/server.log</string>
</dict></plist>
```
```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.openiq.plist   # start now and at login
launchctl kickstart -k gui/$(id -u)/local.openiq                             # restart after changing code
```

**Windows (PowerShell):**

```powershell
$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute $node -Argument "server.js" -WorkingDirectory (Get-Location).Path
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName OpenIQ -Action $action -Trigger $trigger -Settings $settings
Start-ScheduledTask -TaskName OpenIQ
```

Stop the copy from step 2 first, or the port is taken. **Check:** step 2's check passes again.

## Problems

| What you see | Fix |
|---|---|
| `No such built-in module: node:sqlite` | Node is older than 22.13 |
| `no Google OAuth client at ...` | step 3B.4: the file is missing or in the wrong place |
| `YouTube login expired`, or a yellow bar | click **Log in again** |
| Google shows `access_denied` | add the account under Test users (3B.2) |
| `yt_api_403` | API not enabled, or today's 10,000 free units are used up |
| `ffprobe failed` or `yt-dlp:` errors | tool missing, or not on the PATH of the start-at-login entry |
| `Covers need Python with Pillow` | make `data/venv` (step 1) |
| `Thumbnail score needs a Mac` | expected on Windows |

## Finish

Open http://127.0.0.1:8787 for the user. Tell them what is connected, what was skipped, and when the YouTube login ends if `loginExpiresAt` is set.
