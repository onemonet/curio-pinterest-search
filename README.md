# Pinterest 以图找图 · Curio

在 Curio 中选中图片，用 Pinterest 以图找图。界面复刻 Eagle 版：左侧 1:1 小图栏、中间预览框选（调整范围自动搜索，无搜索按钮；双击恢复全图）、右侧瀑布流（右上角悬浮滑杆调图大小；插件页面无法注入宿主窗口标题栏，故不再自带标题栏）、悬停下载/图片搜索/打开页面。可把图片拖进窗口增加搜索源。中英文跟随 Curio 语言，明暗跟随主题。

Pinterest visual search for Curio with the Eagle-style interface: 1:1 source rail, crop frame that auto-searches as you adjust it (double-click resets to full image), masonry results with a zoom slider, hover actions to save / re-search / open the pin page. Drop images into the window to add sources. UI language and theme follow the Curio host.

## 安装 Install

1. 下载本仓库（或 Release zip），解压到任意文件夹。Download and unzip.
2. 在 Curio 插件设置中添加该文件夹，Allow 全部权限（包含 **exec** 运行上传助手、**library.read** 接收助手进度/取消任务；升级后如提示重新 Allow 请确认）。Add the folder in Curio plugin settings and allow all permissions, including **exec**.
3. 在库中右键选中的图片 → **Pinterest 以图找图**（manifest `actions` 的 item-menu 入口），或从 Plugins 菜单打开独立窗口，进入即自动搜索当前图片；拖放/粘贴图片进窗口（支持资源管理器文件、从 Curio 网格/浏览器拖入的 file:// 路径与图片 URL，拖入只用于搜索、不导入库）、点左侧小图切换未搜索的图、调整中间框选范围都会自动搜索。Right-click selected images → Pinterest 以图找图, or open from the Plugins menu; it searches automatically. Dropped images are searched only, not imported.

从源码构建 Build from source（Node.js 22+、Go 1.22+）：

```bash
npm install
npm run build:helper   # 编译 bin/ 下四个平台的助手 / cross-compile helpers
npm test
npm run build          # 产出根目录 index.html + assets/，Curio 直接加载本文件夹
```

Windows 用户可双击 `pull-and-build.bat`。

## 为什么带一个本地助手 Why a bundled helper

Pinterest 的以图找图接口不返回 CORS 头，Curio 沙箱插件页面无法跨域读取上传响应，宿主 `net.request` 又只支持 GET。因此插件自带一个小助手程序（Go 标准库，源码在 `helper/main.go`），通过 Curio 正式的 `process.run`（exec 权限）运行，负责 multipart 上传和原图探测，结果以 JSON 回传页面。助手随插件一起安装，不用单独装任何东西；它只访问 `api.pinterest.com` 与 `*.pinimg.com`。

Pinterest's visual-search endpoint sends no CORS headers, so a sandboxed plugin page cannot read an upload response, and Curio's `net.request` is GET-only. A small bundled helper (Go stdlib, `helper/main.go`) runs via `process.run` and performs the upload. It only talks to `api.pinterest.com` / `*.pinimg.com`.

## 代理 Proxy

助手按顺序选择代理：插件设置里填写的地址 → 环境变量（`HTTPS_PROXY` 等）→ Windows 系统代理（注册表 Internet Settings，和浏览器/Eagle 用的同一个）。直连 Pinterest 超时时，开启系统代理即可，或在插件设置页填本地代理的 HTTP 端口，如 `http://127.0.0.1:7890`（不支持 socks5，请用代理工具的 HTTP 端口；填 `direct` 强制直连）。

Helper proxy order: plugin settings → env vars (`HTTPS_PROXY` etc.) → Windows system proxy (registry, same as browsers/Eagle). If direct connections time out, enable the system proxy or set your local proxy's HTTP port in plugin settings, e.g. `http://127.0.0.1:7890` (socks5 unsupported; `direct` forces no proxy).

## 说明与限制 Notes

- 搜索会把当前图片（或裁剪范围，长边压缩到 1600px）上传至 Pinterest。使用非官方接口，无遥测、无额外代理；接口调整、401/429 可能导致搜索失败，界面会报错并可重试。
- 插件内无法登录 Pinterest；接口目前未登录可用。
- 保存优先探测 `originals` PNG/JPEG，失败回退大图；保存后写入 Pinterest 来源链接。来自库内图片的保存会放回来源文件夹。
- 快捷键：Space 预览、S 保存、F 再搜索、O 在 Pinterest 打开、Esc 关闭。
- 搜索分阶段显示进度与耗时（读取/转换/上传），每阶段都有超时（上传 25 秒），可随时取消，不会无限转圈；超时报错会指明阶段，助手进度行会显示所用代理来源。
- 支持 Windows x64、Linux x64、macOS Apple Silicon / Intel（助手按平台内置）。

## 许可 License

MIT，见 LICENSE。Pinterest 名称与图标归其所有者；本插件与 Pinterest 无关联。源自同一作者的 Pixcall 版（pixcall-pinterest-search），其上游为 Eagle 社区插件。

## 贡献者 Contributors

- [onemonet](https://github.com/onemonet) — 作者
- Muse（Meta AI）— 代码实现与维护协作
