<p align="center">
  <img src="./public/icon/128.png" width="112" height="112" alt="松果仓 AcornBin Logo" />
</p>

<h1 align="center">松果仓（AcornBin）</h1>

<p align="center">
  把网页里闪过的光影与声音，一颗颗收进侧边栏的磨砂玻璃小仓。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-v5.0.0-0a84ff?style=flat-square" alt="Version" />
  <img src="https://img.shields.io/badge/license-MIT-22c55e?style=flat-square" alt="License" />
  <img src="https://img.shields.io/badge/Chrome-MV3%20SidePanel-f59e0b?style=flat-square" alt="Chrome MV3" />
  <img src="https://img.shields.io/badge/stack-WXT%20%2B%20Vue%203%20%2B%20TS-38bdf8?style=flat-square" alt="Tech Stack" />
</p>

基于 **WXT + Vue 3 + TypeScript** 与 **Chrome Manifest V3 `sidePanel` API** 构建的本地化音视频捕获、预览与整理侧边栏扩展。采用 **浅色 / 深色透明黑磨砂液态玻璃** 视觉风格（默认跟随系统），零广告、零远程代码、零数据上报。

---

## 界面预览

<table>
  <tr>
    <td align="center" width="33%">
      <img src="./docs/images/sidepanel-light.png" alt="浅色磨砂玻璃主界面" /><br />
      <sub><b>浅色磨砂玻璃</b> · 列表与 1:1 缩略图预览</sub>
    </td>
    <td align="center" width="33%">
      <img src="./docs/images/sidepanel-dark.png" alt="深色磨砂玻璃主界面" /><br />
      <sub><b>深色透明黑磨砂</b> · 自动跟随系统主题</sub>
    </td>
    <td align="center" width="33%">
      <img src="./docs/images/settings-dark.png" alt="设置弹窗" /><br />
      <sub><b>设置面板</b> · 基础 / 高级分层开关</sub>
    </td>
  </tr>
</table>

---

## 核心特性

### 1. 智能捕获与精准识别
- **活跃标签页自动捕获**：后台持续监听当前标签页网络请求，自动剥离分段参数（YouTube `range`/`rn`/`rbuf`、Instagram/Facebook `bytestart`/`byteend`），兼容 TikTok `mime_type=video_mp4`、B 站 DASH `.m4s` 主轨识别。
- **伪装流与跨域拦截**：`MAIN` world `fetch` / `XHR` 响应体拦截，自动发现伪装为 `.txt` / `.png` / `text/plain` 的 `#EXTM3U` 播放列表。
- **TypeScript 源码防误抓**：自动过滤 `text/javascript`、`text/typescript`、`text/plain` 等非视频 MIME 的 `.ts` 文件，只保留真正的 MPEG-TS 视频分片。
- **手动补扫与悬停工具条**：
  - 顶部 **「识别」** 按钮跨 `allFrames` 扫描页面 `<video>` / `<audio>` / `<track>` 与资源列表。
  - 鼠标悬停页面任意 `<video>`（≥ 120×80）右上角浮现毛玻璃快捷条：**`↗ 定位`**（反向高亮侧边栏卡片）、**`◎ 识别`**（单独抓取当前视频）、**`画中画`**（一键切换 PiP）。
- **防盗链自动适配**：预览、解析与下载前自动通过 `declarativeNetRequest` 会话规则注入原页面 `Referer` / `Origin`。

### 2. 卡片体验与去重排序
- **1:1 首帧缩略图统一预览**：自动读取 `poster` 或通过 Canvas 截取首帧（支持 `loadedmetadata` / `canplay` / `loadeddata` / `playing` / `seeked` 快速回填与重试）；缩略图自带 `▶` / `⏸` 徽标，点击直接展开/收起内嵌预览（`缓存流` 点击放大查看高清封面，支持 `Esc` 关闭）。
- **双向定位**：列表卡片点击 **「定位」** 可在网页中平滑滚动至对应视频并弹出 3 秒蓝色发光标注框；网页端悬停点 **`↗ 定位`** 则自动滚动并高亮侧边栏对应卡片。
- **按页面先后顺序排列**：记录 `domOrder`，在「按出现顺序」模式下严格与页面自上而下位置一致。
- **主体级去重与 1:1 统计**：
  - 同一视频的多分辨率、多边缘节点（YouTube）、`xpv_asset_id`（Instagram）自动归为 1 张卡片。
  - 自动合并重复 `blob:` UUID，并在存在相同封面的真实 `http(s)` 流时自动隐藏重复的 `缓存流` 卡片。
  - Tab 分类数字与扩展图标角标严格按**媒体主体卡片数**统计，与实际显示完全一致。
