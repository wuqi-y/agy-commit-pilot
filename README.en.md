# Commit Pilot (`agy-commit-pilot`)

[简体中文](README.md) | **English**

An **Antigravity 2.0 MCP App** plugin for visual Git staging (`git add`), side-by-side Diff preview, customizable AI Commit Message generation, and safe user-confirmed `git commit` — powered by **Antigravity App LS** with automatic fallback to **`agy CLI ACP`**.

![Commit Pilot Workspace](docs/screenshots/workspace-dark.png)

## Features

- **Native Antigravity Integration**: Mounts directly via official MCP App `global` (left sidebar) and `aux_pane` (side pane `+` menu) entrypoints — no client patches or debug ports required.
- **Instant Project Switching & Native OS Folder Picker**:
  - Automatically discovers active **Antigravity projects** (`~/.gemini/config/projects/*.json`), MCP workspace roots, and recent Git repositories, sorted by recent conversation activity.
  - One-click **OS native directory picker** (`osascript` on macOS, PowerShell `FolderBrowserDialog` on Windows, `zenity`/`kdialog` on Linux) or manual path input.
- **Collapsible Source Control Sidebar & Resizable Split Panes**:
  - Collapsible **Staged Changes** and **Changes** sections with quick-action icons (`+` stage all, `-` unstage all, per-file stage/unstage/discard) and line diff stats.
  - Draggable vertical and horizontal splitters to freely resize the file tree, Unified Diff viewer, and commit editor.
- **Customizable Prompts & Dual-Mode Editor**:
  - Built-in templates (*Detailed Chinese Conventional*, *English Conventional*, *One-Liner*) plus custom prompts supporting `{{diff}}`, `{{stat}}`, `{{branch}}`, `{{recent_commits}}`, and `{{files}}`.
  - Switch between raw text editing and structured Conventional Commit fields (`type`, `scope`, `subject`, `body`), with clipboard copy and per-project generation history.
- **Dual-Engine AI Scheduling & Transparency**:
  1. **Primary — Antigravity App (LS `ConversationService`)**: Reuses your running Antigravity session via `CreateConversation` and cleans up the ephemeral conversation via `DeleteConversation` right after reading the result.
  2. **Fallback — `agy CLI ACP`**: Spawns `agy acp --disable-telemetry` over stdio JSON-RPC 2.0 when LS credentials are unavailable or fail, transparently displaying the active engine and fallback reason.
- **Zero-Auto-Commit Safety, Fast Preload & Online Updates**:
  - Never executes `git commit` automatically during generation; requires explicit user confirmation.
  - Preloads `dist/app.html` and workspace/Git state in memory on server startup so opening the panel feels instantaneous.
  - Built-in **GitHub Release** checker and one-click atomic updater with SHA-256 verification (no `git` or GitHub credentials required).

## Screenshots

### Project Switcher & Native Folder Picker
![Project Switcher and OS Folder Picker](docs/screenshots/project-picker.png)

### Prompt Templates & Engine Configuration
![Prompt Templates and Engine Settings](docs/screenshots/settings-modal.png)

## Installation & Updates

### Option 1: Let AI Install It for You (Click Copy & Paste to Your AI Assistant, Recommended)

```text
Please install the Antigravity plugin Commit Pilot (https://github.com/wuqi-y/agy-commit-pilot) for me:
1. Query https://api.github.com/repos/wuqi-y/agy-commit-pilot/releases/latest and find the latest agy-commit-pilot-v*.tar.gz asset and its .sha256 checksum file (no Git credentials required).
2. Download the archive, verify its SHA-256 checksum, and extract it so plugin.json sits directly under:
   - macOS / Linux: ~/.gemini/config/plugins/agy-commit-pilot
   - Windows: %USERPROFILE%\.gemini\config\plugins\agy-commit-pilot
   (Preserve any existing user data under ~/.gemini/antigravity/plugin_data/agy-commit-pilot.)
3. If running inside Antigravity (ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN are set), call LanguageServerService/RefreshMcpServers for agy-commit-pilot_commit-pilot. If Release download fails, fall back to cloning the repo and running npm install && npm run build && sh ./install.sh (or install.ps1 on Windows).
4. Confirm once installed and let me know I can reopen Commit Pilot.
```

