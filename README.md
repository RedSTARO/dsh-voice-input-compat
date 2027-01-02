# 语音输入兼容助手（仅本地） / Voice input compatibility (local only)

**3.x 只适配录音界面，不再提供识别引擎。** 助手保留 DSH 官方麦克风、设备选择、波形和停止按钮，只允许把录音交给 DSH 主机上单独授权的一个离线识别器。

## 安装和迁移

**从 2.x 升级：先升级助手到 3.x 并确认旧识别器已卸载，再安装独立识别插件。** 请勿同时启用 2.x 和新识别插件，它们注册同一识别器。已有引擎、授权、部署限制和识别器 ID 可继续使用。迁移期间暂勿录音；仅同步源码不会自动安装新插件。

**首次安装：** 在「插件」中先启用官方「语音输入」。通过「添加插件」安装[本地语音识别](https://github.com/RedSTARO/dsh-local-voice)，按其说明部署并授权主机引擎，再安装本目录。两者都应排在官方「语音输入」之后。识别插件也可单独配合官方录音控件使用。

**主机条件：** Windows、macOS、Linux 和具备私有目录及 Node 子进程能力的 Android 主机可使用单独授权的 `recognize.mjs`。旧 Linux 的 `recognize` 仍只接受 Vulkan。助手不下载模型，也不能更改后端或授权。手机仅作为浏览器客户端时无须部署识别器。

**检查：** 在官方「语音输入」设置核对只有一个识别器。默认是 `SenseVoiceSmall (Vulkan GPU)`；显式授权其他后端时为 `Local ASR (Metal GPU)`、`Local ASR (CUDA GPU)`、`Local ASR (DirectML)` 或 `Local ASR (offline CPU)` 之一。若未找到识别器，请检查识别插件、主机授权及组合顺序，重载识别插件后刷新旧页面。

## 使用和停用

远程浏览器或 RemoteDSH 应使用设备信任的 HTTPS 地址，在主机上也可使用 `localhost` 或 `127.0.0.1`。点输入框旁的麦克风并允许浏览器或 WebView 使用设备麦克风；点「停止并识别」把文字插入草稿，不会自动发送。点「取消」或按 Esc 即可丢弃录音。

“本地”指运行 DSH 的主机。远程使用时，录音会发送到该主机。即使选择「自动（仅主机离线识别）」，助手也只接受固定 ID、已知名称、主机本地且已就绪的唯一识别器，拒绝官方 CPU、云端、不明确或已失效的服务。语言选择只在当前页面生效，不会写入主机设置。

助手不注册识别器。它在自身插件包中保留默认与自动离线路由，并停用官方的 CPU 和云端识别行。这样即使单独的识别插件被关闭，助手也会停止听写，而不是改用云端。关闭助手后，若独立识别插件仍启用，原生控件可继续使用主机引擎。**停用全部本地语音插件包可能恢复云端识别**；如需持续禁止云端，请保留部署限制。请检查优先级更高的用户配置没有重新启用其他识别器。

## English

Version 3.x adapts the official recording controls only. **If upgrading from 2.x, upgrade this helper to 3.x and unload the old provider before enabling the independent recognizer.** Keep the worker, authorization, deployment policy and existing provider ID. Do not dictate during migration; syncing source code alone does not install the new bundle.

For new installations, enable **Voice input**, set up [Local speech recognition](https://github.com/RedSTARO/dsh-local-voice) on the DSH host, and add this directory in **Plugins**. Both local bundles must follow Voice input. Windows, macOS, Linux and compatible Android Node hosts can use an explicitly authorized `recognize.mjs` worker. The old Linux executable remains Vulkan-only.

Verify that **Voice input** lists only the authorized recognizer: `SenseVoiceSmall (Vulkan GPU)` by default, or the matching Local ASR label for Metal, CUDA, DirectML or offline CPU. If it is missing, check the recognizer plugin, host authorization and bundle order, then reload the recognizer. Connect via trusted HTTPS or host loopback. Grant microphone access to the browser or WebView. Stop to insert editable text without sending it, or cancel to discard the recording.

Remote recordings travel to the DSH host. Automatic mode also uses only its authorized offline worker. Language preferences apply to the current page. Missing or ambiguous providers stop recognition; there is no retry through the stock CPU or cloud service. The helper preserves offline routing even if the independent recognizer is removed. The recognizer works with the native recorder without the helper. Removing all local voice bundles may restore cloud routing. Keep any host-side offline policy and check higher-priority overrides.

## 维护 / Maintenance

`src/plugin.js` follows the official composer, settings and activation slots. `src/flow.js` validates the public speech catalog and restricts actions to the pinned host-local provider. No recognition worker or extra recorder runs in this package. The host entry is intentionally empty. There is no DSH version allowlist.

修改 `src/` 或 `locale/` 后运行 `npm run build` 和 `npm test`。将 `DSH_INSTALL_DIR` 指向 CLI 包目录，可额外验证官方录音组件、插槽和离线路由。桌面 ASAR 安装请设置 `ELECTRON_RUN_AS_NODE=1` 并用 `DSH_NODE_EXECUTABLE` 执行 `--test --test-isolation=none test/*.test.mjs`；普通 Node 会跳过 ASAR 集成测试。测试不录音、不启动真实引擎。主机识别、授权及可选的真实音频测试由独立识别插件维护。
