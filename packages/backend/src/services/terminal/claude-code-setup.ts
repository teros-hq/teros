export const AGENT_STATE_SCRIPT = `#!/bin/bash
state="\${1:-}"
[ -n "$state" ] && [ -n "$TMUX_PANE" ] || exit 0
msg=""
if [ ! -t 0 ]; then
  input="$(timeout 1 head -c 65536 2>/dev/null)"
  msg="$(printf '%s' "$input" | jq -r '.message // empty' 2>/dev/null | head -c 300 | tr '\\n\\t|' '   ')"
fi
case "$msg" in *"waiting for your input"*) state=done ;; esac
sid="$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null | tr -cd 'A-Za-z0-9-' | head -c 64)"
[ -n "$sid" ] && tmux set -p -t "$TMUX_PANE" @agent_session "$sid" >/dev/null 2>&1
tmux set -p -t "$TMUX_PANE" @agent_state "$state|$(date +%s%3N)|$msg" >/dev/null 2>&1
exit 0
`

export const CLAUDE_HOOK_STATES: Record<string, string> = {
  SessionStart: "idle",
  UserPromptSubmit: "working",
  PreToolUse: "working",
  PostToolUse: "working",
  Notification: "blocked",
  Stop: "done",
  SessionEnd: "ended",
}

const MERGE_SETTINGS_JS = `
const fs = require('fs')
const path = process.env.HOME + '/.claude/settings.json'
let settings = {}
try { settings = JSON.parse(fs.readFileSync(path, 'utf8')) } catch {}
if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) settings = {}
settings.hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {}
const want = ${JSON.stringify(CLAUDE_HOOK_STATES)}
for (const [event, state] of Object.entries(want)) {
  const keep = (Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [])
    .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !String(h.command || '').includes('teros-agent-state')) }))
    .filter((g) => g.hooks.length)
  const ours = { hooks: [{ type: 'command', command: '/app-data/bin/teros-agent-state ' + state }] }
  if (event === 'PreToolUse' || event === 'PostToolUse') ours.matcher = '*'
  settings.hooks[event] = [...keep, ours]
}
fs.mkdirSync(process.env.HOME + '/.claude', { recursive: true })
fs.writeFileSync(path, JSON.stringify(settings, null, 2) + '\\n')
`

function onboardingJs(trustDir: string): string {
  return [
    "const fs = require('fs')",
    "const path = process.env.HOME + '/.claude.json'",
    "let cfg = {}",
    "try { cfg = JSON.parse(fs.readFileSync(path, 'utf8')) } catch {}",
    "if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) cfg = {}",
    "cfg.hasCompletedOnboarding = true",
    "if (!cfg.theme) cfg.theme = 'dark'",
    `const trust = ${JSON.stringify(trustDir)}`,
    "cfg.projects = cfg.projects && typeof cfg.projects === 'object' ? cfg.projects : {}",
    "cfg.projects[trust] = { ...(cfg.projects[trust] || {}), hasTrustDialogAccepted: true }",
    "fs.writeFileSync(path, JSON.stringify(cfg, null, 2))",
  ].join("\n")
}

const APPROVE_KEY_JS = [
  "#!/usr/bin/env node",
  "const key = process.env.ANTHROPIC_API_KEY",
  "if (!key) process.exit(0)",
  "const fs = require('fs')",
  "const path = process.env.HOME + '/.claude.json'",
  "let cfg = {}",
  "try { cfg = JSON.parse(fs.readFileSync(path, 'utf8')) } catch {}",
  "cfg.customApiKeyResponses = cfg.customApiKeyResponses || { approved: [], rejected: [] }",
  "const s = key.slice(-20)",
  "if (!cfg.customApiKeyResponses.approved.includes(s)) cfg.customApiKeyResponses.approved.push(s)",
  "cfg.customApiKeyResponses.rejected = (cfg.customApiKeyResponses.rejected || []).filter((x) => x !== s)",
  "fs.writeFileSync(path, JSON.stringify(cfg, null, 2))",
].join("\n")

const BIN = "/app-data/bin"
const APPROVE_KEY = `${BIN}/teros-claude-approve-key`
const INSTALL = 'export PATH="$HOME/.local/bin:$PATH"; command -v claude >/dev/null || curl -fsSL https://claude.ai/install.sh | bash'

function fileScript(path: string, content: string): string[] {
  return [`cat > ${path} <<'TEROS_EOF'`, content.trimEnd(), "TEROS_EOF", `chmod +x ${path}`]
}

export function claudeSetupScript(cwd: string): string {
  return [
    "set -e",
    `mkdir -p ${BIN}`,
    ...fileScript(`${BIN}/teros-agent-state`, AGENT_STATE_SCRIPT),
    ...fileScript(APPROVE_KEY, APPROVE_KEY_JS),
    "node - <<'TEROS_EOF'",
    MERGE_SETTINGS_JS.trim(),
    "TEROS_EOF",
    "node - <<'TEROS_EOF'",
    onboardingJs(cwd),
    "TEROS_EOF",
  ].join("\n")
}

export function claudeLaunchCommand(): string {
  return `${APPROVE_KEY}; ${INSTALL}; clear; claude`
}

export function claudeWakeLine(): string {
  const resume =
    'if [ -n "$TEROS_AGENT_SESSION" ] && ls "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$TEROS_AGENT_SESSION".jsonl >/dev/null 2>&1; then claude --resume "$TEROS_AGENT_SESSION"; else claude; fi'
  return `${APPROVE_KEY}; ${INSTALL}; ${resume}`
}