### Option 2: Install Manually from GitHub Releases (No build tools required)

1. Download `agy-commit-pilot-v*.tar.gz` from [GitHub Releases](https://github.com/wuqi-y/agy-commit-pilot/releases/latest).
2. Extract it into `~/.gemini/config/plugins/agy-commit-pilot` (macOS/Linux) or `%USERPROFILE%\.gemini\config\plugins\agy-commit-pilot` (Windows).
3. Future updates can be checked and applied in one click inside **Settings → Version & Updates** (verified via SHA-256 checksums, no `git` required).

### Option 3: Install from Source

#### macOS / Linux / WSL2

```bash
git clone https://github.com/wuqi-y/agy-commit-pilot.git
cd agy-commit-pilot
npm install
npm run build

# Standard copy install (preserves user config & prompts across updates)
sh ./install.sh

# Or symlink mode for development (source changes take effect on MCP refresh)
sh ./install.sh --link
```

#### Windows (PowerShell)

```powershell
git clone https://github.com/wuqi-y/agy-commit-pilot.git
cd agy-commit-pilot
npm install
npm run build

powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

### Uninstall

#### Let AI Uninstall It for You (Click Copy & Paste to Your AI Assistant)

```text
Please uninstall the Antigravity plugin Commit Pilot (agy-commit-pilot) for me:
1. If present, run node ~/.gemini/config/plugins/agy-commit-pilot/scripts/uninstall.mjs (or %USERPROFILE%\.gemini\config\plugins\agy-commit-pilot\scripts\uninstall.mjs on Windows); otherwise remove the plugin directory or symlink directly:
   - macOS / Linux: ~/.gemini/config/plugins/agy-commit-pilot
   - Windows: %USERPROFILE%\.gemini\config\plugins\agy-commit-pilot
2. By default, preserve my personal settings and prompt history under ~/.gemini/antigravity/plugin_data/agy-commit-pilot unless I explicitly ask to purge all data.
3. If running inside Antigravity (ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN are set), refresh MCP plugins via LanguageServerService/RefreshMcpServers and confirm the result.
```

#### Uninstall via CLI

```bash
# Keep personal config & prompt history (~/.gemini/antigravity/plugin_data/agy-commit-pilot)
sh ./uninstall.sh

# Purge all plugin files and saved data
sh ./uninstall.sh --purge
```

## Development

```bash
# Run unit tests
npm test

# Type-check UI and build single-file MCP App bundle (dist/app.html)
npx tsc --noEmit -p ui/tsconfig.json
npm run build

# Package GitHub Release archive (outputs to release/)
npm run package:release
```

## Architecture Overview

- `server/index.mjs` — MCP server (`open_commit_pilot` + `app_*` app-only tools), warm preload cache, and `ui://commit-pilot/app.html` resource.
- `server/project-discovery.mjs` — Discovers Antigravity projects, recent conversation activity, workspace roots, and Git repo roots.
- `server/dir-picker.mjs` — Cross-platform native OS folder picker (`darwin` / `win32` / `linux`).
- `server/git-service.mjs` — Safe Git status, diff, stage, unstage, discard, diff collection, and commit execution.
- `server/ai-engine.mjs` — Dual-engine commit message generation (`app-ls` + `cli-acp` fallback).
- `server/prompt-store.mjs` — Atomic config, custom prompt, recent repos, and per-project history persistence.
- `server/updater.mjs` — GitHub Release checker, SHA-256 verification, and atomic self-updater.
- `sidecars/bridge/main.mjs` — Lightweight background bridge exposing active Antigravity LS runtime metadata.
- `ui/` — React + TypeScript + Vite single-file MCP App UI (`vite-plugin-singlefile`).
