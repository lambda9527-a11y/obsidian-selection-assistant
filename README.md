# Obsidian Selection Assistant

A macOS & Windows global floating selection toolbar plugin for [Obsidian](https://obsidian.md) — bringing Doubao-style cross-app text selection, streaming AI translation (with in-place input replacement), explanation, summary, prompt optimization, pure-CPU offline neural TTS, and smart/long-scroll screenshot capture across desktop applications.

> **平台支持**：支持 **Windows 10 / 11 (x64)**（原生 `selection-helper.exe`，依赖 `.NET Framework 4.8`）与 **macOS 13+ (universal2)**（原生 `selection-helper-darwin`，含无障碍/Vision OCR/Sherpa-ONNX 适配），并内置 Obsidian 内部划词与剪贴板图片翻译回退模式；兼容 Obsidian `>= 1.11.4`。

---

## Key Features / 核心功能

- **Global Selection & Video/Non-Text Invocation / 全系统划词与无文本唤起**
  - Works across browsers, editors, PDF readers, chat apps, terminals, and Obsidian via drag-select or double-click (triple-click friendly).
  - Non-text / video-safe invocation via customizable global hotkey (default `Ctrl+Shift+A`) or `Alt + Right-Click` without triggering native video pause/fullscreen.
- **Draggable & Collapsible Floating Toolbar / 可拖拽、可折叠、可换肤浮栏**
  - 6 customizable & reorderable actions: **Copy** (with instant toast + auto-close), **Translate**, **Read Aloud**, **Screenshot**, **Summary**, and **Prompt Optimization**.
  - Shows up to 4 buttons by default and folds extra actions behind a `»` / `«` toggle; draggable via grip (`⋮⋮`) without stealing focus (`WS_EX_NOACTIVATE`).
  - Built-in **East 24 Solar Terms (中国 24 节气)** and **West Holidays (西方主流节日)** skin galleries, independent toolbar UI scale, translation font zoom, and customizable bold/text color.
- **Streaming AI Card + In-Place Replacement + Error Recovery / 流式 AI 卡片与原位替换**
  - Supports **OpenAI-compatible** (`/chat/completions`) and **Anthropic** (`/v1/messages`) APIs with SSE streaming, automatic source language detection, smart primary/secondary target flipping, structured word dictionary cards, in-place replacement in editable inputs, stall watchdog + non-blocking O(N) RTF streaming, and contextual **Retry** / **Open Settings** error recovery buttons.
  - Supports **Custom Translation Prompts** and **Inline / Local / Vault `SKILL.md` Skills** (strictly scoped to `Translate`; never bleeds into `Summary`, `Explain`, or `Optimize Prompt`).
- **Offline Pure-CPU Neural TTS / 本地纯 CPU 离线神经语音朗读**
  - One-click downloadable **Sherpa-ONNX (`v1.13.8`)** neural models (Kokoro / Matcha / Kitten / Piper / MeloTTS) with Win32 `waveOut` streaming, 5-minute idle memory unload, custom local model directory import, and automatic Windows `System.Speech` fallback.
  - Hover popup menu (`播放原文` / `播放译文` / `播放解释`) at the bottom-right of completed cards.
- **Smart, Long-Scroll & Screenshot Translation / 智能截图、自适应长图与截图翻译**
  - Fullscreen, cursor window/sub-region auto-focus with zero-alpha pre-baked smooth dim overlay, **Content-Only (`仅正文`)** visual + UIA main-viewport extraction, and **Long-Scroll Stitching (`截取长图`)** with 2D trimmed multi-band consensus, ultrawide/sidebar masking, and calibrated sub-notch auto-scroll.
  - **Screenshot Translation & Text Extraction (`截图翻译` / `提取全文`)**: Defaults to local **Windows WinRT OCR** (with 2× small-font upscaling & 2D visual-row layout reconstruction; pixels stay on-device) or **macOS Vision OCR**, or optional **Multimodal Vision LLM** (main or independent Vision Profile) with one-click engine switch on failure. On Windows, hovering over **`仅正文`** exposes the **`提取全文`** sub-action to OCR the locked region straight into a copyable plain-text card without modifying the clipboard until you click Copy.
  - Copies to clipboard and saves timestamped `.png` files to the OS-native Pictures folder (or custom directory).
- **Organized 7-Tab Settings UI / 7 标签分类设置页**
  - `常规` / `外观与布局` / `翻译服务` / `提示词与 Skill` / `离线朗读` / `截图与唤起` / `安全与诊断` — accessible WAI-ARIA tabs with live status indicators and overview cards.

---

## Privacy & Security Design / 隐私与安全边界

- **Zero network before explicit click**: Selecting text only probes local metadata; no text ever leaves the machine until you explicitly click an AI action.
- **Volatile memory cleanup**: Selected text and results live only in volatile RAM and are cleared on dismiss, replace, or card close.
- **Metadata-only diagnostics**: Built-in diagnostics log events, timings, and process categories only — never selected text or API keys.
- **Safe target guards**: Password fields and blacklisted security apps (e.g., 1Password, KeePass, Bitwarden, UAC/LockApp) are ignored; terminal apps (`wt`, `cmd`, `powershell`, `wsl`, etc.) are strictly read-only (`canReplace: false`, never injected with `Ctrl+C`/`Ctrl+V`).
- **Download integrity**: Offline TTS runtime archives enforce SHA-256 verification, Tar Slip / symlink / hardlink rejection, HTTPS-only downgrade protection, and strict loopback allowlisting (`127.0.0.1` / `localhost` / `::1`) that bypasses external proxies.

---

## Architecture / 架构概览

| Layer | Location | Stack | Role |
| --- | --- | --- | --- |
| Obsidian Plugin Host | `src/*.ts`, `styles.css` | TypeScript (zero runtime npm deps), `esbuild` | Settings UI, LLM SSE client, custom prompt/skill loader, Sherpa model downloader, NDJSON IPC bridge |
| Native Windows Helper | `helper/*.cs` | C# 5.0 (`.NET Framework 4.8` `csc.exe`, zero external SDK) | Global low-level mouse/keyboard hooks, UI Automation, WinForms non-activating overlays, GDI+ screenshot/stitching, Sherpa-ONNX P/Invoke + WaveOut + `System.Speech` |
| Native macOS Helper | `helper-macos/*.swift`, `helper-macos/SherpaCAPI.h` | Swift 5 (`swiftc`, AppKit/AX/Carbon/Vision/AVFoundation) | Global event monitors & Option+Right-Click tap, Accessibility selection/replace, non-activating panels, interactive `screencapture` + Vision OCR, Sherpa-ONNX `dlopen` + `AVAudioEngine` / `AVSpeechSynthesizer` |
| Automated Tests | `test/*.test.ts` | Node built-in `node:test` (`210` tests / `59` suites) | Policy, language detection, connection security, streaming watchdog, prompt anti-injection, skills, skins, capture paths, offline TTS & downloader, macOS staging, in-app overlay, settings navigation |

---

## Installation / 安装方式

### Option 1: From GitHub Releases (Recommended)
1. Download `main.js`, `manifest.json`, `styles.css`, `floating-preload.cjs`, and `selection-helper.exe` (or `selection-helper-darwin` on macOS) from the latest Release.
2. Place all downloaded files into `<YourVault>/.obsidian/plugins/selection-assistant/`.
3. Restart or reload Obsidian and enable **Selection Assistant** in **Settings → Community Plugins**.

### Option 2: Build From Source (Windows or WSL)
Prerequisites:
- Node.js `>= 22.6` (for `--experimental-strip-types` test runner)
- Windows 10/11 with built-in `.NET Framework 4.8` (`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`)

```bash
npm install
npm run typecheck
npm test

# Build all release artifacts (main.js, manifest.json, styles.css, floating-preload.cjs, and platform helper binary) into ./dist
npm run build

# Or build directly into your local Obsidian vault plugin directory:
# Linux / WSL:
OUT_DIR="/mnt/c/path/to/vault/.obsidian/plugins/selection-assistant" npm run build
# PowerShell:
$env:OUT_DIR="C:\path\to\vault\.obsidian\plugins\selection-assistant"; npm run build
```

> **Note when rebuilding while Obsidian is running**: Disable **Selection Assistant** in Obsidian first so Windows releases the file lock on `selection-helper.exe`, run `npm run build`, then re-enable the plugin.

---

## Configuration Quickstart / 快速配置

1. Open **Settings → Selection Assistant → 翻译服务**:
   - Choose **OpenAI-compatible** or **Anthropic** format.
   - Set your API endpoint (works with official APIs, Ollama, LiteLLM, or local proxies), API key (stored in Obsidian Secret Storage), and model ID.
2. *(Optional)* Open **离线朗读** to download a pure-CPU Sherpa-ONNX model (stored outside your vault in your OS local cache directory so it never bloats vault sync).
3. *(Optional)* Open **外观与布局** to customize skins (24 Solar Terms / West Holidays), toolbar button order, UI scale, font zoom, and text color.

---

## Development Scripts

```bash
npm run typecheck     # Strict TypeScript check (--noUnusedLocals --noUnusedParameters)
npm test              # Run all 132 unit tests across 40 suites
npm run build:helper  # Compile helper/*.cs -> dist/selection-helper.exe
npm run build:plugin  # Bundle src/main.ts + copy manifest.json, styles.css & floating-preload.cjs -> dist/
npm run build         # Full build (helper + plugin)
```

---

## Third-Party Components

- Offline neural TTS runtime & models are downloaded on demand at user request from [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0) and ONNX Runtime (MIT). None of those binaries are bundled in this repository.

## License

[MIT](./LICENSE)
