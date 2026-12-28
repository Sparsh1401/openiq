"use strict";
/**
 * Optional AI for Write and Comments. Default: Claude through the Claude Code CLI already logged in on this
 * Mac (your plan, no API key, no download). Runs with no tools, no MCP servers, no settings and no saved session.
 * config.json: "aiProvider": "claude" (default) | "openai" (any OpenAI-compatible server, e.g. Ollama) | "off";
 * "aiModel" (claude default "haiku"); "aiBaseUrl" / "aiKey" for the openai provider.
 * Every feature that uses it also works without it, with rule-based output.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const WINDOWS = process.platform === "win32";
const CLAUDE_BIN = [path.join(os.homedir(), WINDOWS ? ".local/bin/claude.exe" : ".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"].find(p => fs.existsSync(p)) || null;
const TIMEOUT_MS = 90000;
const unavailable = (msg) => Object.assign(new Error(msg), { code: "ai_unavailable" });

function claudeRun(model, system, user) {
  const { username, homedir } = os.userInfo();
  const args = ["-p", "--model", model, "--system-prompt", system, "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--setting-sources", ""];
  return new Promise((resolve, reject) => {
    const child = execFile(CLAUDE_BIN, args, { cwd: os.tmpdir(), timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024,
      env: WINDOWS ? process.env : { HOME: homedir, USER: username, LOGNAME: username, PATH: "/usr/bin:/bin" } },
      (err, stdout, stderr) => {
        const out = String(stdout || "").trim();
        if (err || !out || /not logged in/i.test(out)) return reject(unavailable("Claude: " + (out || String(stderr || err && err.message)).split("\n")[0].slice(0, 200)));
        resolve(out);
      });
    child.stdin.end(user);
  });
}

async function openaiRun(base, model, key, system, user, temperature) {
  const headers = { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) };
  let res;
  try {
    res = await fetch(base + "/chat/completions", { method: "POST", headers, signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({ model, temperature, messages: [{ role: "system", content: system }, { role: "user", content: user }] }) });
  } catch { throw unavailable("no AI server answering at " + base); }
  const j = await res.json().catch(() => ({}));
  const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!text) throw unavailable("AI: " + ((j.error && (j.error.message || j.error)) || "empty answer"));
  return text.trim();
}

function createAi(readConfig) {
  const conf = () => {
    const c = readConfig(), provider = c.aiProvider || (CLAUDE_BIN ? "claude" : "off");
    return { provider, model: c.aiModel || (provider === "claude" ? "haiku" : "llama3.2"),
      base: (c.aiBaseUrl || "http://127.0.0.1:11434/v1").replace(/\/$/, ""), key: c.aiKey || "" };
  };

  /** {ready, provider, model} — ready means a request would be attempted. */
  async function status() {
    const { provider, model } = conf();
    return { ready: provider === "claude" ? !!CLAUDE_BIN : provider === "openai", provider, model };
  }

  /** One answer as text. Throws ai_unavailable when the provider is off or fails. */
  async function chat(system, user, { temperature = 0.8 } = {}) {
    const { provider, model, base, key } = conf();
    if (provider === "claude" && CLAUDE_BIN) return claudeRun(model, system, user);
    if (provider === "openai") return openaiRun(base, model, key, system, user, temperature);
    throw unavailable("AI is off");
  }

  return { status, chat };
}

/** Pure: lines of a model's list answer, without numbering, bullets or quotes. */
function listLines(text) {
  return String(text).split("\n").map(l => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "").replace(/^["“]|["”]$/g, "").trim())
    .filter(l => l && l.length <= 120 && !/^(here are|sure|titles?:)/i.test(l));
}

module.exports = { createAi, listLines };
