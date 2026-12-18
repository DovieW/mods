
## Compare coding agents

Open the Compare agents tab and choose Preview differences, or run
`mods ai-custom` in a terminal with fzf. Use `mods ai-custom status --json`
for scripts, `preview` to inspect a proposed change, `apply --check` for
a read-only drift check (exit 2 on differences) and `apply --reviewed` for
a local change. Rollback checks for later edits before restoring a revision.
Keep reports private. Native settings may contain paths and custom values.

Set MODS_AI_HOST to the local profile ID and MODS_AI_PROFILES to a local
manifest path. The default is ~/.config/mods/agents.json. Example:

```json
{"base":["common"], "profiles":{
  "common":{"settings":{"reasoning":"medium"},"instructions":{"style":"Explain test failures."}},
  "host/laptop":{"codex":{"tui/status_line":["model-name"]}},
  "tool/copilot":{"copilot":{"theme":"auto"}},
  "review":{"extends":["common"],"settings":{"reasoning":"high"}}
}}
```

Profiles resolve in base order, then --profile selections, host/ID,
tool/NAME, ID/NAME, project/ABSOLUTE_PATH (preview only), then session.
Each ancestor is applied once. Objects merge, arrays replace, null removes a
native key. Use {"$list":"append","items":["example"]} or remove to edit
inherited arrays. Native settings override portable mappings. Use slash paths
for nested keys, cli. for OpenCode CLI preferences, mcp. for Copilot MCP.
Use a provider-qualified OpenCode model. Avoid managing any keys already
owned by another preference publisher. Sync applies an already delivered
local manifest. Transport and provider credentials remain external.

The comparison lists user files and proposed differences, not live session
overrides. Skill hashes include supporting files. Preserve built-in plugins.
The original Codex-only UI, marketplace and personal publication flow remain
available through mods ai open. Revisit native adapters when clients expose
complete effective settings via a stable CLI.

### Personal Linux profiles

The opt-in scripts/personal.json profile grants all three agents unattended
access. Review the unattended layer before use. Remove it from personal.extends
to leave existing permissions alone. Set MODS_AI_HOST to kubuntu-desktop,
kubuntu-laptop or wsl-personal. Preview with
`mods ai-custom preview --file scripts/personal.json` from this directory.
To follow the bundled defaults, put this in ~/.config/mods/agents.json and
review differences before applying.

```json
{"inherits":"personal","base":["local"],"profiles":{"local":{}}}
```

The bundled base runs first. Use distinct names for local overrides.
The editor and --adopt write only the local manifest. An absent manifest
keeps the original empty defaults. Package personal.json next to
agent_profiles.py and review both together before upgrading. Existing provider selections stay local.
Keep personal skills in the private configuration repository and publish
reviewed skill directories under ~/.agents/skills.

### Shortcuts and context

Use `mods ai-custom keys` to read the active manifest's shortcut guide and
`mods ai-custom status` to check for drift. The guide describes the supplied
profile. Update shortcutGuide when changing bindings. Copilot's built-in keys
are fixed. The example retains OpenCode's Ctrl+Enter newline, moves its first
message action to Home or Alt+Home and gives Ctrl+G to the prompt editor.
In Codex, clear an idle draft once with Ctrl+C and recover it with Up in the
same composer. In Copilot use Ctrl+S for one plain draft. Ctrl+C during a
Copilot turn can interrupt it and discard the queue. In OpenCode use Ctrl+S
to stash, Alt+S to recover and Alt+L to choose from the stash.

Use `mods ai-custom limits` for OpenCode's current GitHub Copilot model
catalog. Each row shows advertised context, input and output token limits.
Session instructions, tool descriptions and conversation history consume
space. Other clients can select different windows. Both commands support
`--json`. The limits command contacts the local OpenCode server and may
start it on demand.

### Codex baseline

The example profile leaves model selection to each client. Changing the model,
Fast mode or context tier locally survives reconciliation. The medium reasoning
preference maps to Codex and Copilot CLI. OpenCode attaches variants to a
model, so choose one with Shift+Down or cycle with Shift+Up where supported.

Ctrl+T opens the Codex transcript or OpenCode timeline. In OpenCode, Ctrl+X O
opens recent sessions, Ctrl+O copies a message, Alt+Up opens the queue and
Ctrl+Shift+Tab selects the preceding tab. F3 searches the transcript where
the desktop passes the key through. The Codex Fast toggle remains Alt+Shift+F.
Keep desktop dictation bindings separate from terminal shortcuts.

The text view of `mods ai-custom limits` also reports Codex's model catalog.
Use `limits --codex --json` for Codex alone. The original `limits --json`
returns OpenCode's Copilot catalog. Codex's default, usable budget, automatic
compaction threshold and configuration ceiling have different meanings.
The calculations follow [Codex ModelInfo](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/protocol/src/openai_models.rs#L594-L621).
These are catalog values. Use /context in Copilot CLI for the active session.


### Composer controls

Use Shift+Up and Shift+Down to raise and lower reasoning effort in Codex.
OpenCode exposes a forward cycle and a picker. Shift+Up cycles through variants
and can wrap. Shift+Down opens the picker. Its vertical text selection moves
to Ctrl+Shift+Up/Down. Tab queues a follow-up while the agent is working.
Shift+Left edits queued text in Codex. In OpenCode it opens the queue, where
Ctrl+U takes the selected prompt back for editing and Enter steers immediately.
Copilot CLI keeps its built-in bindings.

In OpenCode use Ctrl+A/E for line boundaries, Ctrl+B/F for characters,
Alt+B/F for words and Ctrl+P/N to move between lines. Ctrl+H/D delete
characters, Ctrl+W or Alt+Backspace deletes a preceding word, Alt+D deletes
forward, and Ctrl+U/K delete toward the start or end of the line. OpenCode
has no configurable Emacs yank action. Ctrl+X P opens the command palette
and Ctrl+X J backgrounds a blocking tool. A terminal or workspace manager
can intercept these keys before the application receives them.

### Keeping requests in the shorter context tier

The example includes a short-context layer. It leaves model choice local,
sets Codex's context window to 240,000 and selects the default Copilot CLI
tier for normal and plan sessions. OpenCode uses per-model input limits
for tiered GitHub Copilot models and a 15% compaction buffer. An advertised
context column can remain larger than the input budget used for compaction.
Review [Copilot pricing](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing)
when the catalog changes. New model names require an explicit review.

These settings reduce exposure to long-context rates. Compaction cannot
guarantee a spending ceiling. Large prompts, tool responses, restored sessions
and configuration overrides can cross a threshold before compaction happens.
OpenCode's summary request can itself include the full history. See its
[compaction rules](https://opencode.ai/docs/compaction/). The Codex limits view
shows the user file alongside catalog values. Actual sessions may override it.
