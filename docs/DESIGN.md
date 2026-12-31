# dsh-model 设计文档 v2

> 本文始于 2026-10-08 的 v2 架构方案，后续实现与决策持续追加在 §14。它包含历史方案和实现记录；当前行为以代码与对应版本的 README、出网清单为准。v1 调研结论见 [RESEARCH.md](RESEARCH.md)，初期实测见 [M0-findings.md](M0-findings.md)。

---

## 1. 定位

**个人模型管家：把 API、受支持的登录来源、本机模型和符合条件的免费额度接入 dsh 与兼容工具，并提供签到、诊断和干净卸载；可在 VPS 上与 dsh-vps 配合使用。**

- **个人自用工具**：服务对象是作者本人的设备和本人的账号，不对外提供服务，不做多用户。
- dsh 是一等公民。由于暴露的是标准 OpenAI 兼容端点，本人的其他工具（编辑器、脚本）也可以用同一个端点。
- 协议翻译、OAuth、上游接入全部交给 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)（下称"引擎"）。dsh-model 不写网络代码。

### 1.1 目标

| # | 目标 | 验收 |
|---|---|---|
| G1 | `setup` 一条命令从零到 dsh 里能对话 | 新机器上 `npm i -g dsh-model && dsh-model setup && dsh-model login codex`，dsh 刷新模型后能完成一次带工具调用的对话 |
| G2 | 鉴权默认开启、用户无感 | 不带 key 请求端点返回 401；dsh 侧不需要手填 key |
| G3 | 干净卸载 | `dsh-model uninstall` 之后，dsh 配置与 setup 前逐字节一致（除非用户在此期间自己改过），系统服务和文件全部移除 |
| G4 | VPS 自部署 | 在装了 dsh-vps 的 VPS 上完成 setup 和远程登录，浏览器里的 dsh 能用；本人其他设备经 SSH 隧道或 Tailscale 能访问 |
| G5 | 可诊断 | `dsh-model doctor --e2e` 输出每个模型的红绿表（流式输出、tool_call 各测一次） |

### 1.2 非目标

- **官方 API key 上游**：dsh 本身已支持，dsh-model 不重复。
- 同一家多账号的账号池、轮询负载均衡（签到的多账号不算：只领积分，不接模型）。
- 冒充其他客户端（改 UA 等）、改写请求绕过厂商拦截、调各家客户端的私有对话接口。
- ~~免费模型池、配额感知切换~~：0.30.0 起做（§14.25），前提是**每家只用用户自己的一个账号、只走官方 API**。
- 自建独立 Web UI（管理界面集成在 dsh 中）。
- 自研协议翻译和 headless CLI 封装。v1 已论证 headless 路线做不到 OpenAI 语义的 tool_calls，不作为备选；引擎不可用时的兜底方案是 fork 引擎。

---

## 1.3 默认模型：统一端点（v3，2026-10-08，已确认）

回到原设计的核心主张：**一个网关服务所有软件，dsh 是一等公民**。OpenCode Zen 和 WorkBuddy 的模型，和订阅上游一样从 dsh-model 的统一端点 `127.0.0.1:8317/v1` 出去。dsh 接的是这个端点，你的编辑器、脚本也用同一个地址、同一套模型。

v2.1 的做法（在 dsh 里启用内置 opencode 路由，装第三方 dsh-workbuddy-connect 插件）只服务 dsh，违背"跨软件通用"，**作废**。已经那样装过的，setup 会迁移：移除 dsh-model 自己装的插件和 opencode 路由，改走统一端点。用户自己装的不动。

| 来源 | 实现 | 挂到引擎的方式 |
|---|---|---|
| 订阅（Codex 等） | CLIProxyAPI 原生 OAuth（不变） | 引擎内置 |
| OpenCode Zen | 用户的 Zen API key | 引擎的 `openai-compatibility` 上游：`base-url: https://opencode.ai/zen/v1`，`prefix: opencode`，走 `requests.proxy-url` |
| WorkBuddy / WorkBuddy AI | **dsh-model 自己的常驻组件 bridge**（Node）：读 WorkBuddy App 的登录态，对内提供 OpenAI 兼容接口 | 引擎的 `openai-compatibility` 上游：`base-url: http://127.0.0.1:<bridge 端口>/v1`，`prefix: workbuddy`（国际版为 `workbuddy-ai`），用 bridge 的内部密钥鉴权 |

模型 id 带前缀，比如 `opencode/big-pickle`、`workbuddy/glm-5.3`，避免和订阅模型重名。dsh 里只有一个 provider：`dsh-model`，它的模型清单由 `models sync` 写入。

### 1.3.1 WorkBuddy bridge

WorkBuddy 不是标准 API，是桌面 App 的私有接口。对照 dsh-workbuddy-connect 0.7.1（MIT）源码确认了下面这些事实：

- **凭据**：macOS 上是 `~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info`（国际版另有路径）。从 WorkBuddy 5.6 起，`accessToken` / `refreshToken` **加密存储**。
  - 解密需要先**以 `ELECTRON_RUN_AS_NODE=1` 运行 WorkBuddy 自己的 Electron 二进制**，经它的私有绑定 `workbuddyStorage` 取出 `atRestSecretKey`；
  - 再用 `sha256(secret)` 作 AES-256-GCM 的密钥，AAD 照搬 App 的 `buildAuthenticatedContextAad`。
- **请求**：发到 `{base}/v2/chat/completions`（OpenAI 形态），必须带官方客户端那套请求头（`X-IDE-Type: WorkBuddy`、`X-IDE-Version`、按 App 版本拼的 User-Agent、`X-User-Id` / `X-Enterprise-Id` / `X-Domain`，或对应的 `X-No-*`）。
- **刷新**：`/v2/plugin/auth/token/refresh`，带 `X-Refresh-Token`。刷新结果**只存 dsh-model 自己的副本**，**从不改写** App 的凭据文件。
- **模型目录**：`/v3/config`，目录内容随 User-Agent 区分。

bridge 的职责只有一件：把"WorkBuddy 私有接口 + App 登录态"变成本机 OpenAI 兼容接口。
- 只绑 `127.0.0.1`，要求内部密钥；
- 支持流式输出和工具调用透传，上游中断时补发 `[DONE]`；
- 401/402/429 按类别映射；
- 发现会话失效时提示"请在 WorkBuddy App 里重新登录"；
- 目录变化时由 dsh-model 重写引擎配置（引擎热重载），再同步到 dsh。

**代码来源（已定）**：凭据解密、请求头身份、刷新这三块是 dsh-workbuddy-connect 逆向出来的协议细节。方案是**按 MIT 协议移植**这部分到 `src/bridge/workbuddy/`，保留版权声明并锁定来源 commit；bridge 的服务端、生命周期、目录同步、接线都由我们自己写。另一个选项是不看它、完全重写，但结果只会一样，还更容易出错。

**限制与风险**：
- **Mac**：读 WorkBuddy / WorkBuddy AI 桌面 App 的登录态（已实现）；也可以用下面的 `workbuddy login`。
- **任何平台，含 Linux / VPS：`dsh-model workbuddy login [cn|ai]`**（v0.4.0）。dsh-model 自己走 WorkBuddy 内置 CLI 的 `cli-external-link` 登录流程，所以服务器上不需要 App，也不需要 CodeBuddy CLI。2026-10-09 对照真实服务端确认的细节：
  - `POST {base}/v2/plugin/auth/state?platform=<p>`，带 `X-No-Authorization/User-Id/Enterprise-Id/Department-Info: true`，返回 `{code:0,data:{state,authUrl}}`。国内版是 `https://www.workbuddy.cn` + `workbuddy`，国际版是 `https://www.workbuddy.ai` + `workbuddy-ai`（取自 App 内置 CLI 的 product.json）。
  - 用户在**任意设备**的浏览器打开 `authUrl` 授权，没有本地回调。
  - 轮询 `GET /v2/plugin/auth/token?state=`：授权前返回 `code 11217 "login ing..."`，授权后 `data` 里是令牌。
  - 再调 `GET /v2/plugin/login/account?state=`（带 Bearer）拿 uid、企业、昵称，这几项决定请求头。
  - 令牌按移植凭据库的自有副本格式写入 `$DSH_MODEL_HOME/workbuddy/<ownFilename>`（0600，vps 模式下归 dsh 用户）。bridge 直接使用；刷新照旧走移植的逻辑。
  - 非 macOS 平台上 bridge 不读桌面凭据：CodeBuddy CLI 在 Linux 上也是加密存储，密钥来源未知，而有了自己的登录也就不需要它。
  - 网络请求用 curl，认 `-x` 代理；国内版域名强制直连。
- 注意：npm 上的 `@workbuddy/cli` 与腾讯 WorkBuddy **无关**。它对接 `*.workbuddy.com` 租户的 OAuth2 client_credentials，同名而已。
- 会读取并解密另一个 App 的登录凭据，并以它的客户端身份发请求：这是在绕开 WorkBuddy 自己的凭据保护，可能违反其服务条款，账号存在风险。
- WorkBuddy 改了加密方式、AAD 或请求头校验，bridge 就会失效，需要跟进。
- **默认启用**（已定）：setup 检测到 App 就启用，第一次启用时打印一次风险说明，不需要 `--accept-risk`。

### 1.3.2 OpenCode Zen

- 实测发现：不带 key 和带无效 key，返回的都是 403 `FreeTierError`；`/zen/v1/models` 是公开的，验证不了 key。
- 所以写入前先用这把 key 向一个免费模型发 1 token 请求，**返回 200 才写入**。
- **待你的 key 实测**：有效 key 能否从第三方调用免费档。如果不能，就只有付费模型（需要 Zen 余额）能用。

### 1.3.3 运行形态的变化

- 常驻进程从一个变成两个：引擎（launchd `com.dsh-model.engine`）和 bridge（`com.dsh-model.bridge`，仅在检测到 WorkBuddy App 时注册）。两者都只绑回环地址。
- `setup` 默认安装引擎（OpenCode 也要走引擎）并启动守护进程；WorkBuddy 只签到（§14.18）；安装时不问任何 key，OpenCode Zen 等要 key 的来源已配置过的会刷新，没配置的跳过，需要时在管理页打开。订阅上游照旧用 `login`。
- dsh 插件版 WorkBuddy 的界面能力（积分卡片、徽章、模型显隐）不再提供，改由 `dsh-model status` 显示账号和积分。

## 2. 架构

```
┌──────────────────────────── 本机 ────────────────────────────┐
│                                                              │
│  dsh ─┐                                                      │
│  编辑器┼── Bearer <key> ──> 引擎 127.0.0.1:8317/v1（唯一入口） │
│  脚本 ─┘                     │                               │
│                ┌─────────────┼──────────────────┐            │
│                ▼             ▼                  ▼            │
│        订阅 OAuth       openai-compat       openai-compat     │
│      (Codex/Grok/…)    opencode/*  ──>     workbuddy/*        │
│                        opencode.ai/zen      │                 │
│                                             ▼                 │
│                              bridge 127.0.0.1:<端口>（内部密钥）│
│                              读 WorkBuddy App 登录态 → 私有接口 │
│                                                              │
│  dsh-model CLI（非常驻）：生成引擎配置 · 管理两个服务 ·        │
│    写/还原 dsh 配置 · 登录引导 · 目录同步 · 诊断 · 卸载        │
└──────────────────────────────────────────────────────────────┘
```

关键决策：

1. **对外只有一个入口**：所有模型都经引擎的 `127.0.0.1:8317/v1`，统一用 key 鉴权。bridge 不对外，只接受引擎带内部密钥的请求。
2. **引擎和 bridge 只绑 `127.0.0.1`，任何场景都不例外**。远程访问通过 SSH 隧道、Tailscale 或 Caddy 进入（见 §7）。
3. **端点强制 API key**。浏览器跨站请求和 DNS rebinding 拿不到 key，自然失败（见 §5）。

---

## 3. 上游

只接入锁定版本引擎支持登录的 **OAuth 订阅类**上游。每个上游最多一个账号。账号数量由 dsh-model 自己保证：引擎对同一上游的多份凭据会轮询使用。

| 上游 | 引擎登录参数 | 登录方式 | 默认 |
|---|---|---|---|
| codex（ChatGPT 订阅） | `-codex-login` / `-codex-device-login` | 回调端口 1455，或 device-code | 可直接 `login` |
| kimi | `-kimi-login` | device-code | 可直接 `login` |
| xai（Grok） | `-xai-login` | device-code | 可直接 `login` |
| meta（Muse） | `-meta-login` | device-code | 可直接 `login` |
| claude（Pro/Max 订阅） | `-claude-login` | 回调端口 54545 | **需加 `--accept-risk`**：Anthropic 条款限定订阅凭据只能在官方客户端使用 |
| antigravity | `-antigravity-login` | 回调端口 51121 | **需加 `--accept-risk`** |

引擎**不支持** Gemini、Qwen、iFlow 的 OAuth 登录。这几家走官方 API key 的话，dsh 自带支持，dsh-model 不处理。

回调式登录在 15 秒后可以从 stdin 粘贴回调 URL，所以在 VPS 上即使不开 SSH 隧道也能完成登录。

---

## 4. 本地状态

所有状态集中放在一个数据目录里，目录权限 `0700`。位置跟着 DSH 走（§14.58）：`$DSH_MODEL_HOME` 明说的优先；否则是 `<DSH 的数据目录>/dsh-model`（DSH 的数据目录 = `DSH_HOME`，或从插件所在位置 `<DSH 数据目录>/profiles/<p>/node_modules/dsh-model` 认出来，默认 `~/.dsh`）。0.39.0 之前在 `~/.dsh-model/`，setup / repair 时自动搬过来。dsh-vps 上仍是 `/home/dsh/.dsh-model/`。

```
<数据目录>/
├── config.json              # dsh-model 自身配置（§4.1）
├── state.json               # 安装记录：服务管理器、端口、引擎版本、dsh 接线位置、生成过的文件清单
├── engine/
│   ├── versions/<ver>/cli-proxy-api
│   └── current -> versions/<ver>     # 升级和回滚只切这个软链
├── engine.yaml              # 由 config.json 生成，禁止手改（文件头写注释说明）
├── auth/                    # 引擎的 auth-dir（OAuth 凭据），0700，文件 0600
├── keys.json                # 客户端 key，0600（§5）
├── backups/                 # dsh 配置原件备份，按时间戳存放
├── logs/engine.log
└── .lock                    # dsh-model 命令的互斥锁，防止两个 setup 并发
```

`state.json` 是卸载和 repair 的唯一依据：**所有写到 home 之外的文件（plist/unit、dsh 配置块、Caddy 片段）都要登记在这里**，卸载时按清单逆序处理。

### 4.1 config.json

```jsonc
{
  "port": 8317,                       // 被占用时 setup 自动顺延并写回
  "engine": { "version": "x.y.z" },   // 锁定版本，只有 engine upgrade 会改
  "upstreams": {
    "codex":  { "enabled": true },
    "claude": { "enabled": false, "riskAcceptedAt": null }
  },
  "dsh": { "home": null, "providerId": "dsh-model" },  // null = 自动探测
  "remote": { "mode": "off" }         // off | ssh | tailscale | caddy
}
```

### 4.2 生成的 engine.yaml（v8 格式）

```yaml
# GENERATED BY dsh-model — DO NOT EDIT. Run `dsh-model setup` to regenerate.
config-version: 8
server: { host: "127.0.0.1", port: 8317 }
management: { allow-remote: false, secret-key: "", disable-control-panel: true }  # secret 留空 = 管理 API 关闭（404）
access: { api-keys: [<key-dsh>, <key-laptop>] }   # = keys.json 中所有未吊销的 key；为空时生成失败（空列表 = 引擎不鉴权）
oauth: { auth-dir: <home>/auth }
routing: { strategy: fill-first }
observability: { logs: { logging-to-file: true, logs-max-total-size-mb: 50, request-log: false } }
```

生成时先写临时文件，再原子 rename。引擎通过 fsnotify 热重载，改 key 不需要重启；只有改端口时才执行 `service restart`。

---

## 5. 鉴权

- `setup` 生成第一个 key `dsh`：32 字节随机数，base64url 编码，加 `dshm_` 前缀，存进 `keys.json`。
- 本人其他设备或工具各自领一个 key：`dsh-model key add <name>`；用 `key list` 查看，用 `key revoke <name>` 吊销，吊销后重新生成 engine.yaml。
- `key rotate dsh`：轮换 dsh 用的那把 key，同时改写 dsh 配置。
- **localhost 也不例外**：本机任何网页、任何进程没有 key 都调不了。
- 日志和 `status` 输出里的 key 只显示前缀加后 4 位。

---

## 6. dsh 接线（connect-dsh / disconnect-dsh）

### 6.1 写入内容

dsh 的 patch 条目的 `config` 是**整块替换**，provider 里也**没有内联 apiKey 字段**，运行时也**不会拉取模型列表**。因此要写两处：

```yaml
# $DSH_HOME/profiles/<desktop|web>/cordis.patch.yml —— 合并进已有的 llm-pi-ai 条目（不存在就新建），只占 providers.dsh-model 这一个键
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      dsh-model:
        displayName: dsh-model
        apiKeyEnv: DSH_MODEL_API_KEY       # 这里写的是引用名，不是 key 本身
        api: openai-completions
        baseURL: http://127.0.0.1:8317/v1
        models: [{ id: gpt-5, name: gpt-5 }, ...]   # 取 /v1/models 的快照；结果为空时整块 provider 不写（dsh 不接受空 models）
```

```yaml
# $DSH_HOME/.credentials.yaml（0600）
refs:
  DSH_MODEL_API_KEY: dshm_...
```

识别靠 provider 键 `dsh-model`，不靠注释标记，因为 Web UI 保存时可能会丢掉 config 里的注释。`login`/`logout` 之后会自动执行 `models sync` 刷新快照。

### 6.2 写入流程

1. 探测 `DSH_HOME`（环境变量 → 常见路径 → `config.json.dsh.home`），读取 dsh 版本，不在兼容区间就拒绝写入并提示 `--force`；
2. 原件备份到 `backups/<ts>/`，并在 `state.json` 记录原件的 sha256；
3. 已有 `providers.dsh-model` 就原地替换（保证幂等）；`llm-pi-ai` 条目不存在就新建，并记下 `createdLlmEntry`；credentials 里的 ref 已存在、但值不是我们的 key 时拒绝写入；patch 文件不存在、但有 `.bak-*` 文件（说明 dsh 处于崩溃恢复中）时也拒绝写入；
4. 写临时文件再原子 rename；
5. `--dry-run` 只打印 diff，不落盘。

### 6.3 还原流程

- 当前文件哈希 == 写入后记录的哈希：直接恢复备份原件（逐字节还原）；
- 不一致（用户在此期间改过）：只删除 `providers.dsh-model`，如果 `llm-pi-ai` 条目是我们新建的且已经空了，就删掉整个条目；patch 删空后写入 `[]`（空文件会让 dsh 启动失败）；credentials 只删除我们写的 ref。最后提示用户。

---

## 7. VPS 与远程访问

### 7.1 与 dsh-vps 同机（主场景）

```
浏览器 ─HTTPS─> Caddy ─> dsh-gate ─> dsh (127.0.0.1:3080) ─> 引擎 (127.0.0.1:8317)
```

dsh 走本机回环，引擎不暴露任何端口。dsh-vps 已经负责浏览器侧的 TLS 和登录，dsh-model 什么都不用加。

### 7.2 本人其他设备访问引擎：`dsh-model remote enable --via <mode>`

