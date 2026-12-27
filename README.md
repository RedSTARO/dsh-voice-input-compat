# 语音输入兼容助手（仅本地） / Voice input compatibility (local only)

## 使用方法

1. 在「插件」里启用官方「语音输入」，再启用本插件包。首次使用时，如果 SenseVoice 尚未就绪，在「语音输入」详情中点「下载并准备」。无需登录云端服务。
2. 在 RemoteDSH 或其他设备的浏览器中，通过**设备信任的内网 HTTPS 地址**访问 DSH。在运行 DSH 的主机上也可以使用 `localhost` 或 `127.0.0.1`。
3. 点会话输入框旁的麦克风，按系统或浏览器提示授权。录音时，输入框内显示官方波形、取消和停止按钮。点「停止并识别」把文字插入草稿，不会自动发送。点「取消」或按 Esc 可丢弃录音。

所有页面都使用 DSH 原有的录音控件。RemoteDSH 通过 WebView 使用手机麦克风，浏览器或 WebView 需要支持网页录音。无法录音时，输入框会原位显示错误；请检查 HTTPS 证书是否受信任、麦克风权限和「语音输入」里的输入设备。

## 仅本地识别

“本地”指运行 DSH 的主机。远程使用时，音频会从当前设备传到该主机，只由 SenseVoice 识别。即使选择「自动（仅限本地）」，也不会将音频转交云端。模型未就绪或主机断开时，识别停止。识别语言的更改只在当前页面生效，刷新后恢复主机设置。

本插件包需排在官方「语音输入」之后。它通过组合配置将默认识别服务和自动选择列表都限定为 `sensevoice-local`，并停用 `speech-to-text-deepseek`。客户端也只显示并请求主机本地的 SenseVoice，不调用 `speech.configure`，避免设置写入触发嵌套热重载。停用整个插件包后会恢复原有语音设置，可能使用云端识别。

## English

Enable **Voice input** first, then this bundle in **Plugins**. If SenseVoice is not ready, open the Voice input details and choose **Download and prepare**. No cloud account is needed.

In RemoteDSH or a remote browser, open the DSH host's **LAN HTTPS address with a certificate trusted by the device**. On the host itself, `localhost` and `127.0.0.1` also work. The browser or WebView must support microphone recording. Click the microphone beside the draft and grant access if prompted. DSH shows its usual waveform, Cancel and Stop controls in the composer. Stop inserts editable text without sending it. Cancel or Escape discards the recording. If recording fails, check the inline message, certificate, microphone access and selected input device.

Local means the machine running DSH. Audio travels from your device to that host, where only SenseVoice transcribes it, even in **Automatic (local only)** mode. If the host disconnects or the model is unavailable, recognition stops. Language choices apply to this page only. Keep this bundle after Voice input: it disables the cloud recognizer and restricts both the host and client to `sensevoice-local`. Disabling the bundle restores previous routing, which may include cloud recognition.

## 维护 / Maintenance

本地安装选择此目录，无额外依赖。基于 DSH `0.3.0-rc.2`；升级时需复核官方输入框、设置和激活引导的实验性接口。修改 `src/` 或 `locale/` 后构建并测试。设置 `DSH_INSTALL_DIR` 为 DSH CLI 包目录可运行官方录音和主机组合测试。

Install this directory without extra dependencies. Recheck the experimental composer, settings and activation interfaces when upgrading from DSH `0.3.0-rc.2`. After editing `src/` or `locale/`, rebuild and test. Set `DSH_INSTALL_DIR` to the DSH CLI package directory to include the official recorder and host composition tests.

```sh
node build.mjs
node --test test/*.test.mjs
```