- **唯一「正在播放」状态**：实时监听页面 `play` / `playing` / `pause` / `ended`，确保任意时刻最多只有 1 张卡片显示 `正在播放`。
- **直观命名与大小提示**：优先提取视频 `aria-label`、推文正文或页面标题；直连资源自动发起轻量 `HEAD` 请求补全真实大小；M3U8 及多版本 `m4s` 统一标记 `解析预估` 口径。

### 3. 并行下载、合流与实用工具
- **M3U8 并行下载与自动重试**：
  - 音视频轨道通过 `Promise.all` **并行拉取**，实时汇总双轨进度，并附带显性 **`取消`** 按钮。
  - 内置 `fetchWithRetry`（最多 3 次指数退避重试：`500ms → 1s → 2s`），自动应对偶发超时、`408 / 429 / 5xx`。
  - 支持 Master Playlist 多清晰度选择、体积预估、`#EXT-X-MEDIA:TYPE=AUDIO` 独立音轨关联、AES-128 自动解密、区间截取与纯音频提取。
- **多清晰度统一弹窗**：列表页不铺设冗余下拉框，统一在 **「解析 / 下载」** 弹窗中展示所有分辨率、编码角标（`H264` / `HEVC` / `VP9` / `AV1`）与文件大小，同清晰度下自动优先 `H264` 以提升系统播放器兼容性。
- **纯前端 MP4 解复用与合流**：内置 ISO-BMFF 解析/封装器（兼容渐进式与 fMP4），分离轨可一键无损合成为标准 `moov + mdat` MP4；严格按同资产 ID 配对，绝不为无声视频错配其他视频的音轨。
- **MSE 缓存流导出**：`document_start` 实时记录 `MediaSource` / `SourceBuffer` 缓冲，精确映射 `blobUrl -> MediaSource`，绝不跨实例借用音轨。
- **直连流式进度**：扩展内拉取大文件时通过 `ReadableStream` 实时显示百分比与已拉取大小。
- **实用附加功能**：
  - **站点一键忽略**：`⋮` 更多菜单支持 **「忽略当前站点」**，设置页可集中管理黑名单域名。
  - **一键复制 `curl`**：M3U8 与多清晰度弹窗内置安全转义、自带 `Referer` / `Origin` 的 `curl` 命令。
  - **导出链接列表 (TXT)**、**VTT → SRT 字幕转换**、**视频帧 PNG 截图**、**本地二维码分享**、**历史捕获记录**、**自定义命名模板** 与 **中英文切换**。

---

## 平台兼容概览

| 平台类型 | 支持情况 | 说明 |
| :--- | :--- | :--- |
| **X (Twitter) / 小红书** | 支持 | 自动归并多清晰度、`poster` 首帧识别、独立音轨合流 MP4 |
| **Instagram** | 支持 | 自动剥离 `bytestart`/`byteend`、解析 `efg` 区分音视频、严格防串音 |
| **TikTok** | 支持 | 自动识别 `mime_type=video_mp4` |
| **B站 (Bilibili)** | 支持 | 自动识别 DASH `.m4s` 视频/音频主轨并支持合流 |
| **多片源影视聚合站** | 支持 | 跨域 `<iframe>` 伪装 `#EXTM3U` 拦截 + 字幕转 SRT |
| **DRM 加密平台（如 Netflix / 付费课程）** | 不支持 | 受 Widevine / EME 等硬件级版权保护限制，本项目不提供任何 DRM 绕过能力 |

---

## 目录结构

