# dsh-env-proxy

为内网测试环境提供本地反向代理的 DSH 插件。

> 🆕 **第一次使用？看 [配置使用说明书](docs/USAGE.md)** —— 面向小白，5 分钟上手。

## 解决什么问题

内网环境常同时存在三个问题，且互相掩盖现象：

**1. 自签名证书被浏览器拒绝**

很多内网设备的 HTTPS 证书是自签名的，且 `BasicConstraints` 为 `CA:FALSE`、`KeyUsage` 不含 `keyCertSign`、缺少 `SubjectKeyIdentifier`。这类证书**不是合格的 CA 证书**，Windows 和 Chromium 无法将其作为信任锚，因此**导入根证书库无效**——系统证书链持续返回 `PartialChain`，浏览器始终报 `ERR_CERT_AUTHORITY_INVALID`。

**2. 后端 Origin 白名单导致登录失败**

Spring Security CORS 若配置严格白名单，`Origin` 不匹配时直接返回**空 body 的 403**，请求不进入业务逻辑。前端通常只显示「服务器内部错误」，极易误判为密码错误或网络故障。

**3. Secure Cookie 在 http 下被拒收**

后端下发带 `Secure` 的 Cookie 处理时，浏览器通过 `http://127.0.0.1` 访问会拒收，表现为登录成功后立即回到未登录状态。

插件把以上三点统一处理：浏览器访问明文 localhost，代理内部忽略上游证书校验、改写 Origin、并降级 Cookie 标记。

## 安装

```js
plugin_manager({ action: 'install_bundle', target: '<本仓库克隆目录>' })
```

或在 Plugins 页面用 **Add plugin** 选择本目录。

## 使用

在 Plugins 页面找到「内网环境代理」，点击该行的配置入口。

填写环境参数后保存，访问 `http://127.0.0.1:<本地端口>/`。

**关键字段**

| 字段 | 说明 |
|---|---|
| 本地端口 | 浏览器访问用，各环境不可重复 |
| 上游协议/地址/端口 | 实际内网地址 |
| SNI 主机名 | TLS 握手主机名，通常填证书上的域名 |
| Origin 改写策略 | `auto` 按上游地址推断；`custom` 手填（**留空 = keep 原样透传**）；`keep` 原样；`none` 移除 |
| 校验上游证书 | 自签名环境保持不勾选 |

**注意**：标准端口 443 上，`https://<ip>` 与 `https://<ip>:443` 是两个不同的 Origin 值，后端白名单只认其中一个。用「探测上游」查看 `Vary` 是否含 `Origin`，并可实测确认。

## 运行机制

代理运行在 DSH 宿主进程内，随插件启停，不额外启动脚本。

> 更正（2026-12-18）：旧版文档写的「首次访问才监听」实际无法成立——端口没人监听时浏览器根本连不上，谈不上触发启动。
> 2026-12-21 起提供两种运行策略（见下）。

### 运行策略（配置页勾选切换）

| 策略 | 端口 | 关闭浏览器后 | 适用 |
|---|---|---|---|
| **空闲回收**（默认） | 空闲超时（默认 5 分钟，可设 0）后关闭 | 端口释放，下次访问需点启动 | 环境多、不想常占端口 |
| **端口常驻** | **一直监听，URL 永远可直接访问** | 约 30 秒（可调）后**释放到上游的连接**，端口保留；再次访问自动重连 | 想「打开浏览器输入 URL 就能用」 |

两种策略对比（实测，隔离进程强制 GC）：

- 端口常驻的内存代价约 **0.08 MB/环境**（对照宿主进程约 250 MB，可忽略）；
- 到上游的 keep-alive 连接约 **0.24 MB/环境**——这正是「端口常驻」模式下会在关闭浏览器后释放的部分。

> 为什么做不到「输入 URL 才启动」：端口没人监听时浏览器必然 `ERR_CONNECTION_REFUSED`，TCP 层没有唤醒机制。要做到 URL 永远可用，就必须一直有东西在监听——即端口常驻。而「关闭浏览器」DSH 不提供钩子（Client 事件只有 4 个：connection/reset、locale/change、slots/changed、theme/change；Host 事件无浏览器标签页事件），因此改为在代理侧检测「浏览器连接全部断开」来释放上游资源。

- 端口常驻模式下，**宽限期**用于容忍页面内跳转与短暂重连，避免误释放；设为 0 表示断开立即释放。
- 端口冲突（EADDRINUSE）会在状态里显示错误而不是静默失败。

## 架构

```
浏览器 ──> 127.0.0.1:<本地端口>  ──>  内网上游
                 (EnvRuntime)

客户端页面 ──fetch──> 127.0.0.1:18555  (控制 API)
```

### 为什么用独立的 HTTP 控制 API

