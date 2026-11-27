# Commit Pilot (`agy-commit-pilot`)

**简体中文** | [English](README.en.md)

Antigravity 2.0 官方 **MCP App** 插件：提供可视化 Git 暂存（`git add`）、Unified Diff 预览、可配置 Prompt 的 AI Commit Message 生成（预览编辑、一键复制与确认提交），以及 **Antigravity App LS / `agy CLI ACP` 双引擎自动调度与透明原理标注**。

![Commit Pilot 主界面](docs/screenshots/workspace-dark.png)

## 主要功能

- **官方全局侧栏与右侧栏入口**：通过 MCP App 原生 `global` 与 `aux_pane` 入口挂载，无需修改客户端或开启调试端口。
- **一键选择当前项目 & 唤醒系统文件选择器**：
  - 自动发现 **Antigravity 当前项目列表**（读取 `~/.gemini/config/projects/*.json` 并结合近期对话活跃度排序）、工作区根目录与历史仓库。
  - 支持直接点击按钮**唤醒操作系统原生文件夹选择器**（macOS `osascript`、Windows `FolderBrowserDialog`、Linux `zenity`/`kdialog`），也支持手动输入仓库路径切换。
- **可折叠快捷分区 & 可拖动分隔面板**：
  - 左侧采用「**暂存的更改**」「**更改**」可折叠快捷区域，标题栏集成全部暂存/取消暂存图标与计数徽标，文件行支持单文件暂存、取消暂存、丢弃改动与增删行数统计。
  - 左右文件栏与右侧上下 Diff / Commit 编辑区均支持平滑拖动调整尺寸。
- **可配置 Prompt 与双模式编辑器**：
  - 内置「标准中文详尽版（默认）」「English Conventional」「极简单行版」，支持自定义模板变量（`{{diff}}`、`{{stat}}`、`{{branch}}`、`{{recent_commits}}`、`{{files}}`）。
  - 支持纯文本预览直编与结构化字段编辑（`type`、`scope`、`subject`、`body`），附带生成历史回溯（按项目隔离）与一键复制。
- **双引擎调用与原理标注**：
  1. **首选 Antigravity App**：复用运行中 Antigravity Language Server 的 `ConversationService` 创建临时会话生成结果，并在读取后立即调用 `DeleteConversation` 自动清理，不污染历史会话列表。
  2. **自动降级 `agy CLI ACP`**：当 App LS 凭证不可用或调用失败时，自动拉起 `agy acp --disable-telemetry` stdio JSON-RPC 会话流式生成，并在界面明确标注实际使用的引擎与降级原因。
- **安全提交、预加载加速与 GitHub 在线更新**：
  - 生成阶段绝不自动执行 `git commit`，仅在手动暂存并二次确认后提交。
  - MCP 服务启动后自动在后台预热前端资源 `dist/app.html` 与默认仓库状态，面板首屏秒出骨架并静默同步最新变更。
  - 支持通过公开 **GitHub Releases API** 在线检查并一键下载更新（自动校验 SHA-256 哈希，无需本地 Git 或任何 GitHub 账号权限）。

## 界面截图

### 当前项目切换与系统目录选择
![当前项目切换与系统目录选择](docs/screenshots/project-picker.png)

### Prompt 模板与双引擎配置弹窗
![Prompt 模板与双引擎配置弹窗](docs/screenshots/settings-modal.png)

## 安装、更新与卸载

### 方式一：让 AI 帮你一键安装（点击代码块右上角复制发给 AI，推荐）

```text
请帮我安装 Antigravity 插件 Commit Pilot（https://github.com/wuqi-y/agy-commit-pilot）：
1. 请求公开接口 https://api.github.com/repos/wuqi-y/agy-commit-pilot/releases/latest，获取最新的 agy-commit-pilot-v*.tar.gz 与对应的 .sha256 下载地址（无需 Git 权限或登录）。
2. 下载压缩包并校验 SHA-256 哈希一致后，将其解压覆盖到插件目录：
   - macOS / Linux：~/.gemini/config/plugins/agy-commit-pilot
   - Windows：%USERPROFILE%\.gemini\config\plugins\agy-commit-pilot
   （确保解压后 plugin.json 位于该目录根目录，且不要删除 ~/.gemini/antigravity/plugin_data/agy-commit-pilot 中的个人配置）
3. 如果当前处于 Antigravity 运行环境（存在 ANTIGRAVITY_LS_ADDRESS 与 ANTIGRAVITY_CSRF_TOKEN），调用 LanguageServerService/RefreshMcpServers 刷新 agy-commit-pilot_commit-pilot 服务；如果下载 Release 失败，可改为 git clone https://github.com/wuqi-y/agy-commit-pilot.git 后执行 npm install && npm run build && sh ./install.sh。
4. 安装完成后告诉我结果，并提示我可以重新打开 Commit Pilot 面板。
```

