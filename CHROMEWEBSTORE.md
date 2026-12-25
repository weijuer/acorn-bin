# Chrome Web Store Listing & Compliance Guide

> **Last Updated**: 2026-12-25
> **Extension Name**: AcornBin / 松果仓 (`__MSG_extName__`)
> **Version**: 5.0.2
> **Manifest Version**: 3 (`minimum_chrome_version: 114`)

---

## 1. Store Listing Copy

### English
- **Summary (≤132 chars)**: Side-panel audio/video sniffer with active page scanning, HLS/M3U8 parsing, MP4 muxing, and one-click local downloads.
- **Description**:
  AcornBin helps you detect, preview, and save audio, video, streaming playlists, and subtitles from webpages right in Chrome's side panel.

  Key Features:
  - Automatic media detection as you browse, grouped cleanly by video and resolution
  - One-click active page scan and right-click context menu detection for embedded players
  - Built-in HLS/M3U8 playlist parser with size estimation, time-range trimming, and audio-track merging
  - Local audio + video MP4 muxing and subtitle VTT-to-SRT conversion
  - Preview player with playback speed control and frame screenshot
  - Light/Dark frosted glass themes (auto-follows system) and English / Simplified Chinese UI

### 简体中文
- **简短描述（≤132 字符）**：Chrome 侧边栏音视频嗅探工具，支持自动网络嗅探、页面主动识别、M3U8 解析与音视频合成下载。
- **详细描述**：
  Media Sniffer 媒体嗅探侧边栏帮你在浏览网页时快速发现、预览并保存网页中的音视频、流媒体播放列表与字幕资源。

  核心功能：
  - 边浏览边自动捕获当前标签页音视频，并按清晰度智能分组
  - 支持主动识别正在播放的媒体与右键菜单精准添加
  - 内置 M3U8 解析器，支持预估大小、区间截取、自动关联音轨合并下载
  - 支持分离视频流与音频流本地合成为完整 MP4，以及 VTT 字幕转 SRT
  - 支持侧边栏内嵌预览、倍速播放与视频帧截图
  - 支持浅色/深色磨砂玻璃主题（默认跟随系统）及中英文切换

---

## 2. Permissions Justification (For Chrome Web Store Review)

| Permission | Justification |
|---|---|
| `sidePanel` | Displays the Media Sniffer workspace inside Chrome's native side panel alongside the active webpage. |
| `webRequest` | Observes media resource requests (video, audio, M3U8/MPD playlists, subtitles) so users can see and save media playing in their active tab. |
| `declarativeNetRequest` | Temporarily attaches the originating `Referer` and `Origin` headers when downloading or previewing media from hosts that require hotlink protection headers. |
| `tabs` | Identifies the active tab, clears tab-scoped media lists on navigation/refresh, and opens/updates tab-specific results. |
| `scripting` | Runs user-triggered active media scanning, Picture-in-Picture toggle, and MediaSource buffer export on the current tab when the user clicks Scan, PiP, or Export. |
| `downloads` | Saves user-selected media files, merged MP4s, subtitles, and screenshots to the user's local Downloads folder. |
| `contextMenus` | Provides right-click menu actions ("Sniff actively playing media", "Add this media", "Sniff as media link"). |
| `storage` | Persists user preferences (language, theme, filters, naming template) and local capture history in `chrome.storage.local`. |
| `host_permissions: <all_urls>` | Media can be hosted on any domain or third-party CDN; required to detect media requests and fetch/merge playlist segments initiated by the user on any site they visit. |

---

## 3. Privacy & Data Use Disclosure

- **Data Collection**: **None**. This extension does not collect, transmit, sell, or share any personal data, browsing history, or media URLs to any external server.
- **Local Processing Only**: All network sniffing metadata, M3U8 parsing, AES-128 decryption, MP4 muxing, and user settings remain strictly on the user's device inside `chrome.storage.local` and browser memory.
- **No Remote Code**: All scripts and assets are bundled locally inside the extension package (`wxt build`). No `eval()`, remote scripts, or third-party analytics SDKs are used.

---

## 4. Pre-Publish Verification Checklist

- [x] `manifest_version: 3` with `minimum_chrome_version: "114"`
- [x] Localized `_locales/zh_CN/messages.json` and `_locales/en/messages.json` with `default_locale: "zh_CN"`
- [x] Exact PNG icons at `16x16`, `48x48`, `128x128` in `public/icon/`
- [x] `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` configured
- [x] No inline scripts, no `eval()`, no `.then()` chains without error handling
- [x] Production ZIP built via `npm run zip` (excludes `node_modules/`, `.git/`, `CHROMEWEBSTORE.md`)
- [ ] Prepare at least 1 store screenshot (`1280x800` or `640x400`) in Developer Dashboard