DSH 的静态客户端 bundle（`dsh.client` + `client.js`）**无法访问** `host.call` 和 `styles` 这两个内置符号——它们只属于 dynamic client half。

因此 Host 端在 `127.0.0.1:18555` 自建控制 API，客户端用 `fetch` 调用。这个方式不依赖 DSH 内部 RPC，跨版本更稳定。

控制端口可在页面上调整（会记到 localStorage）；Host 端默认值由 `cordis.patch.yml` 的 `controlPort` 决定。

### 文件

| 文件 | 作用 |
|---|---|
| `index.js` | Host 端：代理运行时、配置存储、控制 API |
| `client.js` | Client 端：配置界面（React，无构建步骤） |
| `cordis.patch.yml` | 插件装载声明 |
| `package.json` | 清单（含 `dsh.bundle` / `dsh.client`） |
| `locale/*.json` | 中英文标题与描述 |
| `docs/DETAIL.md` | 插件详情页文档 |
| `docs/USAGE.md` | 配置使用说明书（面向新用户） |

### 配置存放

运行配置写在 profile 目录下，**不修改**用户的 `cordis.patch.yml`：

```
%DSH_PROFILE_DIR%\.dsh-env-proxy\config.json
```

数据目录解析优先级（实测宿主进程环境块里没有 `DSH_PROFILE_DIR`，靠后两级兜底）：

1. `cordis.patch.yml` 本插件行的 `config.dataDir`
2. 环境变量 `DSH_ENV_PROXY_DATA_DIR`
3. `%DSH_PROFILE_DIR%\.dsh-env-proxy`
4. `%DSH_HOME%\profiles\<DSH_PROFILE>\.dsh-env-proxy`
5. `<当前工作目录>\.dsh-env-proxy`

`cordis.patch.yml` 里的 `config` 只在首次启动、且尚未生成该文件时整包作为种子（含 `controlPort`、`token`）。`config.dataDir` 与个人工作台插件同款，是最稳的指定方式。

## 开发

### 修改后生效

```js
// Host 端改动
plugin_manager({ action: 'set_bundle', enabled: true, target: '@local/dsh-env-proxy' })

// Client 端改动
// 通常经 Client HMR 自动到达；否则刷新页面
```

### 控制 API 端点

| 方法 | 资源 | 说明 |
|---|---|---|
| GET | `/api/status` | 环境状态与配置（含 tokenSet） |
| GET | `/api/environments/raw` | 原始环境定义（含未启用的字段） |
| POST | `/api/save` | 保存环境列表；变更的运行中环境热重启 |
| POST | `/api/idle` | 设置空闲回收分钟数（0 = 永不回收） |
| POST | `/api/policy` | 运行策略：`{ keepListening, graceSeconds }`（端口常驻开关与释放宽限） |
| POST | `/api/start` / `/api/stop` | 启停单个环境 |
| POST | `/api/start-all` | 启动全部 |
| POST | `/api/probe` | 探测上游证书与连通性 |

### 访问控制（2026-12-18 起）

- `config.json` 设置 `token` 后，所有请求需带 `Authorization: Bearer <token>`；配置页右上角可填同一个令牌（存本页 localStorage）。
- 未设置 token 时：读取开放；写入（POST）要求请求带本机 `Origin` 头（浏览器页面天然满足），否则 403。
- 跨源响应头只反射 `127.0.0.1` / `localhost` / `[::1]` 的来源，不再使用 `ACAO: *`；外部网页读不到响应。
- 脚本调用示例：`fetch('http://127.0.0.1:18555/api/start-all', { method:'POST', headers:{ origin:'http://127.0.0.1:18555' } })`。

### 独立调试

不依赖 DSH 也能验证代理逻辑：

```js
// 直接打控制 API
fetch('http://127.0.0.1:18555/api/status').then(r => r.json())
```

## 限制

- 仅代理 HTTP/HTTPS 与 WebSocket 升级（HTTP 上游的 WebSocket 2026-12-18 起支持，此前会静默断开）。
- 不修改响应体，只调整 `Location`、`Set-Cookie`、`Access-Control-Allow-Origin`，并移除 CSP 头。
- 上游若限制来源 IP，代理不改变这一点（仍是本机出口）。
- 控制 API 只监听 `127.0.0.1`；默认无 token（本机进程仍可读配置、带本机 Origin 可写）。要限制本机其他进程，在 `config.json` 设置 `token` 即可。

## 修改记录

- 2026-12-18 代码审查后修复：环境编辑即时生效（定义变更热重启）、控制 API 令牌/本机 Origin 写保护与 ACAO 收紧、启用环境随加载自动监听、custom 空 Origin 回落 keep、HTTP 上游 WebSocket 透传、数据目录多级回退与 patch 整包 seed、probeHttp 超时、EADDRINUSE 错误外显、idle=0 永不回收。

## License

MIT