### 方式二：手动下载 GitHub Release 压缩包安装（免编译）

1. 前往 [GitHub Releases](https://github.com/wuqi-y/agy-commit-pilot/releases/latest) 下载最新的 `agy-commit-pilot-v*.tar.gz` 预构建包。
2. 解压至插件目录 `~/.gemini/config/plugins/agy-commit-pilot`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\agy-commit-pilot`）。
3. 后续直接在面板「**配置 → 版本与更新**」即可在线检查 GitHub Release 并一键下载更新（自动校验 SHA-256 哈希，无需本地 Git 或任何 GitHub 权限）。

### 方式三：从源码安装

#### macOS / Linux / WSL2

```bash
git clone https://github.com/wuqi-y/agy-commit-pilot.git
cd agy-commit-pilot
npm install
npm run build

# 一键安装 / 覆盖更新（保留个人 Prompt 与配置）
sh ./install.sh

# 开发软链模式（修改源码并刷新 MCP 后立即生效）
sh ./install.sh --link
```

#### Windows PowerShell

```powershell
git clone https://github.com/wuqi-y/agy-commit-pilot.git
cd agy-commit-pilot
npm install
npm run build

powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

### 一键卸载

#### 让 AI 帮你一键卸载（点击代码块右上角复制发给 AI）

```text
请帮我卸载 Antigravity 插件 Commit Pilot（agy-commit-pilot）：
1. 如果存在插件内置卸载脚本，先优先运行 node ~/.gemini/config/plugins/agy-commit-pilot/scripts/uninstall.mjs（Windows 为 %USERPROFILE%\.gemini\config\plugins\agy-commit-pilot\scripts\uninstall.mjs）；若没有脚本，直接移除插件目录（软链用 unlink，目录用递归删除）：
   - macOS / Linux：~/.gemini/config/plugins/agy-commit-pilot
   - Windows：%USERPROFILE%\.gemini\config\plugins\agy-commit-pilot
2. 默认保留个人配置与 Prompt 历史目录（~/.gemini/antigravity/plugin_data/agy-commit-pilot）；除非我明确要求彻底清除数据，否则不要删除该目录。
3. 卸载完成后，如果当前处于 Antigravity 运行环境（存在 ANTIGRAVITY_LS_ADDRESS 与 ANTIGRAVITY_CSRF_TOKEN），调用 LanguageServerService/RefreshMcpServers 刷新 MCP 插件状态，并向我汇报卸载结果。
```

#### 命令行卸载

```bash
# 默认保留个人配置（~/.gemini/antigravity/plugin_data/agy-commit-pilot）
sh ./uninstall.sh

# 彻底清理插件与全部配置数据
sh ./uninstall.sh --purge
```

## 本地开发与测试

```bash
# 运行单元测试
npm test

# TypeScript 类型检查与构建单文件 UI (dist/app.html)
npx tsc --noEmit -p ui/tsconfig.json
npm run build

# 打包 GitHub Release 归档（输出到 release/）
npm run package:release
```

## 目录结构

- `server/index.mjs`：MCP Server 主入口（`open_commit_pilot` 及 `app_*` 内部工具、预加载缓存与 UI 资源注册）。
- `server/project-discovery.mjs`：Antigravity 项目发现、活跃度排序与 Git 仓库识别。
- `server/dir-picker.mjs`：跨平台原生文件系统目录选择器。
- `server/git-service.mjs`：Git 状态、Diff 预览、暂存/取消暂存/丢弃与提交封装。
- `server/ai-engine.mjs`：`app-ls` 与 `cli-acp` 双引擎调度实现。
- `server/prompt-store.mjs`：配置、自定义 Prompt 与按项目隔离的历史记录原子持久化。
- `server/updater.mjs`：GitHub Release 在线检查、SHA-256 校验与原子更新。
- `sidecars/bridge/main.mjs`：轻量后台桥接进程，同步运行中的 Antigravity LS 运行时信息。
- `ui/`：基于 React + TypeScript + Vite (`vite-plugin-singlefile`) 构建的 MCP App 前端界面。
