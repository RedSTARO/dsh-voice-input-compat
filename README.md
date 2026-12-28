# 语音输入兼容助手（仅本地） / Voice input compatibility (local only)

## 使用方法

1. 主机须已部署并授权 SenseVoice Vulkan 引擎。在「插件」里启用官方「语音输入」，再启用本插件包。无需登录云端服务或准备官方 CPU 模型。
2. 在 RemoteDSH 或其他设备的浏览器中，通过**设备信任的内网 HTTPS 地址**访问 DSH。在运行 DSH 的主机上也可以使用 `localhost` 或 `127.0.0.1`。
3. 点会话输入框旁的麦克风，按系统或浏览器提示授权。录音时，输入框内显示官方波形、取消和停止按钮。点「停止并识别」把文字插入草稿，不会自动发送。点「取消」或按 Esc 可丢弃录音。

所有页面都使用 DSH 原有的录音控件。RemoteDSH 通过 WebView 使用手机麦克风，浏览器或 WebView 需要支持网页录音。无法录音时，输入框会原位显示错误；请检查 HTTPS 证书是否受信任、麦克风权限和「语音输入」里的输入设备。

## 仅使用 DSH 主机 GPU

“本地”指运行 DSH 的主机。远程使用时，音频会从当前设备传到该主机，录音时长不影响后端选择。即使选择「自动（仅主机 GPU）」，也只使用 SenseVoice Vulkan，绝不切换到 CPU 识别器或云端。识别语言的更改只在当前页面生效，刷新后恢复主机设置。

本插件包需排在官方「语音输入」之后。它通过组合配置将默认识别服务和自动选择列表都限定为 `local-voice-input-compat-sensevoice-vulkan`，同时停用官方 `speech-to-text-sensevoice`（CPU）和 `speech-to-text-deepseek`（云端）。客户端只显示并请求经过校验的 GPU 识别器，不调用 `speech.configure`。停用整个插件包会恢复原语音设置，可能使用云端识别。

### Linux 主机部署

没有可用引擎时停止识别。仅授权已核验的**可信、完全离线的 SenseVoice Vulkan 引擎**，不要对陌生程序直接计算摘要并授权。插件不会下载加速引擎，也不在页面上接受路径、命令或摘要。

1. 用运行 DSH 的普通账号将已审查的入口部署为 `~/.local/share/dsh-local-ai/voice/recognize`。目录 `voice/` 和入口权限均为 `0700`。主目录到该目录的路径必须归该账号所有，不允许符号链接或其他用户写入。启动器应一并校验它使用的底层库、脚本和模型。
2. 在同目录创建权限 `0600` 的 `acceleration.json`。把示例中的 `sha256` 替换为已核实的入口文件的小写 SHA-256。首次启用或更换入口摘要后，重新加载本插件，并刷新旧版网页。

```json
{
  "enabled": true,
  "sha256": "<64 lowercase hex characters>",
  "timeoutMs": 45000,
  "idleMs": 120000
}
```

后两项为可选参数。单次 GPU 超时为 1–60 秒（默认 45 秒），空闲回收时间为 1–300 秒（默认 30 秒，示例 120 秒），配置单位均为毫秒。GPU 进程按需启动，一次处理一条，最多另等三条。DSH 本身的录音上限不变；引擎可在内部将长录音分块，各块均由 GPU 识别。

可用内存不足（新启动 1 GiB、复用 512 MiB）、授权失效、超时或 GPU 识别失败时直接报错。空结果显示「未识别到语音」，取消时丢弃请求。设 `enabled` 为 `false` 可停止识别，不会开启 CPU 或云端；请保留兼容助手以维持此限制。

引擎通过已校验的文件描述符启动，按行读写 JSON。输入包含 `audio`（Base64 编码的 16 kHz 单声道 PCM16 WAV）和 `language`（`auto`、`zh`、`en`、`yue`、`ja` 或 `ko`）；成功输出 `{"text":"…","backend":"vulkan"}`，失败输出 `{"error":"…"}`。每条响应不超过 128 KiB。插件通过内存管道收发，不将录音或识别文字写入文件或日志；引擎也必须遵循这一约定。正常插入草稿后，文字由 DSH 原有的草稿和发送逻辑处理。

## English

Authorize the offline SenseVoice Vulkan worker on the host, then enable **Voice input** followed by this bundle in **Plugins**. No cloud account or stock CPU model is required.

In RemoteDSH or a remote browser, open the DSH host's **LAN HTTPS address with a certificate trusted by the device**. On the host itself, `localhost` and `127.0.0.1` also work. The browser or WebView must support microphone recording. Click the microphone beside the draft and grant access if prompted. DSH shows its usual waveform, Cancel and Stop controls in the composer. Stop inserts editable text without sending it. Cancel or Escape discards the recording. If recording fails, check the inline message, certificate, microphone access and selected input device.

Local means the DSH host. All recordings use only its Vulkan GPU, even in Automatic mode. Keep this bundle after Voice input: it disables CPU and cloud recognizers and pins default and automatic routing to `local-voice-input-compat-sensevoice-vulkan`. Language choices apply to the current page only. Disabling the bundle restores previous routing, which may include cloud recognition.

Deploy the audited launcher and dependencies under `~/.local/share/dsh-local-ai/voice/recognize` as the DSH user on Linux. Directory and executable must be private (`0700`), with no links or writable-by-others parent directories. Create `acceleration.json` (`0600`) beside it using the example above, pinning the trusted launcher's lowercase SHA-256. Reload the plugin after first enabling it or changing the digest. One warm worker accepts requests via memory-only JSON lines. Invalid authorization, low memory or GPU failure stops recognition. An empty transcript is not retried. Set `enabled` to `false` to stop transcription, not to switch providers.

## 维护 / Maintenance

本地安装选择此目录，不依赖其他本地插件。`src/plugin.js` 只跟随官方输入框、设置和激活引导的注册项，未启用官方语音时不占用工具栏。`src/flow.js` 负责本地路由和页面偏好，拒绝身份不明确的识别服务及来自旧注册项的请求、迟到的结果。`cordis.patch.yml` 中的主机禁云配置须与客户端限制同时保留。

已验证 DSH `0.3.0-rc.2` 和 `0.4.0-rc.1` 的官方实验性接口。新版在 Windows ARM64 上禁用本地 SenseVoice，该平台无法使用本插件听写，不会改用云端。修改 `src/` 或 `locale/` 后构建并测试；`node build.mjs --check` 只检查构建产物。将 `DSH_INSTALL_DIR` 指向对应 CLI 包目录可运行官方录音组件、槽位和主机组合测试。

Tested with DSH `0.3.0-rc.2` and `0.4.0-rc.1`. The latter disables local SenseVoice on Windows ARM64, so dictation stays unavailable there rather than switching to cloud recognition. After editing `src/` or `locale/`, rebuild and test. Set `DSH_INSTALL_DIR` to the DSH CLI package directory to include the official recorder, slot and host composition tests.

```sh
node build.mjs
node build.mjs --check
node --test test/*.test.mjs
```

可选真机检查：主机已启用 Vulkan 时，将两段公开测试用的标准 WAV 分别放在引擎目录的 `samples/zh.wav` 和 `samples/en.wav`。执行 `node test/local-asr-smoke.mjs --long`（需要 `DSH_INSTALL_DIR`），包含 11、30、120 秒合成录音。有带前导静音的中文对照样本 `samples/control.wav` 时可追加 `--control`。脚本在独立 Cordis 实例中核实仅注册 GPU，CPU 和云端请求均被拒绝。只显示路由、时长和耗时，不显示转写文字。
