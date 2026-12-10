# MiMo TTS Studio

小米 **MiMo-V2.5-TTS** 系列的本地工作台：一个命令启动，浏览器里就能合成、试听、下载和复用参数。

源码地址：<https://github.com/AzulCat7720/mimo-tts-studio>　·　无需安装、无需构建，clone 下来就能跑（见下方「获取项目」）。

- 三个模型全覆盖：**预置音色**（`mimo-v2.5-tts`）、**音色设计**（`mimo-v2.5-tts-voicedesign`）、**音色克隆**（`mimo-v2.5-tts-voiceclone`）
- 9 个官方预置音色；自然语言「风格指令」+ 行内标签（情绪 / 方言 / 唱歌 / 叹气 / 停顿…）
- **流式播放**：边生成边出声（pcm16 → Web Audio 直接排队播放）
- 音色克隆支持**上传**或**浏览器录音**，自动转 24kHz 单声道、可截取片段、自动压到接口 10MB 限制内
- 生成记录（重播 / 载入参数 / 下载 / 删除）、波形预览、请求 JSON 查看、WAV / MP3 导出
- 长文本自动按句分段合成后无缝拼接（需要 ffmpeg）
- API Key 只存在服务端（本机），浏览器里永远拿不到明文

![主界面](docs/preview.png)

## 获取项目

本项目**不发布 Releases，也没有安装包**——仓库里的源码就是成品：零第三方依赖、没有构建步骤，取下来即可运行（不要去找 `.exe` 或 `tar.gz`，不存在也不需要）。

### 方式一：git clone（推荐，方便更新）

```bash
git clone https://github.com/AzulCat7720/mimo-tts-studio.git
cd mimo-tts-studio
```

以后更新到最新版：

```bash
cd mimo-tts-studio
git pull
```

### 方式二：下载 ZIP

在仓库页面下载后解压使用。

## 快速开始

### 第 1 步：准备环境

| 依赖 | 是否必须 | 说明 |
| --- | --- | --- |
| Node.js **18.17+** | 必须 | `node -v` 查看版本；**不需要 `npm install`** |
| ffmpeg | 可选 | MP3 导出、参考音频转码、长文本分段拼接才用得到 |

没装 Node.js 的话去 <https://nodejs.org/> 下 LTS 版即可。

### 第 2 步：启动

macOS / Linux：

```bash
cd mimo-tts-studio
./start.sh            # 等价于 npm start，会顺带打开浏览器
```

Windows（PowerShell 或 cmd，没有 bash 时用这个）：

```bat
cd mimo-tts-studio
npm start
```

`start.sh` 会自动探测端口并尝试打开浏览器；`npm start` 不会自动打开，自己访问 <http://127.0.0.1:7788> 即可。终端出现「MiMo TTS Studio 运行中」就说明起来了。

### 第 3 步：填入 API Key

点页面右上角 **设置** → 粘贴 Key → **保存** → 点 **验证连接** 确认能用。Key 只写在你这台机器的 `data/config.json`（权限 600），浏览器里始终只显示掩码。

换端口：

```bash
PORT=8899 npm start
```

## 配置 API Key（详细）

「快速开始」第 3 步的展开：Key 从哪里申请、两种填法怎么选。