| 模式 | 做法 | 推荐度 |
|---|---|---|
| `ssh`（默认） | 不改服务端，只打印客户端要执行的 `ssh -N -L 8317:127.0.0.1:8317 <vps>` 和对应的 baseURL | 首选，零暴露 |
| `tailscale` | 用 `tailscale serve` 把 tailnet 内的 HTTPS 转到 127.0.0.1:8317，引擎仍然只绑回环 | 多设备常连时用 |
| `caddy` | 往 dsh-vps 的 Caddy 里加一个子域名片段（`dsh-model.<domain>` → 127.0.0.1:8317），复用它的 TLS，片段登记到 `state.json` | 只在前两种不可行时用 |

- 每台设备一把 key（`key add laptop`），设备丢了就 `key revoke`；
- `remote disable` 按 `state.json` 删掉生成过的片段，并 reload Caddy。

### 7.3 VPS 上登录（无浏览器）

- 支持 device-code 的上游：直接在 SSH 里完成；
- 只支持本地回调的上游：`dsh-model login <id>` 检测到没有 GUI 时，打印两条命令：本地终端执行的 `ssh -N -L <callbackPort>:127.0.0.1:<callbackPort> <vps>`，以及要在本地浏览器打开的授权 URL。回调经隧道落到 VPS 上的引擎；
- 也可以手动粘贴回调 URL：引擎等待 15 秒后会在 stdin 提示，用户在本地浏览器授权后，把跳转到的地址粘贴进来即可。
- 提示：账号的登录和日常使用尽量走同一个网络出口，避免频繁变换触发上游风控。

---

## 8. 引擎分发与升级

引擎优先随 npm 一起装（国内免代理），装不到再从 GitHub Release 下载：

- 仓库内维护 `engine-manifest.json`：`{ version, assets: { "darwin-aarch64": { url, sha256 }, "linux-amd64": {...}, ... } }`（键是上游发布包的 os-arch 命名）；
- **分平台 npm 包（2026-11-02 加，解决国内装不了）**：引擎按平台拆成 `dsh-model-engine-<process.platform>-<process.arch>`（darwin-arm64、linux-x64、win32-x64…），包里就是解压好的二进制，package.json 带 `os`/`cpu`（npm 只装当前平台那一个）、`engineVersion`、`engineSha256`。dsh-model 把这 6 个包列为 **optionalDependencies**，钉在引擎版本（当前 8.1.38，不是 dsh-model 的版本）。
  - 插件市场装 dsh-model 走 npm，npm 国内有镜像，引擎就跟着下来了，`setup` 不碰 GitHub；
  - `installVersion` 先用 `localEngineBinary()`（`createRequire` 从本包解析平台包）找到二进制，校验 `engineSha256` 后拷进 `engine/versions/<ver>/`；找不到（没发布 / 老环境 / 设了 `DSH_MODEL_ENGINE_ARCHIVE`）才回退下载；
  - optionalDependencies 装不上不报错（npm 容忍），自然回退，所以可以只发常用平台，其余照旧下载；
  - 包的版本 = 引擎版本，引擎很少换，平时发 dsh-model 不用重发这些包；换引擎时跑 `scripts/build-engine-packages.mjs`（按 manifest 下载、校验、裁出二进制）再 `scripts/publish-engine-packages.sh` 逐个发布。
- CLIProxyAPI 模型目录随包携带为 `engine-model-catalog.json`，由 `scripts/update-engine-model-catalog.mjs` 从 `router-for-me/models` 同步并补充暂未合入上游的模型。引擎配置通过 `models.catalog` 指向这份完整快照；目录变更需要随 dsh-model 发布。
- 下载路径：**sha256 校验（对 manifest），不匹配直接失败** → 解压到 `engine/versions/<ver>/` → 切换 `current`；
- **不使用 npm postinstall**，`npm i -g` 只装 dsh-model 和当前平台的引擎包；
- 检测到本机已有 CLIProxyAPI 实例占用端口时，不复用也不接管，端口顺延并提示；
- `dsh-model engine upgrade [<ver>]`：显式升级，先在临时端口启动新版本跑一遍 `doctor --e2e`，通过后才切换 `current`；`engine rollback` 切回上一个版本。不做自动升级。
- 需要改引擎时，fork 到 `AIcivilization/CLIProxyAPI`，manifest 指向 fork 的 release，其余流程不变。
- 引擎是 MIT 协议，manifest 和 README 注明来源。

---

## 9. 系统服务

| 模式 | 机制 | 文件 |
|---|---|---|
| local / macOS | launchd 用户 agent，`KeepAlive` | `~/Library/LaunchAgents/com.dsh-model.engine.plist` |
| local / Linux 有用户级 systemd | systemd user unit + linger | `~/.config/systemd/user/dsh-model-engine.service` |
| local / Linux 无用户级 systemd | 独立进程，插件启动时及每 2 分钟巡检 | `<home>/services/{engine,bridge}.pid` |
| vps（检测到 `/opt/dsh-vps`） | systemd 系统 unit，`User=dsh` | `/etc/systemd/system/dsh-model-engine.service` |

