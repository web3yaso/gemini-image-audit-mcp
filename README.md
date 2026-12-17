# Gemini Image Audit MCP

A local stdio MCP server for testing Gemini / Nano Banana image endpoints. Supports native Gemini and OpenAI-compatible image APIs, signed multi-turn edits, C2PA verification and visible watermark screening.

用自己的接口和 Key 检查模型供给、文生图、参考图编辑、多轮签名回传和输出规格。结果与原图保存在本机，无需部署网页或数据库。可以单独检查已有图片，无需 API Key。

## 安装

需要 Node.js 22.13+ 和 npm。安装时需要联网获取 C2PA 原生组件，请允许 `@contentauth/c2pa-node` 的安装脚本。

```sh
git clone https://github.com/web3yaso/gemini-image-audit-mcp.git
cd gemini-image-audit-mcp
npm ci
npm run trust
npm test
```

`npm run trust` 从 [C2PA 公开仓库](https://github.com/c2pa-org/conformance-public/tree/47009eedfe6721edd0ce3e69b89c1101cd6f03e5/trust-list)下载指定版本的签名者信任列表，校验 SHA-256 后保存到本机。它是固定快照。未配置可信根时，`googleSigner` 不会判为通过。可用 `C2PA_TRUST_FILE` 指定自行审核的 PEM 文件。运行时不获取远程 manifest，也不联网检查证书吊销状态。

## 接入 Claude Code、Dot 或其他 stdio 客户端

将以下条目合并到客户端 MCP 配置，把两个路径换成绝对路径。建议将配置文件保存在仓库外，仅允许自己读取。若客户端找不到 Node，可用 `command -v node` 的输出替换 command。

```json
{
  "mcpServers": {
    "gemini-image-audit": {
      "command": "node",
      "args": [
        "--env-file=/absolute/path/gemini-audit.env",
        "/absolute/path/gemini-image-audit-mcp/src/server.js"
      ]
    }
  }
}
```

原生 Gemini 的环境文件示例

```dotenv
GEMINI_API_KEY=replace-with-your-key
GEMINI_PROTOCOL=gemini
GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta
GEMINI_INPUT_DIR=/absolute/path/input-images
```

OpenAI 兼容接口的环境文件示例。请将示例域名换成自己信任的服务地址。

```dotenv
GEMINI_API_KEY=replace-with-your-vendor-key
GEMINI_PROTOCOL=openai
GEMINI_BASE_URL=https://vendor.example/v1
```

默认原生协议使用 `x-goog-api-key`，兼容协议使用 `bearer`。需要时用 `GEMINI_AUTH` 覆盖。仅接受 HTTPS，接口地址以 `/v1` 或 `/v1beta` 结束。可以给不同供应商各配置一个 MCP 进程，分别指定环境文件。请勿在 MCP 工具参数或聊天里提供 Key。

## 直接这样问

- “列出这个接口实际提供的 Gemini 生图模型，先别生图。”
- “用清单中的某个指定型号只跑 G4，结束后汇总签名、可见水印和图片尺寸。”
- “用我选定的原生模型跑 G1 到 G7，最多 7 次请求。等结束后告诉我哪些成功、哪些跳过、哪些需要复核。”
- “检查输入目录的 sample.jpg，告诉我 C2PA 是否可信，以及右下角有没有疑似四角星。”

## 工具

| 名称 | 用法 |
| --- | --- |
| `list_models` | 获取配置 Key 的模型清单，原生接口最多翻 10 页。清单可能包含非生图模型。 |
| `list_cases` | 查看探针、参考图名称和完整提示词模板。 |
| `start_audit` | 指定 `model`，可选 `cases`、`resolution`。默认只发 G4。先查模型清单，未确认型号时停止。 |
| `get_audit` | 用 `id` 轮询进度、摘要、逐张证据和本机原图路径。建议间隔 5–10 秒。 |
| `stop_audit` | 用 `id` 停止本进程的任务，已发请求仍可能计费。 |
| `inspect_image` | 传入 `name`，只读检查 `GEMINI_INPUT_DIR` 目录下的 PNG、JPEG 或 WebP。 |
| `record_synthid` | 人工记录已结束任务的官方检测结果，需提供 `id`、`caseId`、`digest`（文件 SHA-256）和 `status`。 |

启动参数示例

```json
{"model":"replace-with-listed-model","cases":["G4","G5"],"resolution":"2K"}
```

| 用例 | 测试内容 |
| --- | --- |
| G1 | 烘焙店商业摄影，人工复核文字、手部、光影 |
| G2 / G3 | 单参考图局部改色、双参考图主体组合。参考图由本机生成 |
| G4 | 随机文字挑战，观察原生字段、签名、C2PA 和可见四角星 |
| G5 | 仅原生协议，须同时选择 G4。将 G4 返回的完整模型消息回传给同一接口，无签名时跳过 |
| G6 / G7 | 固定请求 2K、1:4 和 4:1，报告实际尺寸和比例。兼容模式请求 1024×4096 和 4096×1024 |

**费用与数据**　每项最多发一次生图或编辑请求，串行运行，单项超时 240 秒，不自动重试。HTTP 401、403、429 会停止后续派发。兼容协议请使用 G1–G4、G6、G7，编辑采用 multipart 的 image[]，返回图支持 Base64 或同源 HTTPS URL。单张上限 40 MiB、2500 万像素，JSON 响应上限 64 MiB。仅在已获授权时测试。

每个进程同时运行一个任务。请保持客户端连接，关闭进程会中断任务。默认输出在 `~/.gemini-image-audit/<id>/`，可用 `GEMINI_REPORT_DIR` 更改。目录包含原图和 report.json，按需自行清理。报告只记录原生签名的长度、摘要和前缀特征。客户端会看到检测结果和本机文件路径。

## 怎么读结果

- `completed` 表示任务已结束。用 `summary.images`、`failed`、`skipped` 看实际结果。出图的 `review` 表示画面质量仍需人工确认。尺寸根据指定像素值严格比较，比例单独记录。
- `googleSigner` 要求有效的嵌入式活动签名、可信签名者、图片内容绑定及匹配的 Google 组织名称。证书块长度仅用于观察。缺少签名、签名无效与读取出错分别报告。
- `visibleStar` 是右下角形状筛查，可能误报或漏报。浅色背景、透明区域需要人工复核。
- SynthID 默认 `not_checked`。工具不会向第三方上传样本。用户可在 [SynthID 官方检测器](https://synthid.com/) 检查原图后登记 `detected`（Google）、`other`、`not_detected` 或 `uncertain`。记录标明 `source: manual`。
- `thoughtSignature`、流量类型、token 明细和签名回传都是观测信号。即使 C2PA 与 SynthID 均通过，也不能单凭这些结果证明请求经过 Vertex AI。报告保持 `route: unverified`。