1. 打开 [小米 MiMo 开放平台](https://platform.xiaomimimo.com)，在控制台创建 API Key（当前限时免费）。
2. 两种填法，任选其一：
   - **网页里填**：右上角「设置」→ 粘贴 Key → 保存。会写到 `data/config.json`（权限 600），支持「验证连接」。
   - **环境变量 / .env**：复制 `.env.example` 为 `.env`，填 `MIMO_API_KEY=...`。

接口地址默认 `https://api.xiaomimimo.com/v1`。若使用 Token Plan 中国区，改成 `https://token-plan-cn.xiaomimimo.com/v1`（也可以直接粘贴完整的 `.../v1/chat/completions`，会自动规范化）。

![连接设置](docs/settings.png)

## 三种用法

### 1. 预置音色

选音色 →（可选）写风格指令 → 输入文本 → 生成。

| 音色 ID | 语言 | 性别 | 感觉 |
| --- | --- | --- | --- |
| `mimo_default` | 随集群 | 自动 | 中国集群为冰糖，其他为 Mia |
| `冰糖` | 中文 | 女 | 活泼少女 |
| `茉莉` | 中文 | 女 | 知性女声 |
| `苏打` | 中文 | 男 | 阳光少年 |
| `白桦` | 中文 | 男 | 成熟男声 |
| `Mia` / `Chloe` | 英文 | 女 | Lively girl / Sweet & dreamy |
| `Milo` / `Dean` | 英文 | 男 | Sunny boy / Steady & gentle |

**风格指令**（放在 `user` 消息里，不会被朗读）写一句话就够，例如「温柔、深情，语速稍慢，尾音轻轻收住」。要更精细可以写「角色 / 场景 / 指导」三段式导演提示。

**行内标签**（放在正文里，点击文本上方的标签会插入光标处）：

```text
(温柔)晚上好，欢迎收听今晚的节目。[停顿]窗外的雨下了一整天。
(唱歌)原谅我这一生不羁放纵爱自由……
(东北话)哎呀妈呀，今天也太冷了！
```

支持半角 `()`、全角 `（）` 和 `[]`；风格标签放在开头，细粒度标签可以插在句中。

### 2. 音色设计

用 1–4 句话描述音色（性别年龄 + 音色质感 + 情绪语气 + 语速节奏），无需参考音频：

> 二十岁出头的年轻女性，音色清亮甜美，语速偏快，带着俏皮的笑意。

勾选「智能润色目标文本」后可以留空正文，让模型补一段与音色匹配的台词。避免互相矛盾的特征，也别写混响 / EQ 这类后期效果词。

### 3. 音色克隆

拖入 `mp3` / `wav`，或直接点「开始录音」现场录一段。服务端会用 ffmpeg 转成 24kHz 单声道，超过接口 10MB base64 限制时会给出明确提示，也可以在「截取」里只取最有用的一段。

建议：清晰、单人、少背景声，10–30 秒最稳。

![音色克隆](docs/clone.png)

> 只应克隆你本人或已获得明确授权的声音，不要用于冒充或诈骗。

## 界面功能

| 位置 | 作用 |
| --- | --- |
| 流式播放 | 开启后服务端代理 SSE，浏览器边收 pcm16 边播放；结束后仍会落盘完整文件 |
| 复用缓存 | 相同模型 + 文本 + 音色 + 指令 + 格式直接复用历史文件，不重复调用（流式请求同样生效） |
| 输出格式 | WAV 无损 / MP3（本机有 ffmpeg + libmp3lame 时可用） |
| 生成记录 | 点一下重播；「载入」把当时的模型、音色、指令、文本、参考音频还原到表单 |
| 请求 JSON | 查看实际发给 `/chat/completions` 的请求体（Key 不在其中，参考音频已省略） |

![流式播放](docs/streaming.png)

生成的文件保存在 `data/audio/`，记录在 `data/history.json`；参考音频在 `data/samples/`。删记录会同时删音频文件。

## 常见问题

- **401 / 403**：Key 不对或没有该模型权限；点「设置 → 验证连接」会真实调用一次最短的自检语音。
- **404**：接口地址不对，确认 Base URL 以 `/v1` 结尾（或直接粘贴完整 endpoint）。
- **400 `Param Incorrect`**：模型和参数不匹配，例如给「音色设计」传了 `voice`、给「音色克隆」没传参考音频。界面已按模型自动处理。
- **MP3 不可用**：本机 ffmpeg 没有 `libmp3lame`，改用 WAV 即可。
- **长文本失败**：默认超过 500 字会自动分段再拼接（需要 ffmpeg）；流式模式不分段，建议 1200 字以内。
- **Key 会不会泄露到浏览器**：不会。前端只拿到脱敏后的 `dem…-key`，所有请求由本机服务端转发。
- **自定义网关报「出于安全考虑，API Key 不会发送到 …」**：默认只把 Key 发给小米官方域名和本机地址。确实要用自己的代理时，设置 `MIMO_ALLOWED_HOSTS=your-gateway.example` 后重启。
- **想让局域网其他设备访问**：`HOST=0.0.0.0 npm start`，但这样同网段的人也能用你的 Key，请自行加访问控制，不要直接暴露到公网。

## 安全边界

- 服务只监听 `127.0.0.1`，并校验 `Host` / `Origin` / `Sec-Fetch-Site`：恶意网页无法通过 CSRF 改 `baseUrl` 把 Key 套走；写接口强制 `Content-Type: application/json`，跨站简单请求会被拒。
- Key 只保存在服务端（`.env` 或 `data/config.json`，权限 600），前端只拿到掩码。
- 出于防止误发凭据的考虑，Key 只会发往 `*.xiaomimimo.com` 或本机地址；其他网关需显式设置 `MIMO_ALLOWED_HOSTS`。
- 音频、历史、参考音频写入 `data/`（权限 600），`.gitignore` 已排除。
- 上传上限 24MB 原始文件（请求体 32MB），超过会被拒绝而不是拖垮服务。

## 开发与测试

```bash
npm test            # 启动 mock 上游 + 真实服务，跑 40 项端到端测试
npm run mock        # 单独启动假上游（8899），不消耗真实额度
npm run dev         # node --watch
```

不填真实 Key 也可以先看界面：用 mock 上游跑起来即可。

```bash
node mock/mock-upstream.js &
MIMO_API_KEY=demo MIMO_API_BASE_URL=http://127.0.0.1:8899/v1 npm start
```

## 目录结构

```text
mimo-tts-studio/
├── server/
│   ├── index.js      # HTTP 服务、路由、合成编排（分段/缓存/落盘）
│   ├── mimo.js       # 上游请求、SSE 解析、错误映射
│   ├── config.js     # .env / data/config.json、路径与脱敏
│   ├── catalog.js    # 模型、音色、风格/标签素材
│   ├── audio.js      # ffmpeg：MP3、参考音频规范化、拼接、时长
│   ├── wav.js        # PCM → WAV、WAV 时长
│   └── store.js      # 历史、缓存、参考音频
├── public/           # 无构建步骤的前端（HTML + CSS + 原生 JS）
├── docs/             # README 中的界面截图
├── mock/             # 本地假上游，离线自测用
├── test/run.js       # 端到端测试
├── tools/            # 开发时用 Firefox BiDi 截图/走查
├── data/             # 运行时生成：音频、历史、配置、参考音频（已 gitignore）
├── start.sh          # 一键启动，自动打开浏览器
├── package.json
├── .env.example      # 环境变量模板，复制成 .env 填 Key
├── .gitignore
└── LICENSE
```

## 接口参考

- [MiMo-V2.5-TTS 官方文档](https://platform.xiaomimimo.com/#/docs/quick-start/usage-guide/audio/speech-synthesis-v2.5)
- 端点：`POST {baseUrl}/chat/completions`（OpenAI 兼容）
- 待合成文本放在 `role: assistant` 的 `content`；风格/音色描述放在 `role: user`
- 音频参数在 `audio`：`format`（`wav` / `pcm16`）、`voice`、`optimize_text_preview`
- 返回值：`choices[0].message.audio.data`（base64）；流式为 `choices[0].delta.audio.data`

## 许可证

MIT。本项目只是官方 API 的本地客户端，模型服务与音色授权以小米 MiMo 开放平台条款为准。