- 服务执行 `engine/current/cli-proxy-api -config <绝对路径>/engine.yaml`。必须写绝对路径，因为引擎默认读工作目录下的配置。
- vps 模式要 `sudo dsh-model setup`：注册系统服务和修改 Caddy 都需要 root。引擎以 dsh 用户身份运行，home 在 `/home/dsh/.dsh-model`，dsh-model 写出的文件全部 chown 为 dsh:dsh。
- Linux 本机用 `systemctl --user is-system-running` 探测用户管理器。`degraded` 仍走 systemd 并检查 linger。没有命令、用户总线不可用或返回 `offline` 时，setup、repair 和插件共用独立进程管理器（[#13](https://github.com/AIcivilization/dsh-model/issues/13)）。
- 插件从 `engine.yaml` 和 `bridge.json` 读取端口，分别检查引擎 `/healthz` 和带鉴权的 bridge `/status`。缺失时持锁复查，跳过手动停服、已卸载或端口冲突的服务。停进程前用 `/proc/<pid>/environ` 核对启动时生成的随机标识，防止误停复用 PID 的其他程序。
- `DSH_MODEL_SERVICE=none` 下独立 CLI 跳过服务安装，Linux 插件及它启动的安装任务直接管理子进程。设置 `DSH_MODEL_NO_AUTO_SETUP=1` 可关闭插件自动安装、升级和巡检。
- 命令：`service install|start|stop|restart|status|uninstall`。`status` 会比对 `state.json` 和服务实际状态，不一致时建议执行 `dsh-model repair`。

## 9.1 界面语言（中英双语）

dsh-model 的所有输出都提供中英两份文案，包括提示、报错、`status`/`doctor` 表格、风险说明和生成文件里的注释。

- 写法：`L('中文', 'English')`，两种文字写在一起，与 dsh-vps 的 i18n 用法一致；
- 语言选择优先级：`--lang zh|en` > 环境变量 `DSH_MODEL_LANG` > `LC_ALL`/`LC_MESSAGES`/`LANG` > `Intl` 区域设置 > 默认 `zh`；
- `--json` 输出里的字段名和错误码（`code`）是语言无关的稳定值，只有 `message` 跟随语言；
- 文档提供中文版和英文版：`README.md` + `README.en.md`。

---

## 10. 命令

| 命令 | 作用 |
|---|---|
| `setup` | 下载校验引擎 → 生成 key 和 engine.yaml → 注册并启动服务 → connect-dsh → 跑一遍 doctor。可重复执行（幂等） |
| `login <upstream> [--accept-risk]` | 引导登录；之后自动 `connect-dsh --refresh` |
| `logout <upstream>` | 删除 `auth/` 里该上游的凭据 |
| `connect-dsh [--dry-run] [--refresh]` / `disconnect-dsh` | §6 |
| `key add|list|revoke|rotate` | §5 |
| `remote enable --via ssh|tailscale|caddy` / `remote disable` | §7 |
| `engine upgrade|rollback|version` | §8 |
| `service ...` / `repair` | §9 |
| `status` | 引擎版本和运行状态、端口、已登录上游、可用模型数、dsh 接线状态、远程模式 |
| `doctor [--e2e] [--json]` | 静态检查（权限、端口、服务、dsh 配置哈希）；`--e2e` 对每个模型发一条最小请求，测流式输出和一次 tool_call |
| `uninstall [--keep-auth]` | 按 `state.json` 逆序执行：remote disable → disconnect-dsh → service uninstall → 删除 home。`auth/` 删除前二次确认 |

---

## 11. 技术选型与目录

- TypeScript，Node ≥ 20（用 `fetch` 和 `util.parseArgs`，不引入 CLI 框架）；
- 运行时依赖只有 `yaml`（读写 dsh 配置和 engine.yaml，需要能保留注释）；
- 测试用 Vitest：dsh 配置读写和还原的 fixture 测试是重点；另有引擎契约测试（锁定版本，跑真实二进制，不访问上游，只测 401、`/v1/models` 和配置热重载）。

```
dsh-model/
├── bin/dsh-model.js
├── engine-manifest.json
├── src/
│   ├── cli.ts                # 参数解析与分发
│   ├── commands/             # setup, login, connect, key, remote, engine, service, status, doctor, uninstall
│   ├── engine/               # 下载校验、版本切换、engine.yaml 生成、进程探测
│   ├── dsh/                  # DSH_HOME 探测、版本校验、managed block 读写、备份还原
│   ├── service/              # launchd.ts, systemd.ts
│   ├── remote/               # ssh.ts, tailscale.ts, caddy.ts
│   ├── upstreams.ts          # §3 映射表
│   ├── keys.ts
│   ├── state.ts              # state.json + .lock
│   └── util/                 # atomicWrite, sha256, redact, paths
└── tests/
    ├── fixtures/dsh/         # 各种 dsh 配置样本（空的、已有其他 provider、用户改过的）
    └── engine-contract/
```

---

## 12. 路线图

| 阶段 | 周期 | 内容 | 完成标准 |
|---|---|---|---|
| **M0 实测** | 已完成 | 见 M0-findings.md | — |
| **M1 本机** | 1 周 | setup / login / connect-dsh / key / service / status / doctor / uninstall（macOS） | G1、G2、G3、G5 |
| **M2 VPS** | 1 周 | Linux systemd、无 GUI 登录、remote 三种模式、engine upgrade/rollback | G4；完整走一遍 setup → uninstall，确认 VPS 上不留痕 |

---

### 14.58 数据跟着 DSH 走；导出 / 导入配置（0.39.0，issue #7）

用户（issue #7）：插件往 `C:\Users\<用户>\.dsh-model` 写了 70 MB，便携版 DSH 拷到 U 盘带不走，重装系统 C 盘一格式化就没了；建议装到 DSH 所在目录，并加「导出数据、导入数据」。作者：「无论是否便携版，数据跟着 DSH 走才对。同时增加导出 / 导入配置，就完美解决老数据留存问题。」

- **数据目录**（`src/home.ts`，插件宿主端直接引用 `dist/home.js`，两边规则一样）：`DSH_MODEL_HOME` > `<DSH 数据目录>/dsh-model`。DSH 数据目录 = `DSH_HOME` > 从本包位置认出（`…/profiles/<p>/node_modules/dsh-model`，pnpm 的真实路径 `…/node_modules/.pnpm/x@v/node_modules/x` 也认得出）> `~/.dsh`。便携版 DSH 把 profiles 放在自己目录里，所以不用用户设任何东西，整个 DSH 拷走数据就跟着走。和 dsh-pick、dsh-market 等插件放在 `~/.dsh/<插件名>` 的做法一致。
- **老数据搬家**（`src/home-move.ts`）：老位置 `~/.dsh-model` 还在、新位置没有时，先照旧用老位置（命令行、插件、守护进程都能找到），setup / repair 开头搬：停引擎和 bridge（Windows 上运行中的程序占着文件）→ 同盘 rename，跨盘（便携版在 D 盘）复制再删 → state.json 里指向老目录的路径改掉 → Windows 的 `engine/current` 目录联接是绝对路径，重新指 →「卸载过」标记跟着走。之后 setup / repair 照常按新路径重装服务。搬不动就留在老位置继续用，下次再试。插件加载后发现还在老位置，会在后台跑一次 repair（不用等版本升级触发）。
- **dsh-vps 不变**：仍是 `/home/dsh/.dsh-model`，root 的管理小服务认这个路径，服务器也没有 C 盘问题。
- **AppData\Local\pnpm-cache / pnpm-state** 是 DSH 插件市场自带的 pnpm 写的，装任何插件都有，不归 dsh-model 管。
- **换一台机器**：便携版拷过去后，开机自启（Windows 注册表 Run 键、macOS LaunchAgents）是那台机器上的，要在那台点一次「修复」（页面在服务连不上时会给按钮）。
- **导出 / 导入配置**（`src/commands/backup.ts`，`dsh-model backup export [文件]` / `backup import <文件>`，页面「数据与备份」卡片）：备份 = 数据目录里用户的东西（各家登录、API key、访问 key、签到账号、各项设置、统计），不带引擎程序、日志、临时文件、服务登记、台账 `state.json`、`bridge.json`、`engine.yaml`、`mgmt.json`。里面有凭据，整份加密：gzip 后 AES-256-GCM，密钥由用户设的密码（至少 6 位）经 scrypt 派生，文件头 `DSHMBAK1`，扩展名 `.dshm-backup`。密码走环境变量 `DSH_MODEL_BACKUP_PASSWORD` 或终端里提示输入，不进命令行参数。导入：先把这台现在的数据另存到 `backups/before-import-<时间>/`，再覆盖；`config.json` 里属于这台机器的（端口、引擎版本、对外访问、代理、bridge、dsh profile）保留这台的；只写数据目录里面的相对路径。装好了的接着 repair（服务重启、重新接进 dsh），没装的提示先 setup。页面导入走和一键安装同一个进度。
- **卸载时「备份登录凭据」** 放在数据目录旁边（原来是主目录）。
- **页面最下面「✦ 本插件作者的其他作品」**：一行，点开是卡片，写法照 dsh-pick 的「作者的其他作品」，列表把 dsh-model 换成 dsh-pick。只放 GitHub / npm 链接，不请求任何接口。

## 13. 风险

| 风险 | 对策 |
|---|---|
| 订阅凭据在官方客户端之外使用，可能违反服务条款，有封号风险（Claude 最明显） | 仅限自用；Claude 默认关闭，需要 `--accept-risk`；不做多账号、不做配额规避；README 写明 |
| 引擎配置格式或行为变化 | 锁定版本加 sha256；升级前先跑 e2e；引擎配置只由 dsh-model 生成 |
| dsh 配置格式变化（预览期） | 校验版本区间；managed block 加哈希还原；fixture 测试 |
| 引擎项目停更或改协议 | fork 兜底（§8） |
| 本机凭据泄漏 | home 目录 0700、auth 和 keys 文件 0600；日志脱敏；凭据只以加密形式导出（签到账号复制 §14.20 要提取码，配置备份 §14.58 要用户设的密码） |

---

## 14. dsh 插件页（v0.6 计划，待确认）

用户要的只有两块，其余配置一律用默认值，不暴露给用户：

1. **来源开关**：列出可以接入的大模型 CLI 或 IDE，每个一个开关。打开就接入，还没登录就弹出登录；关闭就断开，模型从 dsh 消失，但登录保留，下次打开不用重新登录。
2. **本产品的 key**：OpenAI 格式。每把 key 显示状态：速度、稳定程度、最近错误。

界面做成 **dsh 插件页**，在 dsh「设置」里加一个「dsh-model」分区，写法照搬 dsh-vps-manager 的 `settings.section`。本机和 VPS 都在 dsh 里操作。

### 14.1 架构

```
浏览器（dsh 页面）──> dsh 插件宿主端 /api-dsh-model/*（在 dsh 自己的鉴权之后）
                         │  带控制密钥
                         ▼
                 dsh-model 守护进程（现在的 bridge 扩展而来，127.0.0.1）
                  ├─ 来源开关 / 登录：调引擎管理接口（OAuth）或自己的 WorkBuddy 登录
                  ├─ key 增删、统计：轮询引擎用量队列并累计
                  └─ 改写 engine.yaml（引擎热重载）与 dsh 的 provider（dsh 热加载）
                         │
                         ▼
                 引擎 127.0.0.1:8317/v1（统一端点，不变）
```

- 守护进程用的是 bridge 现有的常驻服务。所有操作都不需要 root：引擎配置和 dsh 配置在 VPS 模式下都归 dsh 用户，引擎也会热重载。
- 守护进程保管长期控制密钥和管理密钥。管理员在原生面板中可以查看客户端和上游 API key。
- 命令行（`dsh-model ...`）保留，能做的事情和页面一样。

### 14.2 来源与登录方式（服务器上不装任何 CLI）

| 来源 | 登录方式 | 用户要做的 |
|---|---|---|
| WorkBuddy / WorkBuddy AI | 自己的登录流程：链接 + 轮询（已实现） | 打开链接，授权 |
| Kimi、Grok（xAI）、Muse（Meta） | 引擎管理接口 `oauth/auth-url` 返回链接和 `user_code`，轮询 `oauth/status` | 打开链接，输码，授权 |
| Codex | 管理接口只给回调式，所以改由守护进程运行引擎自带的 `-codex-device-login -no-browser`，解析它打印的网址和码，进程退出 0 即登录成功 | 打开链接，输码，授权（不经过 127.0.0.1） |
| Claude、Antigravity、Devin | 同上，但授权后浏览器会跳到一个本机回调地址（`localhost:54545`、`localhost:51121`、`127.0.0.1:8317`）。这个地址登记在服务商那边，换成网址会被拒，这几家也没有 device code | 把那个打不开的地址带回页面（「从剪贴板粘贴」一键提交），由 `POST oauth/callback` 提交 |
| OpenCode Zen | 只能用 key | 粘贴 key，写入前实测 |

开关的含义：
- **打开**：已登录的话，启用凭据（引擎 `credentials/status`），WorkBuddy 让 bridge 服务这个产品，OpenCode 恢复它的 key；没登录就进入登录流程。
- **关闭**：只停用，不删登录。另有单独的「退出登录」按钮。
- 每家上游只登录一个账号，重新登录会替换旧账号。

### 14.3 key 状态

- 引擎打开用量统计（`usage-statistics-enabled`）。守护进程每 5 秒从管理接口取一次用量记录（引擎只保留 60 秒），按**客户端 key**、**来源**、**模型**累计，存到 `stats.json`，保留 1 小时和 24 小时两个统计窗口。
- 每把 key 显示：请求数、成功率、平均延迟、输出速度（output_tokens / 延迟）、最后使用时间、最近一次错误。
- 每个来源和模型显示：成功率、平均延迟、输出速度，方便挑模型。

### 14.4 安全上的变化

- **引擎管理接口改为打开**：只监听本机，`allow-remote: false`，引擎自带的常驻网页入口保持关闭。管理密钥是 32 字节随机值，存在 `$DSH_MODEL_HOME`（权限 0600），只有守护进程使用。原先的"管理接口完全关闭"作废。
- 守护进程的控制接口也只监听本机，并且要求控制密钥。插件宿主端只在 dsh 自己的鉴权之后转发请求：VPS 上 dsh 在 dsh-gate 登录之后，本机 Desktop 本来就是本人。

#### 从高级设置打开 CLIProxyAPI（0.39.14）

插件只转发开启和结束会话两个操作。守护进程在独立的 127.0.0.1 临时端口提供随包分发的官方管理页，校验 Host、Origin 和 30 分钟临时口令。代理在服务端替换管理鉴权。仪表盘的 `GET /v1/models` 沿用客户端 key。关掉会话或停止守护进程后，临时端口关闭。

管理页和 dsh-model 使用同一份 `engine.yaml`。写入配置时与 CLI 共用锁，保留用户设置。上次生成的字段、来源和模型指纹记在 `engine/managed-config.json`，按来源名和模型别名合并。面板保存后守护进程从引擎读取可用模型，更新 dsh 的 provider。启用过面板的实例每 15 秒复查一次，处理延迟完成的登录和热重载。

### 14.5 分发

dsh-model 这个包同时声明成 dsh bundle（`dsh.bundle.patch` + `./client` 导出），可以在 dsh 插件页通过 GitHub 链接安装，也可以执行 `dsh-model setup` 自动装进 dsh。命令行和插件是同一个包。

### 14.6 订阅用量（每个来源一行）

**放在哪**：放在「来源开关」列表里每个来源的那一行。行头是开关、来源名、账号、套餐；已登录且已打开的来源，下面展开显示用量：

```
[●] Codex        you@mail.com   Plus
    5 小时窗口 ███████░░░ 68%  · 2 小时 13 分后重置
    每周窗口   ███░░░░░░░ 31%  · 4 天后重置
[●] WorkBuddy    莫名            剩余 1,234 积分 · 本期 6 天后重置
[ ] Claude       未登录          [登录]
```

开关、账号和额度在同一处，一眼就能决定今天用哪家。key 的速度和稳定性单独放在「API key」区块（§14.3），两者不混在一起。

**怎么取**：参考 steipete 的 **CodexBar**（MIT，22k★，"Every AI coding limit, in your menu bar"），它用已有的登录凭据去调各家自己的额度接口。我们的情况更直接：引擎的 auth 目录和 bridge 的自有副本里本来就存着各来源的 OAuth 令牌，守护进程拿它们**主动查询**，每 5 分钟一次，打开页面时也会立即刷新一次。不必等到真有请求经过才知道额度。引擎自带的被动额度观测（只覆盖 claude / codex / devin，信息来自响应头）作为补充。

| 来源 | 额度接口（来自 CodexBar 文档） | 用现有令牌 | 显示内容 |
|---|---|---|---|
| Codex | `GET chatgpt.com/backend-api/wham/usage` | ✓ 引擎的 Codex 令牌 | 5 小时 / 每周窗口百分比、重置时间、credits |
| Claude | `GET api.anthropic.com/api/oauth/usage` | ✓ 引擎的 Claude 令牌 | 5 小时 / 每周窗口百分比 |
| Kimi | `GET api.kimi.com/coding/v1/usages` | 待实测 | 每周额度 + 5 小时限额 |
| Grok | `cli-chat-proxy.grok.com/v1/billing?format=credits` | 待实测 | credits |
| Antigravity | `POST cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels` | 待实测 | 按模型的额度 |
| Devin | `GET app.devin.ai/api/<org>/billing/quota/usage` | 待实测 | 每日 / 每周额度 |
| WorkBuddy / WorkBuddy AI | 移植来的 `fetchCredits` | ✓ | 剩余积分、本期重置时间 |
| OpenCode Zen | 只有浏览器 cookie 能查，API key 查不了 | ✗ | 显示"暂不支持" |
| Muse（Meta） | CodexBar 也不支持 | ✗ | 显示"暂不支持" |

每一家的请求头和返回字段，照 CodexBar 对应的 `docs/<provider>.md` 和源码实现，代码里注明来源。查询失败时只在那一行显示"用量暂不可用"，不影响开关和模型。

### 14.7 费用标签（2026-10 核实）

dsh-model 只是转接口，不产出额度：一个来源能不能用，取决于你在那家有没有可用的套餐。管理页每个来源名后面标「免费 / 免费·额度少 / 需付费」，未登录时下面一行写明要什么、附开通链接；`dsh-model sources` 同样多一列「费用」。数据写在 `src/sources.ts` 的 `pricing`。

| 来源 | 标签 | 说明 |
|---|---|---|
| WorkBuddy / WorkBuddy AI | 免费 | 账号自带免费积分 |
| Devin | 需付费 | 需要 Pro（$20/月）；免费档实测调用返回 403 insufficient_quota |
| Antigravity | 免费·额度少 | Google 账号有免费额度（高风险，默认隐藏） |
| OpenCode Zen | 需付费 | 充值拿 key 按量计费；免费模型实测只能在 OpenCode 软件里用（API 返回 FreeTierError） |
| Codex | 需付费 | ChatGPT Plus / Pro |
| Kimi | 需付费 | Kimi Code 套餐；普通账号实测 403 |
| Grok | 需付费 | SuperGrok / X Premium+ |
| Muse | 需付费 | Muse Code 套餐（$5/月起） |
| Claude | 需付费 | Pro / Max（高风险，默认隐藏） |

查不了用量的引擎来源（Devin、Muse、Antigravity）登录成功或重新打开时，守护进程经引擎发一条 `max_tokens: 1` 的请求实测（之后每 6 小时一次）：被拒（402/403、insufficient_quota、payment_required）就标为"没有可用订阅"，dsh 里隐藏它的模型，页面给出开通链接；网络或限流失败不下结论。

### 14.8 dsh 里显示哪些模型

统一端点照常提供全部模型；写进 dsh 的只是挑中的那部分，不然几十个选起来太费事。管理页每个已接入的来源有「选模型」，勾选后保存（存在 config.json 的 `dshModels`），「恢复推荐」回到默认。

没勾选过的来源用默认挑选（`src/dsh/pick.ts`）：去掉画图 / 审查 / 自动路由这类非对话模型 → 免费的先放（最多 2 个）→ 各系列（gpt、claude、gemini、grok、kimi、glm、deepseek…）轮流取最新版本，凑满 5 个。勾选过的模型下线了就去掉；全都下线时退回默认，免得整组消失。

### 14.9 页面上的安装、更新、卸载

- **一键安装**：插件就是完整的 dsh-model 包。服务没装时页面给出「一键安装」：宿主端用 dsh 的运行时（桌面版是 Electron，加 `ELECTRON_RUN_AS_NODE=1`）执行包里的 `dsh-model setup --skip-dsh-plugin`。服务文件里也带上这个变量。dsh-vps 上要 root，只给命令。
- **更新**（`dsh-model update`）：npm 全局装的就 `npm install -g`，从页面一键安装的随插件更新 → `dsh plugin add dsh-model@<版本>`（沿用 profile 原来的 pnpm 仓库，否则报 ERR_PNPM_UNEXPECTED_STORE）→ 用新版本执行 `repair` 重写服务。插件换不成只警告，服务照样重装。
- **卸载**：`uninstall --yes --remove-plugin`，连用户自己从市场装的插件也移除。
- **dsh-vps 上**：守护进程以 dsh 用户运行，没有 root。setup（root）装一个 systemd path 单元 `dsh-model-admin.path`：守护进程往 `<home>/admin/request` 写请求单，systemd 以 root 运行 `dsh-model admin-run`。它先删请求单，再只执行 `update` 或 `uninstall` 两件事，其他一律拒绝。卸载时一并移除这个单元。
- 更新和卸载都会重启或移除守护进程本身，所以由守护进程起一个脱离进程组的独立进程来执行（Linux 有用户级 systemd 时用 `systemd-run --user`）。页面轮询 `/self` 显示进度。
- 插件安装改为从 npm 装同一版本（以前用 `link:` 指到 npm 全局目录，VPS 上那个目录归 root，之后从市场装就报 EACCES）。

### 14.10 本机模型（Ollama、LM Studio）

思路来自 dsh-plugin-cli-hub 的 ollama adapter，但不调命令行，直接走它们自带的 OpenAI 兼容接口：Ollama 是 `127.0.0.1:11434/v1`（认 `OLLAMA_HOST`），LM Studio 是 `127.0.0.1:1234/v1`。

- **检测**：守护进程启动时、每 2 分钟、页面打开时各问一次 `/v1/models`（超时 1.5 秒），结果存在 `local-models.json`。在运行就算"已接入"，不用登录；状态变了就同步进 dsh。
- **接入**：作为引擎的 openai-compatibility 上游，前缀 `ollama/`、`lmstudio/`，`proxy-url: direct`。模型名后缀「本地免费」，dsh 里按来源分组。
- **默认挑选**：排除 embedding 模型（bge-、embed、rerank）。
- **开关**：关掉就记进 `disabledSources`；没在运行时打开，会提示去下载和启动。

## 16. Windows

目标是和 Mac 一样：普通用户执行 `dsh-model setup`（或在 dsh 管理页点一键安装），不需要管理员。

| 事情 | Mac / Linux | Windows |
|---|---|---|
| 引擎发布包 | `tar.gz`，系统 `tar -xzf` | `zip`，用 `System32\tar.exe`（Windows 10 1803 起自带的 bsdtar，认 zip；写全路径，免得用到 Git Bash 的 GNU tar）。程序是 `cli-proxy-api.exe` |
| 版本切换 `current` | 相对软链 + rename | 目录联接（junction，不需要管理员），先删旧的再建 |
| 后台服务 | launchd / systemd | 当前用户的 Run 键（`HKCU\…\Run`）登录后启动 `wscript` + 隐藏窗口的 `.vbs`（存成 UTF-16LE，中文路径不乱码）→ `dsh-model service supervise <spec.json>` 用 `windowsHide` 拉起真正的程序，退出了隔几秒重拉（太频繁就拉长到 60 秒）。pid 写在 `services/<label>.pid`，停止用 `taskkill /T /F` |
| 更新 / 卸载任务 | detached 子进程（Linux 有用户级 systemd 时用 systemd-run） | 先起一个只活几毫秒的中转进程，由它拉起任务后退出：任务的父进程不在了，`taskkill /T` 守护进程时不会把它带走。工作目录放在用户主目录 |
| dsh 命令行 | `Resources/runtime/cli/bin/dsh` | `DeepSeek Harness.exe` + `ELECTRON_RUN_AS_NODE=1` 运行 `resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js`（Mac 启动脚本做的就是这件事）；位置依次找：正在运行的桌面版、`%LOCALAPPDATA%\Programs`、Program Files。版本用 `--version` 问它 |
| 系统代理 | `scutil --proxy` | 注册表 `Internet Settings` 的 `ProxyEnable` / `ProxyServer`（Clash 等"系统代理"写在这里），两种写法都认 |
| `.cmd` 程序 | — | `npm.cmd` 等经 `cmd.exe` 调（Node 18.20 / 20.12 起直接 spawn 会 EINVAL），参数统一加引号 |
| 子进程窗口 | — | 一律 `windowsHide` |
| 文件 | rename 覆盖 | rename 遇到 EACCES / EBUSY / EPERM 退避重试（dsh 自己也这么做）；删目录重试（刚结束的进程可能还占着） |
| 权限 | 0600 / 0700 | 没有 Unix 权限位，靠用户目录本身的访问控制；doctor 不查 |

**测试**：GitHub Actions 在 ubuntu / macos / windows 上各跑全部测试。Windows 上另有两个真机测试：真的写 Run 键、隐藏启动、被结束后自动重启、卸载干净；真正的 `setup` 把引擎和守护进程注册成后台服务、能调到守护进程，`uninstall` 后全部清掉。

**还没覆盖的**（要在真的 Windows 电脑上测）：装了 dsh 桌面版时找到它的命令行、装插件；在管理页一键安装（以 Electron 运行）；系统代理检测；Codex 用验证码登录（`.exe`）；杀毒软件拦截。

**已知风险**：微软计划逐步停用 VBScript（Windows 11 24H2 起变成可选组件，计划以后默认关闭）。到时候改用 `conhost.exe --headless` 启动。

### 14.11 自带 API key 的来源

Gemini（Google AI Studio 的 OpenAI 兼容接口 `…/v1beta/openai`）、Groq、OpenRouter、硅基流动、DeepSeek 官方，加上一个「其他 OpenAI 兼容服务」（自己填地址）。做法和 OpenCode 一样：

- key 存 `secrets.json` 的 `apikeys`，由引擎作为 openai-compatibility 上游持有，模型前缀就是来源 id，走出站代理。
- **保存前实测**：带 key 请求一次 `GET /models`，拿到列表才保存（不花额度）。401 / 403 直接报 key 无效。
- 模型目录存 `apikey-models.json`，每 30 分钟刷新一次。Gemini 去掉 `models/` 前缀；OpenRouter 价格为 0 或名字带 `:free` 的标「Free」、排在前面，默认挑选时优先选它们。
- 费用标签（2026-10 核实）：Gemini、Groq、OpenRouter、硅基流动是「免费·额度少」，DeepSeek 和其他服务是「需付费」。Cerebras 最近的说法是已经没有长期免费档，所以没放进来。
- **国内大厂官方 API**（2026-10-29 加）：智谱 GLM（`open.bigmodel.cn/api/paas/v4`，Flash 系列免费）、讯飞星火（`spark-api-open.xf-yun.com/v1`，Spark Lite 免费、每秒 2 次）、百度千帆（`qianfan.baidubce.com/v2`，ERNIE Speed / Lite 免费）、火山方舟、MiniMax 开放平台、华为云 ModelArts。这几家都直连，引擎也不走出站代理。它们不一定支持 `GET /models`，或者这个接口要额外权限，所以各带一份常用模型列表（按各家文档整理），并按名字标出哪些免费。列模型不成功时，改发一次 1 个 token 的对话来验证 key：401 / 403 报 key 无效，200 或 429（限流）都算 key 对。这几家都是官方正式接口，和 IDE 里的模型不是一回事：Trae、Qoder、豆包这些 IDE 自带的模型只能在它们自己的软件里用（§14.18）。

### 14.12 最近失败的请求

引擎为每个失败的请求写一个 `auth/logs/error-*.log`，里面有完整的请求和响应。守护进程只从中取时间、模型、状态码、错误码和上游的报错，**不读出请求内容**。按常见原因归类：限流、额度 / 套餐、登录 / key、模型不存在、上游 / 网络，每类给出该怎么办。管理页显示最近 24 小时的失败，命令行用 `dsh-model failures`。模型选择里每个模型有「测一下」，经统一端点发一句很短的话，显示能不能用、用了多久、回了什么。

**被服务商拦截**（2026-10 起）：WorkBuddy 开始挡官方客户端之外的调用。国际版对所有请求返回 400「请求被拦截，请重新发送」，Mac 和 VPS 都是这样，客户端版本号也是最新的；国内版有时返回 `11-128 Illegal API invocation from an unapproved channel`。这类错误单独归为「被服务商拦截」，提示改用其他来源，或建组合自动换，并提醒有封号风险。组合遇到这种 400 也会换下一个。dsh-model 不去改写请求来躲开识别：这是服务商有意设的限制。

### 14.13 同名模型自动切换

同一个模型名在两个以上来源都有（例如 WorkBuddy 国内版和国际版的 Deepseek-V4.1-Flash）时，在每个来源里多登记一个 `auto/<名字>`。引擎把它们当成同一个模型的几个候选，一个限流或出错就自动换下一个。契约测试验证过：两个上游，其中一个一直返回 429，`auto/` 的请求照样全部成功。dsh 里单独一组「自动切换（多来源）」。订阅来源不参与，因为计费方式不同。

### 14.14 页面上的提示

- **插件更新了但 dsh 没重启**：宿主报告"加载时的版本"和"磁盘上的版本"，两者不一致时页面顶部提示。dsh-vps 上可以一键重启，由 root 的 dsh-model-admin 执行 `systemctl restart dsh-gate`；桌面版提示完全退出再打开（页面上不强行结束桌面 App）。
- **一键安装 / 修复**：输出每秒刷新一次，一行一行显示。
- **额度快用完**：挂在整个窗口的浮层（`shell.overlay`）上，在 dsh 任何页面都能看到。积分剩 10% 以下，或某个窗口用了 90% 以上时提醒；点「知道了」后 24 小时内不再提醒。

### 14.15 每日签到

国产 IDE 每天签到送积分：WorkBuddy 国内版、WorkBuddy 国际版（WorkBuddy AI）、Qoder、Trae；WPS 灵犀之后加；妙手、千问办公没有签到。

- **有道 LobsterAI**（2026-12-18，照 dsh-checkin-all 实测的 `lobsterai.js` / `lobsterai-login.js`，MIT）：每天「每日积分礼」100 积分。活动接口 `lobsterai-server.youdao.com`：`GET /api/client-activities/slot?placement=desktop_sidebar&clientVersion=…` 找活动，`GET /api/client-activities/<code>/context` 看今天签没签，`POST /api/client-activities/<code>/actions/check_in` 领取（code 51104 已领、51102 登录失效）；`Authorization: Bearer <accessToken>`。登录：门户 `lobsterai.youdao.com/portal#/login` 授权，回调到本机 `127.0.0.1:<随机端口>/auth/callback` 拿 code，`POST /api/auth/exchange` 换 accessToken（30 天）/ refreshToken（180 天），过期 `POST /api/auth/refresh` 自动续期并写回。凭据三路：本机 LobsterAI 桌面端已登录的只读它的 SQLite（`lobsterai.sqlite` 的 `kv.auth_tokens` / `auth_user`，不改 App 数据）、浏览器授权加的账号、手动填 accessToken（+ 可选 refreshToken），都存 `secrets.json` 的 `checkin.manual.lobsterai`；本机账号续期后的令牌记 `localRefreshed`，不改桌面端。签到卡片「+ 登录有道 LobsterAI」弹浏览器授权（VPS / 远程时把 127.0.0.1 回调地址贴回来完成）；本机装了桌面端就零配置自动签。

- **WorkBuddy 国内版 / 国际版**：用 bridge 已有的登录（国内版 `workbuddy`、国际版 `workbuddy-ai` 各签各的），`POST {billing}/v2/billing/meter/daily-checkin`，返回里有"已签到"或 code 10001/1001 就算今天已签过，1002/1003 记「无活动」不重试（接口照 corrinehu/dsh-buddy-checkin，MIT；国际版认证头照 dsh-checkin-all 实测：`X-Product-Code: workbuddy`，X-Domain `www.workbuddy.ai`）。VPS 上也能签。2026-10-14 国内版在 VPS 上实测通过。
- **WorkBuddy 签到账号（多账号）**：来源里登录的是主账号；多加的账号只用来签到，国内版存 `workbuddy/checkin/<uid>.json`，国际版存 `workbuddy/checkin-ai/<uid>.json`（uid 不串号）。签到卡片里「+ 添加 WorkBuddy 国际版账号」弹的是国际版授权页（www.workbuddy.ai），和国内版不同。
- **Trae**：读本机 Trae 桌面版的登录（`storage.json` 里加密的 `iCubeAuthInfo://icube.cloudide`，按公开算法解密；退而用 CLI 的 `~/.trae-cn/trae-jwt-token`），只在内存里用，不落盘。先查 `checkin_credits/status`，没签再 `claim`（照 G57651/dsh-dual-checkin，MIT）。2026-10-14 在 Trae CN 3.4.2 上核对过：存储位置和格式没变，每天送 200 积分。只有装了 Trae 的电脑上才出现。读取并解密另一个应用存的登录信息，经用户明确同意（2026-10-14）。
- **Qoder**：用户粘贴个人访问令牌（存 `secrets.json`），流程是 `jobToken/exchange` → `me/campaigns` 找当天的 `CLAIM_BENEFIT` → `claim`。领取是幂等的（照 G57651/dsh-dual-checkin，MIT）。
- **「今天」按北京时间**：VPS 的系统时间是 UTC。
- **自动签到默认打开**：守护进程每 15 分钟看一次；每天在零点后随机延后 5–55 分钟签；失败的隔一小时再试；电脑关机错过了，开机后一分钟内补签。
- **结果存** `checkin.json`。页面顶部的卡片只显示一行"今日已完成签到：…"，没签完的可以一键签到；签完在 dsh 右下角提示一次。命令行用 `dsh-model checkin`。

### 14.16 组合切换

用户自己把几个模型按顺序排好（任意来源，订阅也行），起个名字，它在 dsh 和其他软件里就是一个模型 `combo/<id>`。§14.13 只管同名模型；这个管"不同模型之间的先后"，比如 Codex → Kimi → WorkBuddy：订阅额度用完自动换到免费的。（思路借鉴 9router 的 combo，代码自写。）

- **怎么转**：`config.json` 的 `combos` 存组合。引擎里登记一个 openai-compatibility 上游 `combo`，指向守护进程的 `/combo/v1`。守护进程收到后用 dsh 的 key 依次调引擎里的真实模型，第一个成功的响应原样转回（流式、非流式都行），响应头带 `X-Dsh-Model-Combo-Model` 说明是谁答的。
- **什么时候换**：网络错误、401/402/403/404/429/5xx 都换下一个；400/422 只有在报额度、长度、模型不支持这类原因时才换，请求本身写错了就直接返回，免得每个模型都错一遍。已经开始输出后不再换。全都失败时返回最后一个的状态码和错误，消息里列出每个模型的结果。
- **规则**：2–8 个模型，不能套组合；保存时模型必须当前可用。之后某个来源关了，页面上那个模型划掉，请求时照常失败并换下一个。上下文长度取成员里已知的最小值，免得换到小的就超长。
- **dsh 里**：「组合切换」分组，组合全部显示，不受"每家默认 5 个"的限制。
- **入口**：管理页「组合切换」卡片（新建、编辑、调顺序、删除、复制模型名）；命令行 `dsh-model combo list|add <名称> <模型…>|remove <id>`。
- 契约测试：真引擎 + 一个一直 429 的上游，`combo/<id>` 照样成功（流式、非流式）；全坏时报 `combo_failed`；经守护进程保存后出现在引擎模型列表，删除后消失。

### 14.17 额度什么时候恢复

- Codex、Claude、Kimi 的每个用量窗口本来就显示"X 后重置"。窗口用到 100% 时，来源那一行再加红标「已用完 · X 后恢复」（几个窗口都满时按最晚恢复的算）；积分为 0 也标「已用完」。
- WorkBuddy 的积分包各有周期结束时间（`CycleEndTime`，北京时间；`RemainCycles > 0` 表示到时重置，否则作废）。页面显示最近一批："200 积分 8 小时后到期，先用这些"，3 天内到期标黄。同一天内到期的合在一起算；作废的优先于重置的提醒。企业版只有一个周期重置时间。


### 14.18 WorkBuddy 只签到；默认推荐的免费来源

2026-10 起 WorkBuddy 会认出 dsh 发出的对话并拦下（§14.12），国内版、国际版都是。实测同一个模型：普通的系统提示词能答，带上 dsh 内置的 GUI 说明就返回 400「请求被拦截」。所以「测一下」能通，真正对话会失败。同类插件的做法是改写 dsh 的系统提示词来躲开识别，dsh-model 不这么做。

- **新装默认关**：`setup` 第一次跑时，把 `workbuddy`、`workbuddy-ai` 加进 `disabledSources`，并记 `workbuddyDefault: 'checkin-only'`。只做一次，之后用户自己打开的不改回去。以前装过的（有 `bridge.riskNoticeAt`）记为 `'kept'`，保持原样。签到不看来源开关，照常进行。
- **打开前提醒**：从页面把 WorkBuddy 从关着打开时，先弹一次说明：会被拦、不会去绕、有封号风险。确认后才接进 dsh。来源行和「测一下」的结果里也都有提醒。
- **向导只推两家**：国内直连推硅基流动（实名后部分模型免费），能上外网推 Gemini（免费模型里质量最好）。WorkBuddy 不算"已接入"。

### 14.19 多账号签到

一家可以签几个账号。每个签到项一个 id：第一个账号沿用 `workbuddy` / `qoder` / `trae`，旧的结果照常认；多出来的是 `<家>:<账号>`。同一个账号只签一次。

- **WorkBuddy**：主账号是「来源」里登录的那个（bridge 的凭据）。签到卡片里「+ 添加 WorkBuddy 国内版账号」走和来源一样的链接授权，存成 `workbuddy/checkin/<uid>.json`（0600，格式同 dsh-model 自己的登录），只用来签到、不接模型，也不读桌面 App。授权的如果就是主账号，会提示换一个。
- **Qoder**：`secrets.json` 里存一组令牌（`checkin.qoders`），每个带一个名字，因为 Qoder 的接口不返回账号名。旧版只有一个 `checkin.qoder`，读的时候当第一个，写的时候换成新格式。同一个令牌再加一次，等于改名字。
- **Trae**：本机装的每个 Trae 都读，按账号去重（登录信息的 `userId`，或 JWT 的 `data.id`）。每个账号选没过期、到期最晚的那份。实测 Mac 上的 Trae CN 和 TRAE SOLO CN 登的是同一个账号，只签一次。
- **页面**：签到卡片的「详情」里列出多加的账号，每个都能删，并有「+ 添加 WorkBuddy 国内版账号」「+ 再加一个 Qoder 账号」。账号删掉后，它今天的结果不再显示。

**豆包（实验）**：签的是豆包的「天天领额度」，接口照 techysy/CreditDaddy 的 `doubaoClient.js`（MIT）。流程是 `POST /alice/ug/campaign/v3/detail/` 看今天签没签，没签再 `POST /alice/ug/campaign/landing/checkin`；服务端幂等。鉴权只要 doubao.com 的登录 Cookie，没有 `a_bogus` / `msToken` 签名，请求里带上豆包电脑版网页本来就会发的平台参数。Cookie 由用户从浏览器复制一次，存在 `secrets.checkin.doubaos`，每个账号一个随机种子，派生出固定的网页标识。添加时先查一次任务：Cookie 失效会报"登录已过期"；账号里没有签到任务（飞书企业账号）会提示换成个人账号。2026-10-29 用一份假 Cookie 实测，接口返回登录过期的业务码 710012001，说明地址和参数都对；真账号由用户来验证。

**没做的**：WPS 灵犀、百度搭子、MiniMax Code、讯飞 AStudio、华为云码道（2026-10-29 调研）。灵犀、百度搭子、讯飞、华为云在 GitHub 上没有任何开源的签到实现。MiniMax 有，但要用从客户端扒出来的签名密钥加上伪造的设备号，冒充 MiniMax Code，而且没有许可证或是 GPL。从头研究这几家的私有接口和本机登录，属于 §14.15 里灵犀那类工作（当时被安全检查拦下），所以不做。等它们有官方接口或可参考的开源实现再加。


### 14.20 签到清单；把签到账号复制到另一台机器

- **清单**：`/checkin` 的 `missing` 列出支持、但这台还没设置的产品。签到卡片里显示成一行「这台还能签：…」，可以设置的旁边就是「+ 添加」；Trae 这种这台签不了的，写明原因（要在装了 Trae 的电脑上签）。
- **复制到 VPS**：VPS 不关机，放在上面签就不会漏。「复制签到账号到另一台机器」导出一段 `dshm-checkin:v1:` 开头的文本，加一个 8 位提取码（分开显示）。内容是 AES-256-GCM 加密的 Qoder 令牌和豆包 Cookie，密钥由提取码经 scrypt 派生，光有文本解不开。到另一台的页面里「导入」，已有的同一个账号不会重复加，导入完马上签一次。
- **不复制的**：WorkBuddy 的登录令牌会续期轮换，两台用同一份会互相顶掉，所以每台各自登录。Trae 读的是本机 Trae 软件的登录，只能在装了 Trae 的电脑上签。
- 两台都签同一个账号也没关系：几家都是"今天签过就返回已签"，不会多领，也不会出错。
### 14.21 从本机读豆包登录

用户反映"F12 → 网络 → 复制 Cookie"找了很久找不到（2026-10-29）。豆包电脑版（DoubaoWork）和 Chrome、Edge、Brave 都是 Chromium，doubao.com 的登录就在它们的 Cookie 库里，于是做成「从本机自动读取」：

- **先看、后读**：签到状态只看 Cookie 库里有没有没过期的 `sessionid`（复制一份再读，不解密），有就在「这台还能签」里写「本机 豆包电脑版 已登录」；用户点「从本机自动读取」才解密。
- **解密**：macOS 是 v10 + AES-128-CBC，密钥由钥匙串「<应用> Safe Storage」的密码经 PBKDF2 派生；读钥匙串时 macOS 弹窗，用户点允许才读得到（拒绝就停下，说明原因）。Windows 是 v10 + AES-256-GCM，密钥在 Local State 里由当前用户的 DPAPI 解开；新版 Chrome 的 v20 应用绑定加密读不了，跳过。库版本 ≥ 24 时去掉值前面的 32 字节 host 哈希。Linux 不读。
- **只读 doubao.com**（`doubao.com`、`.doubao.com`、`www.doubao.com` 三个域），读到后先用签到任务面板验证：飞书企业账号没有签到任务，不加。
- **同一账号按 `uid_tt` 认**：几处都登录着只加一次；再读一次就是换成新的 Cookie（种子和名字不变），所以过期后再点一次即可。
- 不在自动签到时读（那时用户可能不在，弹窗没人点）。读到的 Cookie 存 secrets.json，和手动粘贴的一样，也能复制到 VPS。

### 14.22 插件市场装上就装好

用户要求"插件市场装上就装好，不用再在设置页安装"（2026-11-03）。插件市场只下载文件，不跑我们的代码；dsh 加载插件时宿主端（plugin/index.js）才第一次运行，所以在那里自动装：

- **宿主端**：`apply()` 后 3 秒检查 `autoSetupSkipReason()`：不是 dsh-vps（要 root，仍由页面给命令）、没有 `bridge.json`（没配置）、没有「卸载过」标记，就用和页面同一个任务（`startCli('setup', …)`）在后台跑 `setup --skip-dsh-plugin`。每个 dsh 进程只试一次；`DSH_MODEL_NO_AUTO_SETUP=1` 关掉（vitest 全局设了，测试里绝不能真装）。
- **页面**：打开时先取后台任务的状态。还在装就接着显示进度；装完成功就直接加载；失败就显示原因、留「一键安装」重试，不自动再起一个；卸载过就不自动装；都没有才自己开始（每个浏览器会话一次）。
- **「卸载过」标记** `<DSH_MODEL_HOME>.uninstalled`：插件从市场装时 uninstall 不删它（不是我们装的），没有标记的话下次 dsh 启动又会被装回去。uninstall 删掉 home 后写这个标记，主动 `setup` 时删掉。
- 顺带修了新 Mac 上注册后台服务报 `Bootstrap failed: 5: Input/output error`：`launchctl bootout` 是异步的，现在等旧服务卸干净再 bootstrap，失败再试几次（§9）。

### 14.23 和 dsh-free-model 竞争（2026-11-05）

调研对象：npm 上的 `dsh-free-model`（别人插件的精简 fork，渠道代码打包自 Jet 的 `dsh-providers-hub`，MIT）。

- **它强在哪**：十五个 IDE / Agent 账号渠道能直接在 dsh 里对话；逐请求的看板（首字延迟、速度、缓存命中、Token 账本）；直接跑在 dsh 进程里，不用后台服务；附出网审计文档。
- **它的代价**：
  - 渠道是各家客户端的私有接口：包里带了从 Qoder 客户端拿的登录 WASM；
  - 有"腾讯系内容指纹改写"，专门对付 WorkBuddy 的拦截码 11128；
  - 这正是我们说定不做的（伪装、绕过拦截、私有对话接口）。
- **我们的打法**（都不越线）：
  1. **定位**：README 顶部对比表，加 [docs/EGRESS.md](EGRESS.md) 出网清单（没有自己的服务器、没有遥测）。
  2. **用正规渠道把来源做多**：新增魔搭 ModelScope、腾讯混元、阿里云百炼、Moonshot、阶跃星辰、Mistral、NVIDIA，共 31 个来源。地址都实测过（不带 key 回 401 或列表），免费档按各家公开说明写。
     - 没加 GitHub Models：有消息说已于 2026-07 下线，确认不了。
     - 没加 Cerebras：经代理回 403，这边验证不了。
  3. **看板**：引擎的用量记录里有输入、输出、推理、缓存 token，于是加了：
     - 24 小时合计；
     - 每个模型的 token 和缓存命中率；
     - 「最近请求」逐条列表（最近 200 条，失败的按模型和时间对上「最近失败」写原因）。

     引擎不报首字时间，要测就得自己代理每一条流，所以不做首字延迟，也不硬凑。
  4. **签到**：加 OfficeAce（§14.24）。

### 14.24 OfficeAce（华为云）每日积分（实验）

- 照 Jet 渠道包的 `officeace-auth.ts`（MIT）搬「登录 + 续期 + 领奖励」，**只签到，不接它的模型**（同 Qoder、Trae）。
- **登录**：
  - 华为云账号在浏览器里正常登录（OAuth 授权码 + PKCE + DPoP），用的是 OfficeAce 客户端（OfficeClaw）的 client id `pdp5_for_agentarts`；
  - 回调落在华为云的 AgentArts 服务，按 state 轮询取回授权码，向 STS 换临时 AK/SK + security token；
  - 因为回调不在本机，VPS 上也能登录。
- **续期**：
  - refresh token **只能用一次**，换完马上写回 secrets.json；
  - 所以不能复制到别的机器（同 WorkBuddy），每台各自登录。
- **领取**：`POST /v1/subscription/bonus/claim`，用华为云 APIG 的 V11-HMAC-SHA256 签名。
  - 返回的 `bonus_skus` 积分大于 0 记为「签到成功」，否则记为「今天已领过」；
  - 401、403 或 STS 4xx 记为登录失效，建议删掉重加。
- **没搬的**：渠道包里读 OfficeClaw 客户端的 Windows 凭据管理器、本地 Redis 和 DPAPI cookie 的分支。我们不读别的软件的本地凭据。
- **未实测**（没有账号）：
  - 登录状态接口能拿到 state；
  - 领取接口不带签名时回 `APIG.0301`（说明地址和鉴权方式都对）；
  - 签名按渠道包逐行移植，有单测。

### 14.25 免费额度：羊毛目录 · 免费池 · 防扣费（0.30.0）

**目标**：用户手上只要 dsh-model 的一把 key，就能把各家官方 API 的免费额度合起来用；每天、每月重置的先用，快过期的先用，用完自动换下一家，**绝不替用户花钱**。

**两类额度，只有一类进 key**：

| 类别 | 例子 | 怎么用 |
|---|---|---|
| 官方 API 额度 | 魔搭每天的免费次数、Cloudflare 每天的 Neurons、超算互联网新人 token、蚂蚁百灵每月券、千帆 / 硅基代金券、百炼每模型 100 万 | 填 key → 进免费池，经统一地址用 |
| 只能在产品里用的积分 | Trae、Qoder、MiniMax Code、WPS 灵犀、DuMate、AStudio、豆包…… | **只签到**（§14.15、§14.28），积分留在官方软件里用；不接进 key |

**羊毛目录**（`free-catalog.json`，包根目录，随版本发）：

- 每条：`id`、名字、周期（`daily` / `monthly` / `once` / `limited` / `forever`）、数量与折合人民币、门槛（实名 / 绑卡 / 学生……）、截止日、核实日期、领取链接、免费模型范围（正则）、**`charges`（用完会不会自动扣钱）**，以及对应的 dsh-model 来源 id（`source`）或签到项（`checkin`）。
- 我们自己维护，不抓第三方站点的数据。
- 版本之间的更新：守护进程每天从 npm 镜像拉一次最新包里的这份文件（`registry.npmmirror.com`，不通再试 `cdn.jsdelivr.net`），`updatedAt` 比内置的新才用。拉不到就用内置的。写进 [EGRESS.md](EGRESS.md)。

**管理页「免费额度」卡片**：

- **可折叠**：点标题「▸ 免费额度」展开 / 收起，记住用户的选择；没选过时，免费池还空着就展开（引导去领），有模型了就收起。收起时还看得到下面这一行，有新发现时标题后写「N 条新发现」。
- **「免费池」要醒目**：这一行开头是主题色底、白字的「🆓 免费池」标签（卡片边框也用主题色），点它直接展开并显示免费池顺序。第二行加粗写明「在 dsh 里：模型列表 →「🆓 免费池」分组」。
- dsh 模型列表里，免费池分组叫「🆓 免费池（各家免费额度，自动切换）」，**排在所有分组最前面**，三个模型全部显示（`free/auto` 标「推荐」）。
- 这一行：「🆓 免费池 现有 K 个模型 · 已接入 N 份 · 还有 M 份可领（一次性和每月的约 ¥Y）· 签到 a/b 家」。每天 / 长期的额度不好折钱，只算份数；折合金额只算一次性和每月的。
- 列表**默认收起**（列表很长）：一行「▸ 各家免费额度 共 N 份 · M 份还没领 点开领取」，点开展开并记住选择（0.31.2）。
- 列表：在用 → 冷却中 → 会扣钱没进池 → 到上限 → 还没领；同档里不扣钱的在前（最该先领的，比如智谱 Flash、硅基、魔搭），再按折合金额。没领的给「去领」（打开官方页面）和「填 key」（就是来源的 key 弹窗）；会扣钱的给「放进免费池…」（弹框填 token 上限）、「改上限」「移出」；冷却中的给「现在再试」。过期的条目不显示。
- 签到类条目默认收起（「也显示已在签的」），没在签的给官网链接，添加在签到卡片里做。
- 「看免费池顺序」：三个档各自的实际尝试顺序，每个模型旁边可以 ✕ 移出；移出的列在下面，可以「放回」。
- 命令行：`dsh-model free`（总览）、`free discover`、`free optin <来源> <上限>`、`free optout <来源>`。

**免费池**（在 dsh 和其他软件里是三个模型）：

| 模型 | 成员 |
|---|---|
| `free/auto` | 全部免费模型，强的在前 |
| `free/smart` | 只放大模型（名字不像 flash / lite / mini / small / 小参数的） |
| `free/fast` | 只放小而快的 |

- 成员来自已接入的 key 来源和本机模型里标成免费的（模型目录的 `free`）。同一来源最多取 3 个，避免一家限流就连着失败几次。
- **排序**：先按额度周期（每天重置 → 每月重置 → 有截止日的按截止日先后 → 长期免费），再按模型强弱（名字里的参数量 / 系列，粗估）。本机模型放最后兜底。
- **冷却**：一个来源回限流 / 额度用完（429，或 400/403 里带 quota、limit、余额不足）就冷却到它的重置时间：`daily` 到北京时间次日 0 点，`monthly` 到下月 1 日，其余 1 小时。冷却中的不试。存 `<home>/free-pool.json`。
- 实现：和组合切换（§14.16）同一套代码路径（`runCombo`，加了一个失败回调），成员列表每次请求时现算。引擎里登记一个 `free` 上游，地址和组合切换一样是守护进程的 `/combo/v1`，模型名 `free:<档>`，别名 `free/<档>`；某个档一个成员都没有就不登记。成员全在冷却时回 503 并说明原因。
- 额度 / 限流的判定：HTTP 429、402，或 4xx 且报错里有 quota、rate limit、insufficient、balance、credit、exceed、余额、额度、限流、欠费。其他失败只换下一个，不冷却。
- 用户可以在卡片里把单个模型移出 / 加入免费池（`config.freePool.exclude / include`）。

**防扣费**（必须和免费池一起上）：

- 免费池默认**只放目录里 `charges: false` 的来源的免费模型**。
- `charges: true` 的（百炼新人额度、超算互联网、各家代金券……，用完会转付费或扣余额）默认不进。用户在卡片里打开时必须填一个 token 上限（`config.freePool.optIn[<来源>] = { capTokens }`）。
- 进了池的 `charges` 来源：守护进程从引擎用量记录里按来源累计 token（`free-pool.json` 的 `used`），到上限的 90% 就移出免费池，并在页面提醒。
- 用户直接用 `<来源>/<模型>` 调用不受限制：那是用户自己选的。

### 14.26 用户手动添加来源（0.30.0）

- 原来只有一个「其他 OpenAI 兼容服务」（`custom`）。改成可以加任意多个：`custom-<短名>`，每个有名字、地址、key。
- 加的时候可以勾「这是免费额度」并选周期（每天 / 每月 / 长期 / 到某天），勾了的它的模型全部进免费池（视为 `charges: false`，用户自己负责）。
- 存 `secrets.apikeys["custom-<短名>"] = { key, base, label, free?, cycle?, until? }`；旧的 `custom` 照常认。
- 来源列表里每个各占一行，能单独关、删。

### 14.27 探测新额度（0.30.0）

守护进程每天跑一次，结果放在卡片顶部「发现 N 条新的」，**每条都要用户点「添加」才生效**，也可以「忽略」：

1. **目录更新**：拉到的新目录里有本机没见过的条目 → 「新羊毛：XX」，添加 = 打开领取页 + 填 key 弹窗。
2. **新免费模型**：已接入来源刷新模型目录时（§14.11，每 30 分钟），出现之前没有的免费模型 → 「XX 上新了免费模型 YY」，添加 = 加进免费池（默认就在池里的来源，这条只是告知）。
3. **条目体检**：目录里有截止日的，过期了自动隐藏。（「接入了的来源连续几天全失败就提示额度可能没了」还没做。）

第一次跑、或某个来源第一次出现时只记底，不报。发现的条目最多留 50 条，忽略过的记下来不再报。管理页「探测新额度」和 `dsh-model free discover` 立即跑一次（含拉远程目录）。

维护者这边另有 `scripts/probe-catalog.mjs`：逐条打一遍地址（不带 key 回 401 / 400 / 列表即在），列出过期、超过 30 天没核实的条目，发版前跑。

### 14.28 签到移植自 dsh-checkin-all（0.30.0）

dsh-checkin-all（同作者的独立签到插件，MIT）里已经做好、我们还没有的几家，代码直接拷进 `src/checkin/ext/`（JS，`allowJs`），外面包一层接到 §14.15 的签到框架上：

| 产品 | 凭据 | 每天 |
|---|---|---|
| MiniMax Code | 读本机 `~/.minimax/auth`（快过期时按 App 的规矩续期并写回，和 App 共用一把文件锁） | 签到积分 |
| WPS 灵犀 | 读本机灵犀的 Cookies 库里的 `wps_sid`（只读打开 SQLite，Node ≥ 22.5） | 智点 |
| 百度 DuMate | 读本机 DuMate 加密存的 Cookie（用它同目录的密钥解） | 积分 |
| AStudio | 读本机 `~/.acode/acode/userdata/astron-session.json` | 每日登录积分 |

- 都是**零配置**：本机装了并登录过就自动出现，没装的列在「这台还能签哪些」里，说明要在装了的电脑上签（同 Trae）。
- 结果映射：`claimed` → 签到成功，`already_claimed` / `no_task` → 今天已签，`not_yet`、`needs_login`、`failed` → 失败（按原规则一小时后重试）。
- 改动只有三处：日志前缀、只读开关的环境变量改名 `DSH_MODEL_CHECKIN_READONLY`、`checkin-secrets.js` 换成空实现（dsh-model 这一版不存手动填的签到凭据，provider 自动退回读本机 App）。
- 0.31.0 补上了手动填凭据、华为 CodeArts、自定义签到服务（§14.30）。仍然没搬的：它自己的面板和调度器（用我们的）。
- 和 dsh-checkin-all 同时装也没问题：各家签到接口都是幂等的，后签的那个只会拿到「今天已签」；MiniMax 续期两边都走 App 的文件锁。

### 14.29 包被换成新版后，后台自己切过去（0.31.0）

问题（2026-11-13 实测）：0.30.0 经 `npm install -g` 装进来，但后台进程还是之前启动的旧代码，没有 `/free`，「免费额度」卡片只显示一行 `GET /free`，`free/auto` 也不出现。「关于」里显示的版本是读磁盘的，所以还显示 0.30.0，用户看不出来。

- **自己重启**：守护进程记下启动时的版本（`RUNNING_VERSION`），每分钟读一次磁盘上的 package.json。版本变了，且连续两次（隔一分钟）都是同一个新版本，就以退出码 75 退出（等一分钟是怕 npm 还没装完）。各平台的服务都会把它拉起来：launchd 有 KeepAlive，systemd 是 `Restart=on-failure`，Windows 有自己的守护循环。拉起来就是新代码。
- **页面说真话**：`/self` 的 `version` 是正在跑的版本；磁盘上的不同时多给一个 `installed`。「关于」卡片显示「已装 X，后台正在切换到新版」。
- 「免费额度」卡片遇到旧后台（`not_found`）时也说清楚原因，并且每 30 秒自己再试，后台切过去后卡片就自己出现。
- **局限**：只管后台自己那份被换掉的情况。插件和后台是两份不同的包时（VPS 上常见），见 §14.31。
- 免费池是空的时（一个免费 key 都没填），卡片写明「所以 dsh 的模型列表里还没有 free/auto」，并给出最快能领的几家。

### 14.30 签到补齐：手动凭据、华为 CodeArts、自定义签到服务（0.31.0）

目标：和 dsh-checkin-all 一样全，再多出它没有的。都从 dsh-checkin-all（同作者，MIT）拷代码，接到 §14.15 的签到框架上。

- **手动凭据（多账号）**：`src/checkin/ext/checkin-secrets.js` 换成真实现。存在 dsh-model 的 secrets.json 的 `checkin.manual.<服务>.accounts[]`，结构和 dsh-checkin-all 相同，老的扁平单账号结构读的时候当成 1 个。
  - 能填的服务：灵犀（`wps_sid`）、DuMate（含 `bce-user-info` 的整串 Cookie）、AStudio（`accountId`、`token`，`ssoSessionId` 可选）、CodeArts（`access_key_id`、`secret_access_key`，`security_token` 可选）。
  - 填了就不依赖本机 App，**VPS 上也能签**；一家可以加几个账号，各家 provider 自己逐个签、合并结果。
  - 接口：`GET /checkin/manual`（各服务的字段和已填账号的名字，不返回凭据）、`POST /checkin/manual/<服务>`（填完马上签一次）、`DELETE /checkin/manual/<服务>/<id>`。
- **华为 CodeArts**：`codearts.js`、`codearts-login.js` 原样拷过来。
  - 登录：华为云浏览器登录，回调在本机 `127.0.0.1:8791`（占用就随机），用 ticket 换临时 AK/SK。所以浏览器要和 dsh-model 在同一台电脑；VPS 上改为手动填 AK/SK。
  - 改动：不从后台进程开浏览器，链接交给管理页（同 WorkBuddy、OfficeAce 的登录）。
  - 临时凭据过期后，「这台还能签」里会出现它，并带「+ 添加」（重新登录）。
  - 接口：`POST /checkin/codearts` → 登录会话。
- **自定义签到服务**：`custom-services.js`、`providers/custom.js` 拷过来，存 `<home>/checkin-custom.json`。内置 id 里加上 dsh-model 自己的 `workbuddy`、`officeace`，防重名。
  - 流程：复制提示词给 dsh 的 AI → 它查好接口给一段 JSON → 粘回来导入。
  - **导入前**页面显示「会把你填的凭据发给：<域名>」，让用户确认是那家官方的网站。
  - 比 dsh-checkin-all 多一步：它的面板没法给自定义服务填凭据。我们从定义里找出所有 `{{变量}}`，每个变量一个输入框（没有就默认 `cookie`），导入完直接打开填凭据的对话框。
  - 删除服务时，它的凭据一起删。
  - 接口：`GET/POST /checkin/custom`、`DELETE /checkin/custom/<id>`。
- **和 dsh-checkin-all 的对比**：它的 9 家我们都有，另外还有：
  - OfficeAce；
  - WorkBuddy 多账号；
  - 签到账号复制到 VPS；
  - 豆包从本机自动读取；
  - 自定义服务能填凭据。

  它有、我们没有的：连续签到天数的记账（以后再说）。
- **对外说法要和代码一致**（2026-11-13，提交插件市场条目时核对）：几处签到登录用的是那家产品自己客户端的登录身份：
  - CodeArts 以 JetBrains 插件 `snap_jetbrains` 的身份；
  - OfficeAce 用 OfficeClaw 的 client id；
  - WorkBuddy 走它自己的协议。

  所以 README、EGRESS 和市场条目不再写「不伪装客户端」「只走官方接口」，只写属实的「不改写请求、不绕过厂商的拦截」。

### 14.31 后台服务比插件旧时，由插件宿主升级它（0.31.1）

问题（2026-11-13 VPS 实测）：dsh 插件市场把插件更新到了 0.31.0（`~/.dsh/profiles/web/node_modules/dsh-model`），但系统服务跑的是 `npm install -g` 装的另一份（`/usr/lib/node_modules/dsh-model`，0.29.0）。§14.29 的自切换只盯后台自己那份 package.json，看不到插件的新版，所以页面上「一两分钟就切过去」是错的，「免费额度」一直出不来。

- **谁来管**：插件宿主端（`plugin/index.js`，跟着插件更新、一定是新代码）。dsh 加载插件 15 秒后看一次，之后每 10 分钟，页面取 `/api-dsh-model/host` 时也顺便看（最多每分钟一次）：读后台 `/control/self` 的版本，比插件旧就升级。
- **怎么升**：
  - dsh-vps：写请求单 `{ action: 'update' }` 给 root 的 dsh-model-admin（§14.9），它执行 `dsh-model update`：npm 全局装最新版、同步 dsh 插件、重装服务。
  - 本机：用插件自带的这份重跑 `setup --skip-dsh-plugin`，服务从此指向插件目录，之后插件再更新由 §14.29 自己切。
  - 用户卸载过（有卸载标记）就不动。
- **不反复折腾**：同一个目标版本 6 小时内只自动做一次，记在 `<home>/auto-upgrade.json`（目标版本、原版本、方式、时间）。
- **页面说真话**：`/api-dsh-model/host` 多给 `daemon`（后台版本）、`daemonUpgrade`（`upgrading` / `stuck`）、`upgradeCommand`。页面顶部横幅：
  - 升级中（发起后 10 分钟内）：「后台服务是 X，比插件（Y）旧，正在自动更新…新功能会自己出现」；
  - 没成功（超过 10 分钟仍旧，或 VPS 上没有 root 通道）：说清楚，并给可复制的命令（VPS：`sudo npm install -g dsh-model@latest && sudo dsh-model setup`）。
  - 「免费额度」卡片遇到旧后台时改成指向顶部的提示，不再说「一两分钟」。

### 14.32 商汤：小浣熊签到 + 日日新 SenseNova 来源（0.31.3）

用户要求「把小浣熊加到来源列表里，签到也加上」（2026-11-14）。查下来是两样东西：

- **商汤小浣熊**（xiaohuanxiong.com）是办公产品，没有对外 API，积分只能在小浣熊里用。和 Trae、Qoder 一样**只签到**，不接它的对话接口（那是私有接口，§1.2 不做）。
- **来源**用同一家的官方模型 API：**商汤日日新 SenseNova**。

**签到**

- 规则（小浣熊网页里的原文）：每日积分每天 0 点发放，默认当天 24:00 失效；**当天登录过，有效期延长到 7 天**。免费版每天 300 积分。所以「签到」= 每天以用户的账号登录一次。
- 接口（网页版自己用的，前缀 `https://xiaohuanxiong.com/api/web`，`Authorization: Bearer <access token>`）：
  1. `POST /auth/v1/refresh`，body `{ refresh_token }`，返回 `data.access_token`、`data.refresh_token`。refresh token 会换新，**换完马上写回**（旧的作废）；
  2. `GET /points/v2/bills?paging.limit=20&type=all`，看今天那条 `biz_type=daily_grant` 的 `expire_at`；
  3. `GET /auth/v1/user_info`（网页登录后启动时取的，算当天登录）；
  4. 再看一次明细，`GET /points/v1/balance` 读余额。
- 结果：之前已延期 → 今天已签；这次延期了 → 签到成功（积分记今天那 300）；今天的每日积分还没出现在明细里 → 记为今天已签（付费版按月发）；登录了但有效期还没变 → 「还没到」，一小时后再确认（网页上写了明细可能有延迟）。refresh 回 401 / 403 → 登录失效，提示重新复制。
- 凭据：走 §14.30 的手动凭据（多账号），字段只有 `raccoon_refresh_token`（浏览器 Cookie 里）。代码在 `src/checkin/ext/providers/xiaohuanxiong.js`，和其他几家一个写法。
- 没做「读本机小浣熊 App 的登录」：读别的 App 的本地凭据要单独授权，这一版没拿到，先只做手动填。

**来源**

- `sensenova`，地址 `https://token.sensenova.cn/v1`（官方文档 platform.sensenova.cn/docs 写明的 OpenAI 兼容地址，不带 key 回 401），key 在控制台 → API Keys 创建（`sk-` 开头），国内直连。
- 常用模型兜底：`sensenova-6.8-flash-lite`、`sensenova-6.8-flash`、`deepseek-flash`、`glm-5.3`、`kimi-k3`。
- 额度：公测期积分池（通用池滚动 5 小时 12 万、每周 120 万；Flash-Lite 另有专属池）。文档没写用完会不会转付费，所以目录里记为 `charges: true`，**默认不进免费池**，用户可以设上限放进来。

### 14.33 签到按各家活动的开放时刻（P0）

问题：Qoder（国内版、国际版）的每日签到活动北京时间 **10:00** 才开放。我们零点后就去签，拿到「现在没有可领取的签到活动」，记成**失败**，之后每小时重试，页面一上午红字，到 10 点后才签上。（开放时刻见同类开源项目 agent2api 的实测记录；它是 AGPL，只借鉴结论，没有拷代码。）

- `CHECKIN_WINDOWS`（`src/checkin/index.ts`）登记各家开放时刻，取开放后 1 分钟：`qoder` → 10:01（多账号 `qoder:<id>` 同样适用）。只登记实测过的。
- 开放前：不去请求，结果记为新状态 **`waiting`**（`message` 是开放时刻），不算失败，也不算「还没签」。一键签到（force）在开放前同样只记 `waiting`。
- 自动签到：开放前，这一项没结果才算到期（把它记成 `waiting`）；有 `waiting` 就不再催；开放后 `waiting` 视为没签，下一轮（每 15 分钟一轮）就签。
- 页面：签到卡片多一段灰字「等开放：Qoder 10:01（到点自动签）」；详情里这一行灰色；右下角的完成提示不含 `waiting` 的项，到点签好后再提示一次。命令行 `checkin` 输出「活动北京时间 10:01 开放，到点自动签」。
- ZCode（19:00 开放）我们还没有接签到，接的时候在表里加一行即可。

### 14.34 不让用户在不知情的情况下花钱（0.32.0）

用户的原话：「免费池，一定要注意，不要让用户在不知情的情况下花了钱」。原则：**不能证明免费的，就当计费；计费的一定写在名字上。**

**1. 每个模型名都写花费**（`Cost`，`src/engine/compat.ts`）

| 类别 | dsh 里的名字 | 哪些 |
|---|---|---|
| free | `· 免费` | 能证明不花钱的（见第 2 条）、本机模型（`· 本机免费`）、免费池 |
| credits | `· 扣积分 x0.79`（倍率 0 写 `· 免费`） | WorkBuddy |
| paid | `· 计费` | 按 key 接入、证明不了免费的；OpenCode 收费模型 |
| 订阅 | `· 订阅`（ops.ts） | 引擎原生 OAuth |
| mixed | `· 含计费` | `auto/`（同名切换）和组合里只要有一个计费成员 |

以前按量付费的模型只显示光名字，等于让用户以为不花钱。`auto/` 以前取各来源最低的倍率，混了一个免费来源就被当成免费模型优先显示；现在只有全部成员都免费才算免费。

**2. 免费池只收能证明免费的**（`freeProof`，`src/free/pool.ts`）

目录（`free-catalog.json`）每份不扣钱的额度写明证明方式 `pool`：

| `pool` | 意思 | 例子 |
|---|---|---|
| `account` | 账号本身扣不到钱，这家全部算 | 魔搭、NVIDIA 试用 |
| `priced` | 平台接口自己标了价格为 0（`KeyModel.priced`） | OpenRouter |
| `list` | 只认 `freeModels` 里逐个登记的准确 id | 硅基流动（取自官网价格页里价格全为 0 的对话模型）、星火 lite、千帆 speed/lite/tiny、混元 lite |
| `pattern` | 官方按名字定的免费系列，用 `models` 正则 | 智谱 `-flash` |

- 没写 `pool` 的按 `list` 处理：没登记就不算。目录里没有的来源，只认平台标了 0 价的。
- **按名字猜的（`freeRe`）不再算免费**，只用来「发现」：「XX 上新了可能免费的模型（请到官网确认是免费的再加）」，用户点了才进池（`include`），模型名也才写「免费」。
- 有的免费档能不能扣钱取决于账号设置（Gemini 项目开没开结算、Groq/Mistral 升没升付费档、Cloudflare 是不是 Workers Paid）。这些条目带 `confirm`：用户在页面上确认那句话之前，不进池、名字写「计费」。`config.freePool.confirmed`。
- 用户说「这家一直不放进免费池」：`config.freePool.excludeSources`。

**3. 余额兜底**（`src/free/balance.ts`）

- 能分开查「充值余额」的平台：硅基流动（`/v1/user/info` 的 `chargeBalance`）、DeepSeek（`/user/balance` 的 `topped_up_balance`）。赠送余额不算用户的钱，不看。
- 守护进程每 30 分钟查一次（启动 2 分钟后先查一次）。这家在免费池里、充值余额比上次少了 1 分钱以上：记 `spent`，**这家整个移出免费池**，重新同步。查不到（网络、key、格式变了）不当成变少；充值（变多）只更新底数。
- 提醒：「免费额度」卡片最上面一条红色提醒（卡片收起时也看得见），dsh 任何页面右下角也弹一次。两个选择：「是我自己用的，放回池里」（以现在的余额重新开始看）、「这家不再放进免费池」。
- 充值余额也会因为用户自己直接用了收费模型而变少：一样先移出，宁可少用，不能替用户花钱。

**还没做的**：会扣钱的额度放进池时，上限还是按 token 填，没换算成元（各家价格接口不统一）。

### 14.35 看得见：每个请求花没花钱、谁回答的（0.33.0）

用户的原话：「免费池推荐的三个自动，看不到都有什么，怎么消耗的，都不敢用」「整体上不知道怎么消耗，不敢用」。对照 dsh-connect-workbuddy（模型名带倍率、输入框旁常驻余额、每个限制说清原因），补上这几样：

- **输入框旁边的读数**（`conversation.input.right` 插槽，`ComposerSpend`）：当前会话选的是 dsh-model 的模型时才显示（dsh 给插槽的 `useProjection('modelSelection')`，`next` 优先于 `lastUsed`，`provider` 以 `dsh-model` 开头）。
  - 免费池：「🆓 上次：魔搭 · Qwen3-235B」；其他模型：「计费 · 24 小时 3 次」。颜色：免费绿、计费红。
  - 点开：这个模型花不花钱的一句话说明、最近 24 小时账单、最近的免费池 / 组合请求。
- **最近 24 小时账单**（`GET /control/spend`）：按花费类别（§14.34）合计请求数和 token；计费的逐个列出，不为 0 时标红。`free/`、`combo/` 是外壳，里面真正调用的模型各记一笔，不重复算。统计是滚动 24 小时（`stats.json`），所以写「最近 24 小时」不写「今天」。
- **谁回答的**（`GET /control/routes`，只在内存里，最近 200 条，不记对话内容）：免费池和组合的每次请求记下试过哪些模型、每个为什么失败（上游报错里的那句话）、最后谁回答的、首字节时间和总耗时。卡片里「最近的免费池请求」列出来，点开看换过几次、为什么换。首字节时间只有经过守护进程的这两条路才量得到。
- **免费池清单说人话**：每个档写清含义（全部 / 只用大模型 / 只用小而快的），每一行是「来源名 · 模型　为什么算免费（哪份额度 / 你核对后加的 / 本机）（每天 / 每月…）」，能逐个移出。
- **「测一下」说清什么时候恢复**：限流或额度用完时，给出恢复时间：上游的 `Retry-After` → 免费池对这家的冷却 → 这家套餐用量里用满了的窗口最晚的重置时间。都不知道就不说，不猜。
- **免费池全部失败时说该怎么办**：最早哪家几点恢复（北京时间）；现在要用就换计费或订阅的模型；或去「免费额度」再领一份。

**没做的**：dsh 每个新会话会用当前模型生成一次标题。dsh-connect-workbuddy 把它改走 0 积分的轻量模型；我们的请求直连引擎、不经过守护进程，拦不到这一步，所以没做。

### 14.36 只看免费模型；「计费」但先扣赠送额度（0.33.1）

用户实测 0.33.0 的反馈：模型太多看着乱，想一键只看免费的；硅基流动是冲着免费额度注册的，模型却写「计费」，摸不着头脑；读数里的花费是不是真的、算不算在免费额度里。

- **只看免费模型**（`config.dshFreeOnly`，`POST /control/dsh/free-only`）：dsh 的模型选择器是 dsh 自己的，插件加不了按钮；开关放在**输入框旁读数的面板里**（就在模型选择器左边）和「免费额度」卡片里。打开后写进 dsh 的只有免费池、免费模型、本机模型；计费、订阅、扣积分的先不放（统一端点照样能用，其他软件不受影响）。没手动勾选过的来源放它全部免费模型，不按默认每家 5 个截断。
- **「计费 · 先扣赠送额度」**：官方写明计费先扣赠送额度的平台（`KeyProvider.giftFirst`，目前只有硅基流动：「对应的费用将优先从赠送额度中进行扣减」，docs.siliconflow.com/cn/faqs/billing-rules，2026-11-17 核实），收费模型的名字写「计费 · 先扣赠送额度」，读数面板里说明「先扣赠送额度，用完才扣充值的钱，实际以官网费用账单为准」。没有官方说明的平台不这么写。
- **读数面板拆开 token**：这个模型最近 24 小时的输入（其中缓存）和输出 token，并说明 dsh 每走一步都会把整段对话重发一遍，所以输入涨得快、缓存部分通常便宜。
- **硅基流动的余额兜底停掉**：`/v1/user/info` 官方已停用（2026-11 实测 410，没有替代接口）。它进免费池的只有官网价格为 0 的模型，不靠余额兜底。余额兜底只剩 DeepSeek。

### 14.37 默认不放收费模型；免费池严格把关（0.33.2）

- **dsh 默认只放不花钱的模型**（`safePick`）：计费、含计费的一个都不放；「选模型」里标「收费」，亲手勾时弹确认；「全选」只选免费的；勾过的全下线时退回安全默认。订阅、扣积分的照常放（不另外花钱），「只看免费模型」开关下也不放。
- **免费池把关**：智谱、星火、千帆、混元查不到官方免费依据，白名单清空，不自动进池。按名字或价格看似免费的模型列在「可能免费、待你核对」里，附官网链接，用户确认后才进池。手工登记的白名单超过 90 天没复核就失效；OpenRouter 要求价格每一项都是 0。
- 维护脚本 `probe-catalog.mjs` 发版前对照硅基流动官网价格页逐个复核白名单（展示价、输入价都必须是 0）。

### 14.38 免费池和签到打通；免费池规则公开；AMD Token Lab（0.34.0）

用户的要求：免费池登录后如需签到或每日登录领积分，就自动到签到去；签到的如有免费模型，也自动进免费池；免费池要公开透明。另加 AMD 国际版。

- **按公司配对**（目录 `brand`）：同一家的签到和 API 额度互相提示。商汤（小浣熊 ↔ 日日新）、字节（豆包、Trae ↔ 火山方舟）、腾讯（WorkBuddy ↔ 混元、TokenHub）、阿里（Qoder ↔ 百炼、魔搭）、百度（DuMate ↔ 千帆）、讯飞（AStudio ↔ 星火）。
  - 免费额度列表每一行下面写「同一家还有：XX（在签 / 没加签到 / 在免费池 / 还没领）」。
  - 签到卡片「这台还能签」：接入了同一家 API 的，提示「你接入了同一家的 XX；签到另送积分，只能在它自己的软件里用」。
- **要签到才有的 API 额度**（目录 `needsCheckin: <签到项>`）：当天签到成功（`signed` / `already`）才进免费池，没签上显示「今天还没签到，签上才进池」；签到卡片提示「免费池里的 XX 要每天签到才有额度」。每次签到完重新同步。目前目录里还没有这样的额度，机制先备好，发现了就在目录里加一行。
- **签到的积分能不能进免费池**：目前接入的签到积分都只能在各家自己的软件里用，没有官方 API，所以不进（接它们就要走私有接口）。哪天某家的签到额度能经官方 API 用，目录里给那份 API 额度写 `needsCheckin`，就会自动进池。
- **免费池规则（公开透明）**：卡片里一段可展开的规则，写明什么算免费、收费模型永远不会自己进、哪些要你确认、名单 90 天失效、要签到的当天签上才进、排序和冷却、余额兜底、记录了什么（只在本机内存，不记对话内容）。
- **AMD Token Lab（国际版）**：`https://api.tokenlab.amd.com/v1`（OpenAI 兼容，不带 key 回 401，2026-11-18 实测），key 在 notebooks.amd.com/tokenlab（AMD AI 开发者计划 Global 登录）。开发者计划送点数，不用绑卡；目录里按 `account` + `confirm`（「我的 AMD 账号没有绑定付款方式」）。国内的 AMD Token Factory（developer.amd.com.cn/radeon/api/v1）没加。

### 14.39 免费额度不换算成钱（0.34.1）

用户的要求：「免费池的，都不要换算成钱，只提供原模型提供的免费积分数量。换算成钱有点多此一举。」

- 目录去掉 `cny`（折合人民币）字段；老目录里带的，读的时候丢掉（`parseCatalog`）。
- 页面、命令行都只写平台给的原始数量（`amount`）：「每天约 2000 次」「1 亿 Token」「每月 10 元」（代金券本来就按元发，这是平台的原始单位）。
- 概况行不再算「还能领的约 ¥X」，只写「还有 N 份可领」；列表同一状态里按「不扣钱的在前、其余按目录顺序」，不按折合金额排。
- §14.25 里关于「折合人民币」「按折合金额排序」的描述以本节为准。
- 不受影响：余额兜底提醒里的充值余额（那是平台账户里真实的钱，不是换算）、读数面板里的 token 数。

### 14.40 怎么知道免费额度过时、失效了（0.35.0）

用户问：免费额度怎么知道是否过时、是否失效，产品有没有检查机制。以前只有：到期自动隐藏、逐个登记的名单 90 天失效、每天拉新目录、OpenRouter 实时看价格、限流冷却、DeepSeek 余额兜底，外加一个要手动跑的维护脚本。补上三样：

1. **每天自动体检目录**（`.github/workflows/catalog-check.yml`）：每天北京时间 09:30 在 GitHub Actions 上跑 `scripts/probe-catalog.mjs`：接口地址、领取链接、硅基流动免费名单对照官网价格、已过期还没删的、超过 60 天没核实的。有问题就开一个 `catalog-check` 标签的 issue（已有没关的就追加评论）。国外机器连不上国内网站只记警告，不开 issue；本机跑设 `PROBE_STRICT=1` 当成出错。第一次跑就抓到「蚂蚁百灵 Ling-3.2-flash 限时免费」已过期没删，已删。
2. **每条标「核实于 N 天前」**：60 天起标黄「待重新核实」；90 天起标红「核实已超过 90 天，已移出免费池」，并且真的不进池。适用于所有类型（账号级、名单、名字规则），只有平台接口实时标价的（`priced`，如 OpenRouter）不靠我们核实、不受限。
3. **用真实请求判断还在不在**（`PoolState.health`、`suspect`）：
   - 每家每天（北京时间）经引擎的请求成功 / 失败次数，留 8 天；每条额度显示「最近 7 天：成功 N 次 · 失败 M 次」。免费池、组合的外壳不算，里面真正调用的模型各记一笔。
   - 免费池请求遇到「额度可能没了」的失败（`isGoneFailure`：401、402、非限流的 403、余额不足 / 要付费 / 免费档结束），这家马上标「可能失效了」并移出免费池。429（限流、今天次数用完）、404（单个模型没了）、5xx 只冷却或换下一个，不算。
   - 在免费池里的来源连续 3 天只有失败、没有一次成功，也标「可能失效了」（每 30 分钟和余额兜底一起检查）。
   - 卡片里写原因，按「再试一次」放回免费池，之前几天的失败清零重新看。

### 14.41 补免费来源；免费池按每家限速走（0.36.0）

参考同类开源项目 free-claude-code（AGPL，只借鉴提供商清单，没有拷代码）的提供商清单，逐个核实后：

**加 6 家**（不带 key 时对话接口回 401 / 403 / 404，2026-11-19 实测）

| 来源 | 地址 | 怎么证明免费 |
|---|---|---|
| Kilo Gateway | `api.kilo.ai/api/gateway` | `priced`：模型列表每个模型带价格和 isFree，价格每一项都是 0 才算 |
| ZenMux | `zenmux.ai/api/v1` | `priced`：平台在展示名上自己标「(Free)」（`KeyProvider.freeLabel`） |
| OrcaRouter | `api.orcarouter.ai/v1` | `pattern`：官方模型页写明 orcarouter/free 和 -free 结尾的价格为 0 |
| SambaNova Cloud | `api.sambanova.ai/v1` | `account` + 确认：官方文档「没绑付款方式就是免费档」 |
| Hugging Face Inference Providers | `router.huggingface.co/v1` | `account` + 确认：官方价格页「免费用户每月 0.10 美元、不能按量付费」，PRO 会超额扣钱 |
| Ollama Cloud | `ollama.com/v1` | `account` + 确认：免费计划不用绑卡，按 GPU 时间限量 |

**不加**：Cerebras（不用绑卡的免费档 2026-07 已取消，现在要绑卡）、TokenRouter（不带 key 查不到任何信息，核实不了）、LLM7（没有 0 价模型）。

**免费池按每家限速走**
- 目录可以写 `limits: { rpm, concurrent }`（每分钟请求数、同时进行数）：OpenRouter 免费模型每分钟 20 次（官方），Ollama Cloud 免费计划同时 1 个。守护进程在内存里记每家最近一分钟发了几次、正在进行几个（`RateLimiter`），满了就先跳过它试下一家；全被跳过就照原顺序，让上游自己回应。
- 分清两种 429（`rateCooldown`）：上游给了 `Retry-After` 就照它（至少 10 秒）；报错说的是每分钟限速、又没提每天，冷却 1 分钟；今天 / 本月的额度用完才冷却到重置时间。以前一律冷却到重置时间，每天重置的免费档撞一次每分钟限速就要等到第二天。

### 14.42 「测一下」能通、dsh 里却用不了：查原因、自动去掉（0.37.0）

用户在 VPS 上实测：Groq、OpenRouter、硅基流动的几个模型「测一下」又通又快，在 dsh 里对话却失败；免费池（会自动换下一个）能用。三个原因：

| 报错 | 原因 | 修法 |
|---|---|---|
| Groq 400「max_tokens 必须 ≤ 16384」 | 我们没把每个模型的最大输出告诉 dsh，dsh 按默认发了更大的 max_tokens | 模型列表里读 `context_window` / `context_length`、`max_completion_tokens` / `top_provider.max_completion_tokens` / `max_output_tokens`，作为 `contextWindow`、`maxTokens` 交给 dsh；真实请求报出来的上限优先；免费池和组合转发时按成员上限压 `max_tokens`（`capTokens`） |
| OpenRouter 401「Missing Authentication header」 | 存的 key 填错了（不是 sk-or- 开头）；我们验 key 只拉模型列表，而 OpenRouter 的列表谁都能拉，所以没拦住（**我们的 bug**，魔搭、ZenMux、Kilo、OrcaRouter 等同理） | 拉完列表再用这把 key 请求一个不存在的模型（`authProbe`）：key 对回 400 / 404，key 错回 401 / 403，不花额度。魔搭先校验模型名，改用列表里一个真实（免费）模型、1 个 token（`probeRealModel`）。每 30 分钟复查已存的 key，被拒就记 `keyInvalid` |
| 硅基流动 DeepSeek-R1-0528-Qwen3-8B 400「该模型不支持函数调用」 | 模型本身不支持工具调用，而 dsh 每次都带工具 | 记成用不了，从 dsh 模型列表和免费池去掉 |

**自动学会哪些模型在 dsh 里用不了**（`src/daemon/model-health.ts`，`<home>/model-health.json`）
- 守护进程每 5 分钟读一遍引擎失败日志（启动 30 秒后先读一次），认出：不支持工具调用、模型不存在 / 下线 → `broken`；报出输出上限 → `maxTokens`；key 不对 → `badKeys`。限流、5xx 这类会自己好的不学；免费池、组合、同名切换这些外壳不学。
- 引擎配置里：`broken` 的模型不放（用户打开「也显示用不了的模型」时放，名字后标「用不了」，免费池照样不用）；`badKeys` / `keyInvalid` 的来源整家不放，来源一行写「这把 key 不对……重新填一把」。重新填 key 验过就清掉。
- 页面「在 dsh 里用不了的：N 个模型、M 家 key 不对」：每个写原因，可以「恢复」；开关「也在 dsh 的模型列表里显示它们」。
- **「测一下」和 dsh 的真实请求一样带一个工具**：不支持工具的模型当场测出来、记下并去掉；测出 key 不对、输出上限，也当场记下，并说清楚怎么办。

### 14.43 主动体检：没用过的模型也先测一遍（0.38.0）

用户问：我只测了这几个，其他 30 多个、没测过的怎么办。§14.42 是等用户在 dsh 里撞上才学会；这里改成主动查。

- **范围**：没填 key 的来源不进 dsh，不会出问题；要管的是已接入来源里还没用过的模型。
- **怎么测**（`Daemon.sweepModels`）：对引擎里登记的每个模型，用和 dsh 真实请求一样的方式（带一个工具、`max_tokens` 256）发一句短话，就是「测一下」那一套：测通记 `verified`（时间）；测出不支持工具 / 模型没了 / key 不对 / 输出上限，按 §14.42 记下并去掉；限流、超时、5xx 记「这次没测成」，下次再测。
- **只自动测免费的**：花费类别是免费或本机的才测；收费模型一个都不自动测（不替用户花钱），数量记在 `paidSkipped`，页面提示「要测就手动点『测一下』」。
- **节奏**：同一家连着测隔 3 秒、换一家隔 0.5 秒，一次最多 80 个；测完一次性同步，不是每学到一个就同步。
- **什么时候测**：守护进程启动 10 分钟后一次，之后每 24 小时；填了新 key（含手动加的来源）3 秒后只测这一家；页面「现在全部检查一遍」。
- **页面**：「模型体检」卡片写上次结果（测了几个免费模型、几个能用、几个用不了、几个没测成、几个收费的没自动测）；进行中显示「正在体检：N / M（当前模型）」。

### 14.44 设置页的「点个星」按钮（0.38.0）

用户说：下载的人多，点星的人少。设置页最上面靠右放一个小按钮：GitHub 的星形图标（Octicons star，MIT）加「觉得好用？去 GitHub 点个 Star」。

- **只是打开仓库页**（`https://github.com/AIcivilization/dsh-model`），用户在 GitHub 上自己点 Star。点星要用户自己的 GitHub 登录，插件不拿、不代点。
- **不加出网请求**：不调 GitHub 接口，也不显示星数，所以 EGRESS.md 不用改。
- **位置**：页面最上面、横幅之前，小号次要按钮，不挡别的内容；每次打开设置都看得到。

### 14.45 中国电信星辰：TeleAI 模型来源 + TeleAgent 签到（0.38.0）

用户要求：加上 agent.teleai.com.cn/teleagent 的模型选择和签到。查下来是两样东西：

- **TeleAgent（星辰超级智能体）**是网页版和桌面版的智能体产品，用自己的积分（套餐按月发，积分福利社每天可领 100）。积分只能在 TeleAgent 里用，没有对外 API。让 dsh 用它的模型就要走它的私有接口，和 Qoder、Trae、小浣熊一样**只签到**（§1.2）。
- **TeleAI 开放平台**（天翼 AI，console.teleai.com.cn）是同一家的官方 API，用 API key。这就是 dsh 里的「模型选择」。

**模型来源 `teleai`**（`src/integrations/apikeys.ts`、`src/sources.ts`）：
- 地址 `https://api-maas.teleai.com.cn/v1`，国内直连。官方文档只写了 Responses 协议（`/v1/responses`）；实测 `/v1/chat/completions` 和 `/v1/models` 也在（不带有效 key 回 401「协议入口 API Key 无效」），所以照常走引擎的 OpenAI 兼容接入。
- 内置模型 `Xing4.0-29B-A4B`（列表拉不到时用它验证 key）。
- 没找到免费额度，只有付费 Token 套餐，所以算「需付费」，不进免费池。
- `model-health` 的 key 不对识别多认一种中文写法「Key 无效」。

**签到 `teleagent`**（`src/checkin/ext/providers/teleagent.js`，§14.30 的手动凭据，多账号）：
- 接口是网页自己用的，前缀 `https://agent.teleai.com.cn/superCowork/sapi`，认证请求头 `x-token`（网页 Cookie 里 x-token 的值，不用带 Cookie）。
- `GET /user/portal/companyStore/v3/checkDayTask` 列福利社活动；每日积分那项 `action_type=api`、`jump_url` 是 `checkTask?type=daily_login`，`action_status` 为 incomplete / not_joined 能领，completed 今天已领。
- 领取就是对 `jump_url` 发 GET（网页的「领取」按钮也是这样）；已领过再发也只回 200、data 为空，所以领完再查一次活动状态来确认。
- 余额读 `GET /user/portal/companyStore/userCenter` 的 `current_points_balance`。
- 401 或 code 4001 = 登录失效，按「要重新登录」报，不按故障重试。没有续期接口，网页上退出登录或过期后要重新复制 x-token。
- 领取地址是服务端给的，只认本站的相对路径，免得把 x-token 发到别的网站。
- 桌面版（com.teleai.superagent）在本机的数据目录没找到登录信息，所以不做「从本机读取」。

### 14.46 小浣熊改用 xhx_token（0.38.1）

用户反馈（2026-11-20）：浏览器 Cookie 里找不到 `raccoon_refresh_token`，只有 `xhx_token`，填进去签到失败。

在用户自己登录的网页里看：小浣熊现在走 IAM 登录，Cookie 里只有 `xhx_token`。它是 access token（JWT，签发起 30 天有效），`Authorization: Bearer <xhx_token>` 直接能调 `/auth/v1/user_info`、`/points/v1/balance`、`/points/v2/bills`，账单里 `daily_grant` 的写法没变。页面上看不到 refresh token，也就没法续期。旧代码把它当 refresh token 去调 `/auth/v1/refresh`，所以失败。

- **凭据栏改成 `xhx_token`**（必填）。直接当 Bearer 用，不调续期接口。
- **兼容**：以前存的 `refresh_token` 账号照旧续期；如果 `refresh_token` 栏里填的其实是 JWT（就是这次用户填进去的 xhx_token），按 xhx_token 处理，不用重填。
- **到期**：读 JWT 的 `exp`。已经过期就按「要重新登录」报（不按故障重试）；剩不到 5 天时，签到结果后面加一句「xhx_token 某天到期，记得重新复制」。
- 代码在 `src/checkin/ext/providers/xiaohuanxiong.js`（`accessTokenOf`、`isJwt`、`jwtExpiry`）。

### 14.47 签到提示一天只弹一次（0.38.2）

用户反馈：「已经签到」的提示总弹出来，每天第一次打开时弹一次就够了。

原来的机制：右下角提示（`CheckinNotice`）每 15 分钟拉一次 `/checkin`，用「日期 + 每家的 id=状态」当 key，key 和上次点「知道了」时存的不一样就再弹。所以当天任何一家状态一变（Qoder 10:01 才开放、失败后重试成功、新加一个账号），都会再弹一次；不点「知道了」就一直挂着，下次打开 dsh 还在。

现在：
- **只按日期记**：当天第一次有签到结果（等开放的不算）时弹出，**一弹出就把日期存下**，不用点「知道了」。
- 弹出后内容固定在那一刻，当天后面的变化不再弹，到设置页「每日签到」卡片里看。
- 旧版本存的「日期:各家状态」按冒号前的日期认，升级后当天不会多弹一次。
- 存在页面的 localStorage 里：dsh 桌面版和浏览器里的 dsh 各算各的。

### 14.48 豆包拿掉了「每日签到」（0.38.3）

用户反馈（2026-11-21）：豆包签到也出问题。

用户在内置浏览器登录豆包、本机豆包电脑版的登录，两边实测结果一样：
- 任务面板 `POST /alice/ug/campaign/v3/detail/`（`pc_incentive_task_mvp_v3`）里已经没有 `task_kind = daily_signin` 了，只剩 6 个 `chat_activity`：「每日完成一项工作任务」、选工作领域、生成文档 / 表格 / PPT、设定时提醒。都要真做任务才给，不是签到。v2 活动组也一样。
- 网页代码里签到改成了侧边栏弹窗：服务端推送签到提醒（`ug_checkin_remind`），用户点弹窗按钮才调 `landing/checkin`，`scene` 由推送带来。拉弹窗的 `POST /alice/ug/campaign/landing/get` 对这个账号返回空（`landing_cards` 为空）。自己猜 `scene` 去调 `landing/checkin` 回「系统错误」。

所以豆包目前没法自动签。以前的处理是抛错：记成失败、每小时重试、页面红字、提示弹出。现在：
- 签到结果多一种状态 **`none`（今天没有签到活动）**：不算失败，当天不再试，签到卡片里灰字显示原因，算进「已完成」，不催「一键签到」。
- 豆包的任务面板里找不到每日签到时返回 `none`。登录过期、接口异常还是按失败处理。
- 以后豆包把签到放回任务面板（`daily_signin` 再出现），不用改代码就会照常签。
- 其他几家以后遇到「这个账号没这个活动」也可以用 `none`。

### 14.49 并发写入不丢改动（整体加固，不加功能，0.38.4）

用户要求通读全部代码，不加新功能，把现有的做扎实。基线：类型检查、全部测试通过，生产依赖无已知漏洞，dist 与源码一致。找到并修掉的问题：

- **锁在同一进程里不互斥**：`withLock` 发现锁文件里是自己的 pid，就当成「上次留下的过期锁」删掉直接进去。守护进程里页面操作（开关来源、改组合、改免费池设置）和定时同步（`resync`）经常同时发生，两边同时「读 config → 改 → 写」，后写的把先写的盖掉（比如刚关掉的来源被同步写回成开着），而且先结束的一方会把还在用的锁删掉。现在：同一进程里排队一个一个来（`util/serial.ts`），同一条调用链里嵌套调用直接跑（`AsyncLocalStorage`）；跨进程照旧用锁文件。
- **secrets.json 的读改写不排队**：填 key、删 key、OpenCode key、Qoder / 豆包 / OfficeAce 账号、手动签到凭据（JS 那边的 `checkin-secrets.js`）各自「读整份 → 改一块 → 写整份」。签到时 OfficeAce 写回**只能用一次的续期令牌**，同时用户在页面上填 key，就会丢掉其中一方；丢的是续期令牌的话，这个账号只能重新登录。现在全部走 `updateSecrets` / `editSecrets`，同一个文件排在一条队上（TS 和 JS 共用）。
- **secrets.json 读不懂时当成空的**：手动签到凭据那边 JSON 解析失败就返回 `{}`，下一次写会把整份文件盖成只剩签到凭据，各家 key 全丢。现在只有文件不存在才当空的，读不懂就报错、不写。
- **模型目录被刷新盖掉**：定时刷新逐家拉模型目录要一阵子，期间新填的 key 写进目录，刷新结束后用旧的整份目录写回，新 key 显示 0 个模型，要等半小时下一轮。现在刷新只记结果，最后排队合进最新的目录，而且只在「用的还是同一把 key」时才合（期间换了 / 删了 key 的不合）。
- **签到可能同时跑两遍**：`checkinNow` 先 `await checkers()` 再占位，自动签到和手动点同时来会各跑一遍。现在先占位再取。签到结束写文件时以最新的文件为底，签到期间开关「自动签到」不会被盖回去。
- **免费池的同时进行数会漏**：开始试某家时 +1，成功、失败才 -1；客户端中途取消（dsh 里点停止）时两样都不发生。有「同时最多几个」限制的那几家，取消几次后就一直被当成「满了」跳过，直到守护进程重启。现在 `runCombo` 在取消时发 `onAbort`，免费池把数还回去。
- **流式转发收尾**：WorkBuddy 上游在已经发过 `[DONE]` 之后出错，连接不会被关上，客户端挂住。现在都会关。
- 去掉编译器报的几处没用的 import / 变量。

新测试 `tests/unit/concurrency.test.ts`：同时写 key、各种签到账号、OfficeAce 续期、手动凭据，全部保留；同进程三个 `withLock` 同时只有一个在里面、嵌套不卡死；取消请求时发 `onAbort`。前两条在旧代码上会失败。

### 14.50 推理强度：同步时保留用户在 dsh 里开的推理等级（0.38.5）

GitHub issue #1「推理强度怎么设置」（只有标题）。

查下来：
- dsh 0.2.2 的规则：自定义 provider（dsh-model 写进 `cordis.patch.yml` 的 `llm-pi-ai.providers.dsh-model*`）的模型，没有 `reasoningEfforts` 就当成不会推理，模型选择器里没有推理等级，也不发 `reasoning_effort`。dsh-model 写的模型只有 id、名字、上下文、输出上限、模态，所以全都调不了。
- dsh 自己给了入口：「设置 → 模型 → 编辑 provider → 自定义设置 → 模型选项 → 推理等级」，写回同一个 provider 的 `models[].reasoningEfforts`。
- 但 dsh-model 每次同步（启动、开关来源、每 30 分钟刷新目录）都把整个 provider 节点换成新的，用户开的等级最迟半小时就没了。这才是用户怎么设都没用的原因。

改动：
- `upsertProvider` 写之前先读旧节点，按模型 id 把用户设的 `reasoningEfforts`、`compat` 带到新节点；provider 上的 `reasoning`（默认等级）、`compat` 也带上。dsh-model 自己给了值的字段以 dsh-model 为准。模型下线了，它的设置跟着去掉。
- 不替用户自动声明推理等级：各家接口对 `reasoning_effort` 支持不一，而且 dsh 对声明了推理的模型会把系统提示改用 `developer` 角色发，有的上游直接拒绝，自动打开可能把现在能用的模型弄坏。要不要开、开哪几档，由用户在 dsh 里按模型决定；这次只保证开了不会被冲掉。
- README（中英）写明设置路径。

### 14.51 Ollama / LM Studio 地址可改（0.38.5）

GitHub issue #2（sirius0427，2026-11-15）：自建的 LM Studio 和跑 dsh 的不在同一台机器，写死 127.0.0.1 不合适。

以前：Ollama 认 `OLLAMA_HOST` 环境变量（守护进程由系统服务拉起，平时拿不到），LM Studio 固定 `http://127.0.0.1:1234/v1`。

现在：
- 地址存在 `$DSH_MODEL_HOME/local-servers.json`（`{ "lmstudio": "http://192.168.1.20:1234/v1" }`），没写的用默认。`localServers(home)` 给出实际地址，检测、引擎上游、来源列表都用它。
- 填法宽松：`192.168.1.20:1234`、`http://host:1234`、`http://host:1234/v1` 都行，自动补 `http://` 和 `/v1`；只认 http / https，不收带账号密码、查询串的地址。和默认一样就当成恢复默认。
- 检测结果里记下问的是哪个地址。地址改了、还没检测过新地址时，旧地址的模型不接进引擎，来源也不显示在运行，免得把旧机器的模型名指到新机器上。改地址时马上检测一次，变了就同步。
- 别的机器的检测超时 4 秒（本机 1.5 秒）。测试环境的「不看本机」开关只跳过默认地址，用户填的照问。
- dsh 里的分组名带上那台机器（`LM Studio（192.168.1.20:1234）`），本机的照旧是「（本地）」。
- 入口：设置页来源里 Ollama / LM Studio 那行的「改地址」（留空恢复默认）；命令行 `dsh-model source base ollama|lmstudio <地址|default>`；控制接口 `POST /control/sources/<id>/base {base}`。
- 连不上时的提示分本机和别的机器：别的机器的 LM Studio 要在 Developer 里启动服务并勾上「Serve on Local Network」，Ollama 要用 `OLLAMA_HOST=0.0.0.0` 启动，并放行防火墙端口。
- 不加 API key：LM Studio、Ollama 默认不要 key；需要 key 的网关用「+ 手动添加来源」。

### 14.52 Trae 签到认 Trae CLI 的登录（0.38.6）

GitHub issue #3（boyingliu01，2026-11-25，附定位和补丁）：装了 Trae CLI（`trae-cli` / `traecli`）并已登录，签到卡片里却完全没有 Trae，连失败记录都没有。原因是找 Trae 登录只看桌面 App 的 `storage.json` 和旧的 `~/.trae*/trae-jwt-token`，新版 CLI 的登录在 `~/.trae/cli/auth.json`（明文 JSON），一份都没找到，Trae 就不出现。

改动：再读 `~/.trae/cli/auth.json`、`~/.trae-cn/cli/auth.json` 的 `trae.access_token`、`trae.user_id`、`trae.personal_device.device_id`，和桌面 App 的登录一起按账号去重、挑没过期的。签到请求不变。

和「不导入 CLI 登录」（§1.2）不冲突：那条是不把 CLI 的续期令牌复制过来接模型，因为续期令牌会轮换，两边会互相踢掉。这里和桌面 App 一样，每次签到现读 access token、不落盘、不续期，`refresh_token` 根本不读，CLI 的登录不受影响；令牌过期了由 CLI 自己续，下次签到读到新的。只用于签到，不接 Trae 的模型（§1.2 照旧）。

海外区（`region` 不是 CN）的 CLI 登录不当成签到账号：签到接口在 api.trae.cn，签不了，只会天天记失败。登录过期的提示加了一句「用 Trae CLI 的话运行一次 trae-cli」。

### 14.53 智谱：补上 /models 不列的免费档，不再按名字猜 flash（0.38.8）

GitHub issue #5（yan896455089-glitch，2026-12-03）。2026-12-03 在智谱官方价格页（open.bigmodel.cn/pricing）复核：
- 免费的只有 **GLM-4.7-Flash**（文本，200K）和 **GLM-4.6V-Flash**（视觉），含缓存。
- **GLM-5.3-Flash**（输入 0.8 / 输出 2.8 元每百万，限时五折）、GLM-5.3-FlashX、GLM-4.6V-FlashX 名字带 Flash，但都收费。
- issue 里另列的 GLM-4.5-Flash、GLM-4-Flash-250414、GLM-4.1V-Thinking-Flash 在价格页上找不到，不登记。

两个问题：
1. **免费档列不出来**：智谱的 `GET /models` 只返回收费模型，两款免费的不在里面，但直接调用能用。拉到了列表就不会用内置模型，所以免费池永远收不进智谱的免费档。
2. **按名字误标**：`freeRe: /flash/i` 把 glm-5.3-flash 系列标成「可能免费」，进了「可能免费、待你核对」，用户照名字确认就会把收费模型放进免费池。

改动：
- `KeyProvider.unlistedModels`：官方在卖、列表里却没有的模型，拉完列表后并进去（`withUnlisted`，不重复）。智谱是 `glm-4.7-flash`、`glm-4.6v-flash`。
- 智谱的 `freeRe` 改成只认这两款的全名。规矩：`freeRe` 按官方价格页写死名字，不按 flash / lite 之类的字样猜。
- 目录：`zhipu-flash` 的 `freeModels` 回填这两款，`verifiedAt` 写 2026-12-03，目录 `updatedAt` 改成 2026-12-03，好让缓存的旧目录被换掉（远程目录跟着 npm 发版更新）。
- 「可能免费、待你核对」的说明和确认框里加一句：名字不能当依据，带 free / flash / lite 的收费模型越来越多。
- 已接了智谱 key 的用户：下一轮刷新模型目录（30 分钟内）会按新规则重新标，5.3-Flash 系列不再显示成可能免费。

### 14.54 硅基流动 GLM-5.3-Flash 移出免费池；目录体检改读实时价格（0.38.9）

GitHub issue #4（目录体检机器人，`scripts/probe-catalog.mjs`）报硅基流动 6 个白名单模型「有价格」。2026-12-03 在官网价格页（siliconflow.cn/pricing，展开全部）逐个核对：
- **zai-org/GLM-5.3-Flash 真的收费了**：限时免费结束，输入 0.8 / 输出 2.8 元每百万（缓存命中 0.23）。它还在 `siliconflow-free` 的白名单里，免费池会把请求发过去、扣实名送的赠金或余额。已移出。
- 其余 5 个（Qwen3.5-4B、Qwen2.5-7B-Instruct、GLM-Z1-9B-0414、DeepSeek-R1-0528-Qwen3-8B、Hunyuan-MT-7B）页面上仍是「免费」，是**误报**。

误报和漏报都出在体检脚本读价格的方式：
- 它从 `"modelName":"<id>"` 往后 4000 字里找 `"price"`，可模型自己的 `pricing` 数组在 `modelName` 前面，往后读到的是下一个模型的价格（Qwen3.5-4B 读到了 Qwen3.5-9B 的 12）。
- 模型对象里的 `pricing` 本身也是旧数据：GLM-5.3-Flash 收费后那里还写着 0，按它读就会漏掉真收费的。
- 页面表格显示的是另一份**实时价格表**：`{"playgroundName":<模型>,"componentCode":"input-tokens"|"output-tokens",…,"realTimePriceCnyUnit":"元/千 token"}`。体检改成读它，输入、输出都必须是 0；表里找不到这个模型也算有问题。

目录同时：`siliconflow-free` 的 `verifiedAt` 改成 2026-12-03；删掉 11-30 已过期的百度千帆代金券；`updatedAt` 改成 `2026-12-03 17:00`。0.38.8 已经带着 `2026-12-03` 发布，日期相同不会替换缓存（按字符串比大小），所以带上时刻。

### 14.55 免费名单的实时价格兜底：只减不加（0.38.10）

用户问「免费目录的模型难道不是实时的吗」。答：每家有哪些模型是实时的（每 30 分钟拉一次）；哪些算免费分三种，`priced`（平台接口实时标价）是实时的，`account`（账号扣不到钱）不看单个模型，`list`（人工对照价格页登记的名单）是写死的，随 npm 版本更新。

`list` 的缺口：平台结束限时免费后，用户有赠金或余额的话请求照样成功，余额兜底（只有 DeepSeek 能查）、报错移出（402 / 余额不足）、连续失败都抓不到，要等我们改目录、发版本才停（§14.54 硅基流动 GLM-5.3-Flash）。用户要求：宁可少用，也不错用。

做法（`src/free/live-price.ts`）：
- 守护进程启动 3 分钟后、之后每 12 小时，读一次有实时价格的平台的价格页（目前只有硅基流动：`siliconflow.cn/pricing` 里页面表格用的实时价格表，见 §14.54），不带 key。
- 目录里这家 `pool=list` 的每个名单模型：输入、输出价格都读得出来而且都是 0 才留下；有一项不是 0、读不出来、或者价格表里找不到这个模型，就拿掉。结果存 `<home>/free-live-prices.json`。
- `loadCatalog` 读目录时把拿掉的模型从 `freeModels` 里去掉，免费池、dsh 里模型名的「免费」、页面都跟着变；结果有变化就重新同步。检查本身用 `loadRawCatalog`（目录原样），这样价格变回 0、重新出现在价格页上时能放回来，回到目录本来的说法。
- **只减不加**：价格页上别的免费模型不会因此进池，还是要我们核实后写进目录。
- **读不懂不下结论**：价格页打不开、HTTP 出错、或者读出来的模型少于 20 个（多半改版了），这次不改，保留上一次的结果，记一笔 `failed`。改版的情况由每天的目录体检（GitHub Actions）在我们这边发现。
- 页面：免费额度条目下写「每 12 小时核对一次官网实时价格，上次 …」；拿掉了的用警示色列出模型和价格。「免费池规则」里加了这一条。

### 14.56 能查实的就自动查，查不实又不是必须的就不要；用户自己加的不动（0.38.11）

用户提出三条原则：
- 以前定的规矩不对就改，查清楚了才是替用户着想；
- 查不实、只能写死的东西，看是不是非有不可，不是就去掉（宁缺毋滥）；
- 我们这边去掉的，只是我们自己的判断和担保，用户自己加的、设的一样不动。

用户自己加进免费池的模型查出收费时：保留，并且提醒（用户选的，没有选自动拿掉）。

**一、推理强度：改掉 §14.50「不替用户自动打开」，改成查实了就开、出错就收**

§14.50 当时的担心是：打开推理后，dsh 会改用 `developer` 角色发系统提示，上游不认就会坏。这次查清楚了：
- dsh 0.2.2（pi-ai）对 `127.0.0.1` 的 provider，开了推理就把系统提示改成 `developer` 角色，同时发 `reasoning_effort`（档位名映射到 `reasoningEfforts` 里写的值）。`reasoningEfforts` 是字典，比如 `{low: low, high: high}`。
- 引擎（CLIProxyAPI 8.0.13）实测会把 `developer` 角色和 `reasoning_effort` 原样转给 openai-compatibility 上游。但模型没声明 `thinking.levels` 时，它会压档位：`max`、`xhigh` 变成 `high`，`none` 变成 `low`。声明了以后原样透传（`low`、`high`、`max` 都实测过）。
- dsh 的 `compat.supportsDeveloperRole` 是可以设的开关。设成 `false`，系统提示就照旧用 `system` 角色。

所以风险可以去掉，不必因为有风险就不做。做法：
- 档位来源只有两种，都是查实的：
  - WorkBuddy 实时目录里写明的 `supportedEfforts`；
  - 每天体检时实测的（只测免费模型，不替用户花钱；一个月重测一次，每次最多 20 个）。实测方法：同一道要想一想的题，`reasoning_effort` 分别用 `low` 和 `high` 各问一次。`high` 的思考量至少 50 token，且是 `low` 的 1.5 倍以上（或者 `low` 完全不想），才算认档位，声明 `low`、`medium`、`high`。能用但两档没区别的记 `none`，不声明（档位是假的，宁缺）。思考量优先看 `usage.completion_tokens_details.reasoning_tokens`，没有就按 `reasoning_content` 的长度估算。
- 声明的地方有两处：
  - 引擎：模型的 `thinking.levels`，免得档位被压；
  - dsh：模型的 `reasoningEfforts`。provider 上同时写 `compat.supportsDeveloperRole: false`，只在有模型开了推理时才写。
- `auto/` 同名切换只声明每家都有的档位；免费池 `free/*` 和组合不声明，因为成员不一样。
- 出错就收：真实请求里上游回 400、并且报错里说不认推理参数，模型健康就记成 `rejected`。我们开的档位在下一次同步时收回；用户自己开的不动，只在「模型体检」里提醒去 dsh 里关。
- 分清谁开的：`state.dsh.autoReasoning` 记 dsh-model 上次写进 dsh 的档位。同步时，旧节点里的档位如果和记的一样，就是我们的，换成这次查到的，查不到就去掉；如果不一样，就是用户在 dsh 里改的，原样保留，记进 `userReasoning`。升级前就有的档位（没记过账）一律当成用户的。兼容开关以用户在 dsh 里设的为准。

订阅模型（引擎原生 OAuth）不经过这里，这次没动。

**二、查不实的写死项**
- **Gemini**：原来按名字里有没有 "flash" 认定免费（`pattern`），这是按名字猜的。改成 `account`：用户确认过「项目没开结算」就扣不到钱，整把 key 的模型都算免费。确认过的用户不用重新确认（按来源记）。免费档不给用的模型会回 429「…limit: 0…」，模型健康学成 `no_quota`，从列表和免费池里拿掉。免费池遇到这种失败也不冷却整家，因为只是这一个模型的问题。
- **讯飞星火、百度千帆、腾讯混元**：目录里这三条的 `freeModels` 一直是空的（官方价格页核实不了），只起「看起来免费」的提示作用；`freeRe` 按名字猜可能免费。两样都去掉。已接入的 key、来源、模型都不受影响；用户自己核对后照样能把模型加进免费池。
- **`fallbackModels`**：本来就只在拉不到模型列表时用。列表里有模型用不了，真实请求和每天体检会学到「模型不存在」并拿掉，所以不用改。
- **智谱的 `unlistedModels`、硅基流动的「先扣赠送额度」、各家地址和签到接口**：前两项分别靠模型健康、官方计费文档兜底；地址和接口是固定的。保留。

**三、用户自己加进免费池的模型**（`freePool.include`）
- 免费池照样用，我们不替用户拿掉。
- 实时价格兜底（§14.55）顺便查这些模型，结果记在 `free-live-prices.json` 的 `userFlagged`，只记不删。查出收费的：
  - 设置页「免费额度」新增「你自己加进免费池的」一栏，标出价格，带「移出免费池」按钮；
  - dsh 右下角提醒一次；
  - dsh 里模型名如实写「计费」。
- 充值余额变少（§14.34）仍然把整家移出、等用户确认：查不出是哪个模型花的钱，先停下再问，本身就是在请用户决定。

### 14.57 核实不了的，索性不做（0.38.12）

用户：「核实不了的，索性就不要做了。」§14.56 去掉了三家的按名字猜，但还留着「可能免费、待你核对」这一栏和来源介绍里「官方宣传免费、我们核实不了」的说法。这次全部去掉：查不实的，我们既不放进免费池，也不提示。
- **不再按名字猜**：`KeyProvider.freeRe` 整个去掉（智谱、魔搭、Cloudflare 的也去掉），OpenRouter 名字带 `:free` 的猜测也去掉。`KeyModel.free` 只剩一个来源：平台接口自己标了价格为 0（`pricing` 每一项都是 0，或 ZenMux 在展示名上标的「(Free)」）。智谱的免费档靠目录名单证明，魔搭、Cloudflare 靠「账户扣不到钱」证明，都不需要名字规则。
- **「可能免费、待你核对」改成「自己加模型进免费池」**（`FreeOverview.unverified` 改成 `addable`）：列出已接入来源里还不在免费池的全部对话模型，按名字搜，不带任何「可能免费」的判断。加之前的确认框写明：我们没核实，这是你自己的判断。加进来以后按 §14.56 处理：我们不担保，也不替用户拿掉，能查到价格的查出收费会提醒。
- **「发现」**：只提示平台标价为 0 的新模型，不再提示名字像免费的。
- **来源介绍**：讯飞星火、百度千帆、腾讯混元只写「按量计费」。智谱原来写的「Flash 系列免费」是错的，改成只写官方价格页上的两款（GLM-4.7-Flash、GLM-4.6V-Flash）。
- **「免费池规则」**：改成「收费模型永远不会自己进池，也不按名字猜；查不实的，我们不放、不提示；你确认后可以自己加」。

### 14.59 选模型里「全部测一下」（0.39.1，issue #7）

用户（issue #7 追加）：来源里每个模型都要点一次「测一下」才知道通不通，NVIDIA 有 32 个模型就得点 32 次，希望加一个「全部测下」。

- 「选模型」面板的工具栏加了「全部测一下」。有搜索词时按钮变成「测搜到的 N 个」，只测搜出来的。测的是这家在列表里的模型，按顺序一个一个测，每次只发一个请求，两个之间隔 1.5 秒，免得撞上免费档的每分钟限速。测的方法和单个「测一下」一样：带工具的短请求，经引擎。每一行后面显示结果，测完给一句汇总：「测了 N 个，M 个可用，K 个没通」。测的过程中按钮变成「停止（已测 / 总数）」；收起面板也会停。
- **收费模型先问**：列表里有收费的，先弹确认框，说明每个会发一次很短的请求、会花一点钱。「确定」是连收费的一起测；「取消」是只测不花钱的。不替用户花钱（§14.34）。
- 批量测的时候，学到用不了的模型（不支持工具、模型不存在等），先不逐个同步 dsh 的模型列表：`/models/test` 带 `batch: true`，走体检的不同步模式。全部测完，如果学到过，再调一次 `/models/test-done` 同步。这样测的过程中引擎不会反复重载，影响后面的模型。
- 和「模型体检」（§14.43）的区别：体检每天自动跑，只测免费模型，覆盖所有来源；这个按钮是用户在一家来源里当场测，可以选择连收费的一起测。

### 14.60 签到登录过期：失败项旁边就能重新登录（0.39.2）

用户：签到结果里出现「Trae（…1056）：失败……令牌可能过期，请重新登录 Trae」，但页面上没有能处理的地方，既没有重新登录的按钮，也没有登录链接。

- **每个签到项登记自己怎么重新登录**（`Checker.relogin`）：Trae 桌面版是「打开读到这份登录的那个 App」（TRAE SOLO CN、Trae CN……，名字来自读凭据的位置）；Trae CLI 是「运行一次 trae-cli」；WorkBuddy 签到账号、OfficeAce 是已有的扫码 / 链接登录；豆包是重新读取 Cookie；Qoder 是换新令牌；TeleAgent、小浣熊是重新填凭据。WorkBuddy 主账号在「来源」里登录，不另给按钮。
- **只在登录过期时给**：失败原因判成登录过期（`isAuthFailure`，含 Trae 的 code 1001）才在 `/checkin` 的结果里带 `relogin`。签到卡片的失败项下面一行是「打开 X 重新登录」（或对应的添加框）和「重新签到」；有这种失败时「详情」自动展开一次。右下角的签到提示也带上建议和「打开 X」按钮。
- **打开 App**：`POST /checkin/open-app { id }`，只认签到项 id，打开的 App 名由守护进程自己定，页面传不了别的名字。macOS 用 `open -a`；Windows 找 `%LOCALAPPDATA%\Programs\<名字>\<名字>.exe`（Trae 的默认安装位置）；找不到就说「请自己打开」。其他系统（VPS）不给按钮。守护进程在哪台机器就打开哪台的 App，和读豆包登录一样。
- **Trae 的建议说清楚是哪个 App**：同一台电脑可能装了几个 Trae，过期的常是没在用的那个。建议里写「这个账号是从本机『TRAE SOLO CN』读到的」，并说明在那里登录你现在用的账号也行（同一个账号会去重，旧的就不再签）。原报错里那句「令牌可能过期，请重新登录 Trae」去掉，避免和建议重复。
- **卸载了的 Trae 留下的旧登录不再签**：macOS 上，读到登录的桌面 App 已经不在 `/Applications`、`~/Applications` 里、而且令牌过期了的，不算签到账号（再也续不上，只会天天失败）。App 不在了也不给「打开」按钮。其他系统不知道装没装，照旧。
- **CLI / 令牌文件说出是哪个文件**：从 `~/.trae-cn/trae-jwt-token` 这类文件读到的，建议里写出文件路径，让用户认出是哪个账号。实测这台机器：这个文件是前一天新写的、还没到 exp，接口仍回 code 1001，所以「过期」不一定是到期，也可能是那边吊销了；重新登录或换成现在用的账号都能解决。
- **签到卡片里国内版 / 国际版名称写清楚**（2026-12-20）：签到卡片里 WorkBuddy 主账号、额外账号、账号列表和重新登录弹窗原来国内版只叫「WorkBuddy」，和国际版的「WorkBuddy 国际版」不对称；现在统一叫「WorkBuddy 国内版」（英文 WorkBuddy (China)），按钮叫「+ 添加 WorkBuddy 国内版账号」，与国际版（WorkBuddy 国际版 / WorkBuddy International）一一对应。
- **MiniMax 非登录原因的失败也给重新登录**（2026-12-20）：MiniMax 返回「Daily check-in Credits are currently unavailable for this account.」时不是登录过期（`isAuthFailure` 判否），之前失败项旁没有按钮。`Checker.reloginOnFailure` 让 MiniMax 任何失败都带 `relogin`，建议文案说明「可能这个账号没有每日签到资格，或本机登录的账号不对，点重新登录换号 / 重新授权」，不再说「稍后会自动再试」。
- **所有签到项都登记了重新登录**（2026-12-19）：CodeArts 用已有浏览器登录（`relogin: codearts`）；灵犀 / DuMate / AStudio 打开对应 App 重新登录（`relogin: app`，这几个不做 Trae 那种「装没装」检查，打不开会提示自己开）；自定义签到服务按手动凭据重填（`relogin: manual, kind: <id>`）；WorkBuddy 主账号（`relogin: source`）在失败项旁直接「重新登录」——新增 `POST /sources/<id>/login` 重开一次来源授权（和来源卡片点登录同一条 `startLogin`），不用再自己滚到「来源」里找。
- **MiniMax 设备码登录、小浣熊「到期」也认**（2026-12-19）：MiniMax 过期时失败项旁给「重新登录」，`POST /checkin/minimax` 走和 App 同一条 OAuth 设备码链路（`loginStart` → 弹窗显示验证链接和 userCode → `loginWait` 轮询，新凭据写回 MiniMax Code 的 auth 目录，登好自动补签）；这台没装 MiniMax 时「这台还能签」里也给「+ 添加」走设备码登录。小浣熊的 xhx_token 过期文案是「已到期」不是「过期」，`isAuthFailure` 之前没认，所以失败项旁不出现重新登录按钮；现在认「到期」。小浣熊 / TeleAgent 的「重新登录」按钮改叫「重新登录」，弹窗里只有一个账号时直接替换它（`POST /checkin/manual/<服务>` 可带 `id`），不留下旧的过期凭据。
- **不再签这个账号**：本机自动读到、卡片里没有「删除」的账号（Trae 的每个账号、MiniMax 这类本机 App 的登录）失败时，旁边多一个「不再签这个账号」（先确认）。记在 `checkin.json` 的 `ignored`（`{ key, label }`）：Trae 的 key 是 `trae:<账号 id 或来源>`，不随排序变；本机 App 是它的 id。`POST /checkin/ignore { id }` 停掉（key 由守护进程按签到项定），`{ key }` 恢复。停掉的先从 Trae 账号里去掉再排 id，剩下的第一个照旧叫 `trae`；也不再出现在「这台还能签」里。详情里有一行「不再签：… 恢复」。自己加的账号（Qoder、豆包、WorkBuddy 签到账号、OfficeAce、手动凭据）照旧在签到账号里删除。
- 不新增出网地址。

### 14.61 每个签到项都能「不再签」（0.39.3）

用户：已经没有签到活动的（如豆包），要有取消的地方；现在只有增加、没有取消，失败了也取消不了。

- §14.60 的「不再签这个账号」只给了本机读到的账号、而且只在失败时出现。改成**每个签到项都能停**：WorkBuddy 主账号和另加的账号、每个 Qoder 令牌、每个豆包、OfficeAce、Trae 每个账号、本机 App 和手动凭据（按家）、自定义服务。每个签到项都有稳定的 `ignoreKey`（`workbuddy`、`workbuddy:<uid>`、`qoder:<id>`、`doubao:<id>`、`officeace:<id>`、`trae:<账号>`、本机 App / 自定义服务的 id），`checkers()` 最后统一去掉停掉的。
- 「详情」里每个签到项一行，今天还没签的也列出来（「今天还没签」）；每一行右边都有「不再签」，成功、失败、没有活动、等开放都一样。确认框写明账号和登录都留着，点「恢复」就能接着签。
- 停掉的家不再出现在「这台还能签」里。全停掉以后，卡片缩成小入口，小入口里也有「不再签：… 恢复」。
- 和「删除」的区别：删除会把自己加的账号连凭据一起删掉（签到账号列表里，照旧）；「不再签」只是不签，随时恢复。

### 14.62 「不再签」不弹确认框（0.39.4）

用户：点「不再签」没反应，取消不了。查下来：守护进程是新版、接口正常（直接调 `/checkin/ignore` 停掉再恢复都成功），但停用名单一直是空的，说明请求根本没发出去：按钮先 `window.confirm`，在 dsh 里这个确认框可能不弹、直接当成「取消」。

- 「不再签」本来就能随时恢复，不需要确认：点了就停，下面出一句「已不再签 X……点『恢复』就能接着签」；「恢复」也出一句提示。
- 测试里把 `window.confirm` 换成总是返回「取消」，证明不靠它。
- 其他还在用 `window.confirm` 的按钮（删除账号等）没改，等确认 dsh 里它们是否也点不动再说。

### 14.63 插件放行名单漏了四个接口（0.39.5）

GitHub #8：点「不再签」报 `POST /checkin/ignore`，点「打开 X 重新登录」报 `POST /checkin/open-app`。守护进程两个接口都好的，请求在插件宿主端（`plugin/index.js` 的 `ALLOWED`）就被 403 挡了。§14.62 当时以为是确认框不弹，其实真正的原因是这个；去掉确认框没坏处，留着。

- 对照 `plugin/client.js` 里所有调用，漏了四个，一起补上：`POST /checkin/ignore`、`POST /checkin/open-app`、`POST /models/test-done`（「全部测一下」测完后的同步，0.39.1 加的）、`POST /sources/<id>/base`（改 Ollama / LM Studio 地址）。
- 被挡时的报错不再只有「方法 + 路径」：按页面语言说「这个操作被 dsh-model 插件拦下了（… 不在放行名单里）。这是 dsh-model 的问题：请升级，还出现请到 GitHub 反馈」，code 仍是 `not_allowed`。
- 防回归：`tests/unit/plugin.test.ts` 把 `client.js` 里所有写死的 `'方法', '路径'` 调用（路径里的 `${…}` 换成样例值）逐个发给宿主端，必须全部放行；名单外的路径（`/checkin/evil`、`/checkin/ignore/../keys`）仍然 403。以后页面加了接口而名单没加，测试直接失败。
- 不新增出网地址。

### 14.64 按来源管理免费池，批量添加和移出（0.39.6，GitHub #9）

- `GET /free` 新增 `members`，列出 `poolCandidates` 的全部成员。原有 `pool` 仍按实际调用顺序展示，保留冷却和每档每家最多 3 个的限制。管理列表按完整别名去重，合并手动添加但暂不可用的模型，价格提醒独立显示。
- 「池内模型」和「自己加模型进免费池」按来源分组，可按来源、模型名或完整别名搜索。切换列表或筛选条件会清空勾选。「全选筛选结果」包括还没展开的行。提交前列出完整清单，加入和放回都要确认价格。保存失败保留勾选，便于重试。
- `POST /free/model` 继续接受单个 `alias`。批量请求传 `aliases` 数组和布尔值 `on`，整批校验、去重后一次持锁更新 `include` 和 `exclude`，只同步一次。没有新增出网地址。

### 14.65 Tripo AI 签到（0.39.15，实验）

- 使用 [Tripo App](https://www.tripo3d.ai/zh/product-doc/app) 的个人账号签到。App 与 Studio 共享余额。免费目录只登记 `kind: checkin`，不向模型池添加 API 额度。
- `checkin.manual.tripo` 只保存用户选择的站点和手动粘贴的 `ory_kratos_session` 值及账号元数据。每次签到向所选站点的 `/identity/session/refresh` 换取短期 JWT，只在内存里用。两个区域的地址见[出网清单](EGRESS.md)。禁止跟随重定向，失败时不记录上游响应正文。
- `src/checkin/tripo.ts` 按 Studio 登录流程和 Android 客户端的 CheckinService 请求格式实现。向同区 `/ms/app/api` 发 POST，由 `X-Micro-Method` 区分 `GetCheckinStatus` 和 `Checkin`。已签跳过领取。只在明确返回 `CHECKIN_RESULT_GRANTED` 时记录 `rewardCredits`，已领记 `already`，达到月上限记 `none`，未确认的结果交给调度器稍后重试。
- 每个账号独立记录结果。重新登录时按 `accountId` 替换对应账号的凭据。成功回包也会带 `error.code = 0`，需要检查错误码和领取结果。
- 2026-12-31 在国际站用真实账号验证。签到前后 `checkedToday` 从 `false` 变为 `true`，回执奖励 50 积分，Studio 的 `credit.availableCredits` 同步增加 50。余额查询只用于这次发布验证。国内站和连签第 7 天的奖励仅用模拟回包测试。