```text
acornbin/
├── wxt.config.ts                     # WXT 配置与 Chrome MV3 Manifest 声明
├── tsconfig.json                     # TypeScript 严格类型配置
├── package.json                      # dev / build / zip / typecheck / test 脚本
├── LICENSE                           # MIT 开源协议
├── CHROMEWEBSTORE.md                 # Chrome Web Store 提审文案与权限说明
├── public/
│   ├── icon/                         # 扩展图标 (16.png / 48.png / 128.png)
│   └── _locales/                     # Chrome 原生多语言包 (zh_CN / en)
├── tests/
│   └── run-tests.mjs                 # 16 项单元测试与平台协议模拟测试
├── entrypoints/
│   ├── background.ts                 # Service Worker：网络监听、右键菜单、DNR防盗链、定位、历史
│   ├── mse-hook.content.ts           # MAIN world：MediaSource 缓冲捕获与 #EXTM3U 拦截
│   ├── bridge.content.ts             # Isolated world：播放态监听、首帧回填、悬停工具条与消息桥
│   ├── scanner.ts                    # Unlisted Script：主动页面 DOM / Performance 扫描器
│   ├── mse-export.ts                 # Unlisted Script：按需注入的 MSE 音视频合成导出器
│   └── sidepanel/
│       ├── index.html                # 侧边栏入口页面
│       ├── main.ts                   # Vue 3 挂载入口
│       ├── style.css                 # 浅色/深色磨砂液态玻璃样式与原生 <dialog>/<popover> 样式
│       ├── App.vue                   # 主界面与状态编排
│       ├── composables/
│       │   ├── useDialog.ts          # 原生 <dialog> showModal 与轻触关闭封装
│       │   └── useMediaGrouping.ts   # 筛选、主体归并、排序与防串音配对逻辑
│       └── components/
│           ├── MediaCard.vue         # 1:1 缩略图统一预览、行内改名、元信息与操作区
│           ├── M3u8Modal.vue         # M3U8 并行下载、重试、取消、预估大小与区间剪辑弹窗
│           ├── VariantModal.vue      # 非 M3U8 多清晰度选择、编码标签与 curl 复制弹窗
│           ├── MuxModal.vue          # 独立音视频合流 MP4 弹窗
│           ├── SettingsModal.vue     # 基础/高级分层设置（主题、语言、忽略域名、模板等）
│           ├── QrModal.vue           # 本地二维码分享弹窗
│           └── HistoryModal.vue      # 历史捕获记录弹窗
└── utils/
    ├── types.ts                      # 全项目 TypeScript 类型定义
    ├── media.ts                      # 分类、TS源码过滤、URL归一化、去重、统计、配对、curl构造
    ├── m3u8.ts                       # M3U8 解析、BYTERANGE initMap、AES-128 解密与指数退避重试
    ├── muxer.ts                      # ISO-BMFF 解复用/封装与 WebCodecs 音频转码
    ├── subtitle.ts                   # WebVTT -> SRT 转换器
    ├── qrcode.ts                     # 纯 TS QR Code 矩阵生成器
    ├── sound.ts                      # Web Audio API 轻量提示音效
    └── i18n.ts                       # 中/英双语词典
```

---

## 快速开始

### 环境要求
- Node.js `>= 20`（测试脚本使用 `--experimental-strip-types`，推荐 Node `22+`）
- Chrome / Chromium `>= 114`（支持 `sidePanel` API）

### 安装与开发
```bash
npm install
npm run dev
```

### 类型检查、构建、打包与测试
```bash
npm run typecheck   # vue-tsc --noEmit 严格类型检查
npm run build       # 构建生产扩展到 .output/chrome-mv3
npm run zip         # 打包生成 .output/acornbin-5.0.0-chrome.zip
npm test            # 运行全部单元测试 (16/16)
```

### 加载到 Chrome
1. 打开 Chrome 地址栏，访问 `chrome://extensions/`。
2. 开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择项目根目录下的 `.output/chrome-mv3`。
4. 点击浏览器工具栏上的 **松果仓** 图标即可打开侧边栏。

---

## 常见问题（FAQ）

### 1. 下载的 Instagram / 某些 MP4 在 macOS QuickTime 中打不开？
部分平台会向 Chrome 下发 **VP9（`vp09`）** 或 **AV1（`av01`）** 编码的 MP4，macOS 自带 QuickTime Player 与访达预览不支持解码 MP4 容器中的 VP9/AV1。
- 扩展已在同清晰度下自动优先选择 **`H264`** 编码版本。
- 若站点仅提供 VP9/AV1，可直接使用 **Chrome 浏览器、IINA、VLC 或 mpv** 播放，文件本身完整无损。

### 2. 「解析 / 下载」和「下载」有什么区别？
- **解析 / 下载**：用于 M3U8 流媒体或多清晰度视频，打开弹窗可选择清晰度、查看预估总大小、截取区间、并行下载并自动合并音视频。
- **下载**：用于单文件直连资源（MP4 / MP3 / 字幕），直接保存当前文件。

### 3. 「自动嗅探中」和顶部「识别」有什么区别？
- **自动嗅探中**：后台持续监听网络请求，边浏览边自动捕获（点击胶囊可随时暂停/恢复）。
- **识别**：当某些动态网页自动监听漏抓时，手动点击补扫当前页面的媒体标签。

### 4. 隐私与安全
- **100% 本地处理**：所有解析、解密（仅标准 HLS AES-128）、音视频封装、二维码生成与历史记录均在本地浏览器内存及 `chrome.storage.local` 中完成。
- **无外部服务器**：不收集、不上传任何浏览记录、媒体链接或个人数据。

---

## License

[MIT License](./LICENSE) © 2026 AcornBin Contributors
