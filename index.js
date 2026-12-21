/**
 * dsh-env-proxy — Host half.
 *
 * 内网测试环境本地反向代理 + 自带的配置 HTTP API。
 *
 * 为什么自带 HTTP API：静态客户端 bundle 无法使用 `host.call`（那属于
 * dynamic client half），也无法读取 DSH 内部 RPC。因此 Host 端在
 * 127.0.0.1 上单独开一个控制端口，客户端用 fetch 访问，机制简单且稳定。
 *
 * 解决三个常一起出现的问题：
 *   1. 自签名且 KeyUsage 不含 keyCertSign 的证书：浏览器必然报
 *      ERR_CERT_AUTHORITY_INVALID，导入根证书无效。
 *   2. 后端 Spring CORS 白名单严格匹配 Origin，不匹配时返回空 body 的 403，
 *      前端只显示"服务器内部错误"。
 *   3. 后端下发 Secure Cookie，走 http://127.0.0.1 会被浏览器拒收。
 */

import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
])

/** 控制 API 的默认端口（可与环境端口错开） */
const DEFAULT_CONTROL_PORT = 18555

/** 控制 API 允许跨源访问的本机来源（其余来源不反射 ACAO，浏览器读不到响应）。
 *  桌面端页面可能以自定义协议 `dsh-app://` 提供，同样视为本机来源。 */
const LOCAL_ORIGIN_RE = /^(dsh-app:\/\/[\w-]+|https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?)$/i

// ---------------------------------------------------------------- 工具

function normalizeEnv(raw, index) {
  if (!raw || typeof raw !== 'object') return null
  const listenPort = Number(raw.listenPort)
  if (!Number.isInteger(listenPort) || listenPort < 1024 || listenPort > 65535) return null
  const host = String(raw.upstreamHost || '').trim()
  if (!host) return null

  const protocol = String(raw.upstreamProtocol || 'https').toLowerCase() === 'http' ? 'http' : 'https'
  const port = Number(raw.upstreamPort) || (protocol === 'https' ? 443 : 80)

  return {
    name: String(raw.name || `env-${index + 1}`).trim() || `env-${index + 1}`,
    desc: String(raw.desc || '').trim(),
    enabled: raw.enabled !== false,
    protocol,
    host,
    port,
    sni: String(raw.sni || '').trim(),
    verifyCert: raw.verifyCert === true,
    listenPort,
    originMode: String(raw.originMode || 'auto'),
    originValue: String(raw.originValue || '').trim(),
    stripSecureCookie: raw.stripSecureCookie !== false,
  }
}

/**
 * 计算 Origin 策略：
 *   'none' → 移除 Origin 头
 *   'keep' → 原样透传浏览器 Origin（custom 模式留空也归入 keep）
 *   字符串 → 以该值改写 Origin 头（auto 按上游地址推断 / custom 手填）
 */
function resolveOrigin(env) {
  if (env.originMode === 'none') return 'none'
  if (env.originMode === 'custom') return env.originValue ? env.originValue : 'keep'
  if (env.originMode === 'keep') return 'keep'
  const std = (env.protocol === 'https' && env.port === 443) || (env.protocol === 'http' && env.port === 80)
  return `${env.protocol}://${env.host}${std ? '' : ':' + env.port}`
}

function fixSetCookie(value, env) {
  let v = String(value)
  if (env.stripSecureCookie) {
    v = v.replace(/;\s*Secure/gi, '')
    v = v.replace(/;\s*SameSite\s*=\s*None/gi, '; SameSite=Lax')
  }
  v = v.replace(/;\s*Domain\s*=\s*[^;]+/gi, '')
  return v
}

function fixLocation(value, env, localOrigin) {
  if (!value) return value
  const std = (env.protocol === 'https' && env.port === 443) || (env.protocol === 'http' && env.port === 80)
  const base = `${env.protocol}://${env.host}${std ? '' : ':' + env.port}`
  if (value.startsWith(base)) return localOrigin + value.slice(base.length)
  return value
}

/** WebSocket 升级时重写请求头后得到的原始请求文本 */
function buildUpgradeHead(req, env, origin) {
  let raw = `${req.method} ${req.url} HTTP/1.1\r\n`
  for (const [k, v] of Object.entries(req.headers)) {
    const lk = k.toLowerCase()
    if (lk === 'host') continue
    if (lk === 'origin') {
      if (origin !== 'keep' && origin !== 'none') raw += `origin: ${origin}\r\n`
      continue
    }
    for (const one of Array.isArray(v) ? v : [v]) raw += `${k}: ${one}\r\n`
  }
  const std = (env.protocol === 'https' && env.port === 443) || (env.protocol === 'http' && env.port === 80)
  raw += `host: ${std ? env.host : env.host + ':' + env.port}\r\n\r\n`
  return raw
}

// ---------------------------------------------------------------- 单环境运行时

class EnvRuntime {
  constructor(raw, log, settings) {
    this.env = normalizeEnv(raw, 0)
    this.log = log
    // 运行策略读取器：{ keepListening, graceMs }
    this.settings = typeof settings === 'function'
      ? settings
      : () => ({ keepListening: false, graceMs: 30000 })
    this.server = undefined
    this.agent = undefined
    this.origin = undefined
    this.starting = undefined
    this.lastActive = Date.now()
    this.error = undefined
    this.lines = []
    // 浏览器侧的活动连接（用于判断“关掉页面后释放上游连接”）
    this.conns = new Set()
    this.releaseTimer = undefined
  }

  /** 归一化后的配置指纹，用于 rebuild 时判断“定义是否变化” */
  defKey() { return JSON.stringify(this.env) }

  push(line) {
    const t = new Date().toISOString().slice(11, 19)
    this.lines.push(`[${t}] ${line}`)
    if (this.lines.length > 120) this.lines.splice(0, this.lines.length - 120)
  }

  touch() { this.lastActive = Date.now() }
  idleMs() { return Date.now() - this.lastActive }

  /**
   * 惰性创建到上游的 Agent。上游连接可以被主动释放（见 releaseUpstream），
   * 下一次请求时再按需重建，因此必须走这里而不是直接用 this.agent。
   */
  ensureAgent() {
    if (this.agent) return this.agent
    const env = this.env
    this.agent = env.protocol === 'https'
      ? new https.Agent({ rejectUnauthorized: env.verifyCert, servername: env.sni || undefined, keepAlive: true, maxSockets: 64 })
      : new http.Agent({ keepAlive: true, maxSockets: 64 })
    return this.agent
  }

  /**
   * 浏览器侧最后一个连接关闭后，等待 graceMs 再释放上游连接。
   * 宽限期用于容忍页面内跳转、短暂重连等正常的连接更替。
   */
  scheduleUpstreamRelease() {
    if (!this.settings().keepListening) return
    if (this.conns.size > 0) return
    if (this.releaseTimer) return
    const graceMs = Math.max(0, Number(this.settings().graceMs) || 0)
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = undefined
      if (this.conns.size === 0) this.releaseUpstream()
    }, graceMs)
    if (this.releaseTimer.unref) this.releaseTimer.unref()
  }

  /** 释放到上游的 keep-alive 连接；端口保持监听（下次请求自动重连） */
  releaseUpstream() {
    if (!this.agent) return
    try { this.agent.destroy() } catch (e) { /* ignore */ }
    this.agent = undefined
    this.push('已释放上游连接（浏览器已关闭）')
  }

  async start() {
    const env = this.env
    if (!env) throw new Error('环境配置无效')
    if (this.server) return this

    // 关键：启动即视为「刚刚活跃」。若不重置 lastActive，运行池构造时记下的
    // 时间一到点就被空闲回收（表现：点启动后 20 秒内自动停止）。
    this.lastActive = Date.now()

    const isHttps = env.protocol === 'https'
    const transport = isHttps ? https : http
    this.origin = resolveOrigin(env)

    this.ensureAgent()

    const localOrigin = `http://127.0.0.1:${env.listenPort}`

    const server = http.createServer((req, res) => {
      this.touch()
      const chunks = []
      req.on('data', (d) => chunks.push(d))
      req.on('end', () => {
        const body = Buffer.concat(chunks)
        const headers = {}
        for (const [k, v] of Object.entries(req.headers)) {
          if (HOP_BY_HOP.has(k.toLowerCase())) continue
          headers[k] = v
        }
        const std = (isHttps && env.port === 443) || (!isHttps && env.port === 80)
        headers.host = std ? env.host : `${env.host}:${env.port}`
        if (this.origin !== 'keep' && this.origin !== 'none') headers.origin = this.origin
        else if (this.origin === 'none') delete headers.origin

        const opts = {
          host: env.host, port: env.port, path: req.url, method: req.method, headers, agent: this.ensureAgent(),
        }
        if (isHttps) {
          opts.servername = env.sni || undefined
          opts.rejectUnauthorized = env.verifyCert
        }
        if (body.length) {
          opts.headers['content-length'] = body.length
          delete opts.headers['transfer-encoding']
        }

        const preq = transport.request(opts, (pres) => {
          const out = {}
          for (const [k, v] of Object.entries(pres.headers)) {
            const lk = k.toLowerCase()
            if (HOP_BY_HOP.has(lk)) continue
            if (lk.startsWith('content-security-policy')) continue
            if (lk === 'location') { out[k] = fixLocation(v, env, localOrigin); continue }
            if (lk === 'set-cookie') { out[k] = (Array.isArray(v) ? v : [v]).map((c) => fixSetCookie(c, env)); continue }
            if (lk === 'access-control-allow-origin') {
              out[k] = this.origin === 'keep' ? v : (req.headers.origin || localOrigin)
              continue
            }
            out[k] = v
          }
          res.writeHead(pres.statusCode || 502, out)
          pres.pipe(res)
          pres.on('end', () => { try { res.end() } catch (e) { /* ignore */ } })
          if ((pres.statusCode || 0) >= 400) {
            this.push(`${req.method} ${req.url} -> ${pres.statusCode}`)
          }
        })

        preq.on('error', (e) => {
          this.push(`${req.method} ${req.url} -> ${e.code || e.message}`)
          if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('proxy error: ' + (e.code || e.message))
        })

        if (body.length) preq.write(body)
        preq.end()
      })
    })

    // 追踪浏览器侧连接：全部断开后释放上游连接（端口继续监听）
    server.on('connection', (socket) => {
      this.conns.add(socket)
      if (this.releaseTimer) { clearTimeout(this.releaseTimer); this.releaseTimer = undefined }
      socket.on('close', () => {
        this.conns.delete(socket)
        this.scheduleUpstreamRelease()
      })
      socket.on('error', () => { try { socket.destroy() } catch (e) { /* ignore */ } })
    })

    server.on('upgrade', (req, socket, head) => {
      this.touch()
      let sock
      if (isHttps) {
        sock = tls.connect(
          { host: env.host, port: env.port, servername: env.sni || undefined, rejectUnauthorized: env.verifyCert },
          () => {
            sock.write(buildUpgradeHead(req, env, this.origin))
            if (head && head.length) sock.write(head)
            socket.pipe(sock)
            sock.pipe(socket)
          },
        )
      } else {
        // http 上游：直接 TCP 透传（不再静默断开）
        sock = net.connect({ host: env.host, port: env.port }, () => {
          sock.write(buildUpgradeHead(req, env, this.origin))
          if (head && head.length) sock.write(head)
          socket.pipe(sock)
          sock.pipe(socket)
        })
      }
      sock.on('error', () => { try { socket.destroy() } catch (e) { /* ignore */ } })
      socket.on('error', () => { try { sock.destroy() } catch (e) { /* ignore */ } })
      socket.on('close', () => this.touch())
    })

    await new Promise((resolve, reject) => {
      const onErr = (e) => {
        this.error = e.code === 'EADDRINUSE'
          ? `端口 ${env.listenPort} 已被占用，请换一个本地端口`
          : (e.code || e.message)
        reject(e)
      }
      server.once('error', onErr)
      server.listen(env.listenPort, '127.0.0.1', () => {
        server.removeListener('error', onErr)
        resolve()
      })
    })

    this.server = server
    this.error = undefined
    this.push(`已启动 :${env.listenPort} -> ${env.protocol}://${env.host}:${env.port}`)
    return this
  }

  stop() {
    if (this.releaseTimer) { clearTimeout(this.releaseTimer); this.releaseTimer = undefined }
    for (const s of this.conns) { try { s.destroy() } catch (e) { /* ignore */ } }
    this.conns.clear()
    if (this.server) { try { this.server.close() } catch (e) { /* ignore */ } this.server = undefined }
    if (this.agent) { try { this.agent.destroy() } catch (e) { /* ignore */ } this.agent = undefined }
    this.push('已停止')
  }

  describe() {
    const e = this.env
    return {
      name: e.name,
      desc: e.desc,
      enabled: e.enabled,
      url: `http://127.0.0.1:${e.listenPort}/`,
      upstream: `${e.protocol}://${e.host}:${e.port}`,
      origin: this.origin || resolveOrigin(e),
      running: Boolean(this.server),
      // keepListening 模式下端口常驻、上游连接可释放，用 agent 是否存活表示
      upstreamConnected: Boolean(this.agent),
      liveConnections: this.conns.size,
      idleSeconds: Math.floor(this.idleMs() / 1000),
      error: this.error || null,
      logs: this.lines.slice(-10),
    }
  }
}

// ---------------------------------------------------------------- 配置存储

class ConfigStore {
  constructor(file, logger) {
    this.file = file
    this.logger = logger
    this.data = {
      environments: [], idleMinutes: 5, controlPort: DEFAULT_CONTROL_PORT, token: '',
      // keepListening: 端口常驻（URL 永远可用）；浏览器全部断开后仅释放上游连接
      keepListening: false,
      // 关闭浏览器后等待多久释放上游连接（秒），容忍页面内跳转
      graceSeconds: 30,
    }
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
        this.data = {
          environments: Array.isArray(raw.environments) ? raw.environments : [],
          idleMinutes: Number.isFinite(Number(raw.idleMinutes)) && Number(raw.idleMinutes) >= 0 ? Number(raw.idleMinutes) : 5,
          controlPort: Number(raw.controlPort) > 0 ? Number(raw.controlPort) : DEFAULT_CONTROL_PORT,
          token: String(raw.token || ''),
          keepListening: raw.keepListening === true,
          graceSeconds: Number.isFinite(Number(raw.graceSeconds)) && Number(raw.graceSeconds) >= 0
            ? Number(raw.graceSeconds)
            : 30,
        }
      }
    } catch (e) {
      this.logger(`配置读取失败，使用默认值：${e.message}`)
    }
    return this.data
  }

  save(next) {
    this.data = { ...this.data, ...next }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8')
    } catch (e) {
      this.logger(`配置写入失败：${e.message}`)
      throw e
    }
  }
}

// ---------------------------------------------------------------- 运行池

class ProxyPool {
  constructor(store, log) {
    this.store = store
    this.log = log
    this.runtimes = new Map()
    this.timer = undefined
  }

  /**
   * 交给 EnvRuntime 的运行策略：keepListening 时端口常驻，
   * 浏览器断开宽限期结束后只释放上游连接。
   */
  settings() {
    const keepListening = this.store.data.keepListening === true
    const graceSeconds = Number(this.store.data.graceSeconds)
    return {
      keepListening,
      graceMs: (Number.isFinite(graceSeconds) && graceSeconds >= 0 ? graceSeconds : 30) * 1000,
    }
  }

  /** 运行池构建策略读取器：绑定到本池的 settings() */
  settingsReader() {
    return () => this.settings()
  }

  /** 空闲回收毫秒数；0 表示永不回收 */
  idleMs() {
    const m = Number(this.store.data.idleMinutes)
    if (Number.isFinite(m) && m === 0) return 0
    return Math.floor((Number.isFinite(m) && m >= 0.5 ? m : 5) * 60 * 1000)
  }

  /**
   * 按最新配置对齐运行池：
   * - 新增的启用环境 → 创建 runtime 并列入待启动
   * - 定义变化的     → 停掉旧 runtime、换新的；原先在跑的列入待启动
   * - 被删除/停用的  → 停掉并移除
   * 返回需要 ensure 启动的环境名列表。
   */
  rebuild() {
    const defs = Array.isArray(this.store.data.environments) ? this.store.data.environments : []
    const wanted = new Map()
    defs.forEach((raw, i) => {
      const env = normalizeEnv(raw, i)
      if (!env || !env.enabled) return
      if (wanted.has(env.name)) return
      wanted.set(env.name, raw)
    })

    const toStart = []
    const settings = this.settingsReader()
    for (const [name, raw] of wanted) {
      const rt = this.runtimes.get(name)
      if (!rt) {
        this.runtimes.set(name, new EnvRuntime(raw, this.log, settings))
        toStart.push(name)
        continue
      }
      const freshEnv = normalizeEnv(raw, defs.indexOf(raw))
      // 策略变化（如切换端口常驻）也要重建 runtime，否则 keepListening 不生效
     const wasRunning = Boolean(rt.server)
      if (rt.defKey() !== JSON.stringify(freshEnv)) {
        rt.stop()
        this.runtimes.delete(name)
        const fresh = new EnvRuntime(raw, this.log, settings)
        // 不继承旧的 lastActive：新 runtime 从「现在」起算空闲，
        // 否则编辑配置后会沿用旧时间戳、立即被回收。
        this.runtimes.set(name, fresh)
        if (wasRunning) toStart.push(name)
      }
    }
    for (const [name, rt] of [...this.runtimes]) {
      if (!wanted.has(name)) {
        rt.stop()
        this.runtimes.delete(name)
      }
    }
    return toStart
  }

  armTimer() {
    if (this.timer) return
    this.timer = setInterval(() => {
      const { keepListening } = this.settings()
      // 端口常驻模式：端口不回收，仅由连接事件驱动的 releaseUpstream 释放上游连接
      if (keepListening) return
      const limit = this.idleMs()
      if (!limit) return // 0 = 永不回收
      for (const rt of this.runtimes.values()) {
        if (rt.server && rt.idleMs() > limit) {
          rt.stop()
          this.log(`环境 ${rt.env.name} 空闲回收（端口 ${rt.env.listenPort}）`)
        }
      }
    }, 20000)
    if (this.timer.unref) this.timer.unref()
  }

  /**
   * 切换端口常驻策略后重建 runtime（策略是在构造时绑定的）。
   * 返回需要重新启动的环境名。
   */
  applyPolicyChange() {
    const settings = this.settingsReader()
    const defs = Array.isArray(this.store.data.environments) ? this.store.data.environments : []
    const rawByName = new Map()
    defs.forEach((raw, i) => {
      const env = normalizeEnv(raw, i)
      if (env && env.enabled && !rawByName.has(env.name)) rawByName.set(env.name, raw)
    })
    const toStart = []
    for (const [name, rt] of [...this.runtimes]) {
      const wasRunning = Boolean(rt.server)
      const raw = rawByName.get(name)
      if (!raw) continue
      rt.stop()
      this.runtimes.set(name, new EnvRuntime(raw, this.log, settings))
      if (wasRunning) toStart.push(name)
    }
    return toStart
  }

  async ensure(name) {
    const rt = this.runtimes.get(name)
    if (!rt) throw new Error(`环境不存在：${name}`)
    if (rt.server) return rt
    if (rt.starting) return rt.starting
    rt.starting = rt.start()
      .then(() => { rt.error = undefined; return rt })
      .catch((e) => {
        rt.error = e.code === 'EADDRINUSE'
          ? `端口 ${rt.env.listenPort} 已被占用，请换一个本地端口`
          : (e.code || e.message)
        throw new Error(rt.error)
      })
      .finally(() => { rt.starting = undefined })
    return rt.starting
  }

  async ensureMany(names) {
    for (const name of names) {
      try { await this.ensure(name) } catch (e) { this.log(`启动 ${name} 失败：${e.message}`) }
    }
  }

  async startAll() {
    await this.ensureMany([...this.runtimes.keys()])
  }

  stopOne(name) {
    const rt = this.runtimes.get(name)
    if (rt) rt.stop()
  }

  stopAll() {
    if (this.timer) { clearInterval(this.timer); this.timer = undefined }
    for (const rt of this.runtimes.values()) rt.stop()
  }

  view() {
    return [...this.runtimes.values()].map((rt) => rt.describe())
  }
}

// ---------------------------------------------------------------- 上游探测

function probeHttps(host, port, sni) {
  return new Promise((resolve) => {
    const result = { host, port, protocol: 'https', cert: null, http: null, error: null }
    const s = tls.connect({ host, port, servername: sni || undefined, rejectUnauthorized: false }, () => {
      try {
        const c = s.getPeerCertificate(true)
        let chain = 0
        let x = c
        while (x && chain < 10) {
          chain++
          if (!x.issuerCertificate || x.issuerCertificate === x) break
          x = x.issuerCertificate
        }
        result.cert = {
          subject: c.subject?.CN || '',
          issuer: c.issuer?.CN || '',
          selfSigned: Boolean(c.subject?.CN && c.subject.CN === c.issuer?.CN),
          chainLength: chain,
          validFrom: c.valid_from,
          validTo: c.valid_to,
          san: c.subjectaltname || '',
        }
      } catch (e) {
        result.error = '证书解析失败：' + e.message
      }
      s.end()
      https.get({ host, port, path: '/', servername: sni || undefined, rejectUnauthorized: false, timeout: 10000 }, (r) => {
        let n = 0
        r.on('data', (d) => { n += d.length })
        r.on('end', () => {
          result.http = { status: r.statusCode, length: n, vary: r.headers.vary || '' }
          resolve(result)
        })
      }).on('error', (e) => {
        result.error = result.error || e.code || e.message
        resolve(result)
      })
    })
    s.on('error', (e) => { result.error = e.code || e.message; resolve(result) })
    s.setTimeout(8000, () => { result.error = 'ETIMEDOUT'; try { s.destroy() } catch (e) { /* ignore */ } resolve(result) })
  })
}

function probeHttp(host, port) {
  return new Promise((resolve) => {
    const result = { host, port, protocol: 'http', cert: null, http: null, error: null }
    const req = http.get({ host, port, path: '/', timeout: 10000 }, (r) => {
      let n = 0
      r.on('data', (d) => { n += d.length })
      r.on('end', () => {
        result.http = { status: r.statusCode, length: n, vary: r.headers.vary || '' }
        resolve(result)
      })
    })
    // 真正挂起的目标也要能超时返回（修复：以前无超时兜底）
    req.on('timeout', () => { req.destroy(new Error('ETIMEDOUT')) })
    req.on('error', (e) => { result.error = e.code || e.message; resolve(result) })
  })
}

// ---------------------------------------------------------------- 控制 API

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (d) => chunks.push(d))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString()
      if (!text) return resolve({})
      try { resolve(JSON.parse(text)) } catch (e) { resolve({}) }
    })
  })
}

function sendJson(res, code, payload, extraHeaders) {
  const body = Buffer.from(JSON.stringify(payload))
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...(extraHeaders || {}),
  })
  res.end(body)
}

/**
 * 访问控制：
 * - 读取（GET）：配置了 token 时要求 `Authorization: Bearer <token>`；未配置时开放。
 * - 写入（POST）：要求本机 Origin 头；配置了 token 的调用方可改用 token（免 Origin）。
 * - 跨源读取：只对 127.0.0.1 / localhost / [::1] 的来源反射 ACAO，其余不反射，
 *   浏览器跨源页面读不到响应（不再 `ACAO: *`）。
 */
function startControlServer(pool, store, log) {
  const port = Number(store.data.controlPort) || DEFAULT_CONTROL_PORT
  const server = http.createServer(async (req, res) => {
    const origin = String(req.headers.origin || '')
    const allowedOrigin = LOCAL_ORIGIN_RE.test(origin) ? origin : null
    const cors = allowedOrigin
      ? { 'access-control-allow-origin': allowedOrigin, 'vary': 'origin' }
      : {}

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        ...(allowedOrigin
          ? {
              'access-control-allow-headers': 'content-type, authorization',
              'access-control-allow-methods': 'GET, POST, OPTIONS',
            }
          : {}),
        'cache-control': 'no-store',
      })
      res.end()
      return
    }

    try {
      const token = String(store.data.token || '')
      const hasToken = token.length > 0
      const authOk = hasToken ? String(req.headers.authorization || '') === `Bearer ${token}` : true
      if (!authOk) {
        sendJson(res, 401, { error: '需要访问令牌：Authorization: Bearer <token>（token 在配置文件 config.json 里设置）' }, cors)
        return
      }

      const mutating = req.method !== 'GET'
      if (mutating && !hasToken && !(origin && LOCAL_ORIGIN_RE.test(origin))) {
        sendJson(res, 403, { error: `拒绝写入：缺少本机 Origin 头。脚本调用请带 Origin: http://127.0.0.1:${port}，或在配置文件设置 token 后改用 Authorization。` }, cors)
        return
      }

      const route = new URL(req.url, `http://127.0.0.1:${port}`).pathname

      if (route === '/api/status') {
        sendJson(res, 200, {
          environments: pool.view(),
          config: {
            idleMinutes: store.data.idleMinutes,
            controlPort: store.data.controlPort,
            keepListening: store.data.keepListening === true,
            graceSeconds: Number.isFinite(Number(store.data.graceSeconds)) ? Number(store.data.graceSeconds) : 30,
            tokenSet: hasToken,
            file: store.file,
          },
        }, cors)
        return
      }

      // 端口常驻策略：keepListening=true 时端口不回收，浏览器断开后仅释放上游连接
      if (route === '/api/policy' && req.method === 'POST') {
        const body = await readJson(req)
        const next = {}
        if (typeof body.keepListening === 'boolean') next.keepListening = body.keepListening
        if (body.graceSeconds !== undefined) {
          const g = Number(body.graceSeconds)
          if (!Number.isFinite(g) || g < 0) {
            sendJson(res, 400, { error: '宽限时间需为不小于 0 的秒数' }, cors)
            return
          }
          next.graceSeconds = g
        }
        if (!Object.keys(next).length) {
          sendJson(res, 400, { error: '缺少 keepListening 或 graceSeconds' }, cors)
          return
        }
        store.save(next)
        const toStart = pool.applyPolicyChange()
        await pool.ensureMany(toStart)
        sendJson(res, 200, {
          ok: true,
          keepListening: store.data.keepListening === true,
          graceSeconds: store.data.graceSeconds,
          started: toStart,
        }, cors)
        return
      }

      if (route === '/api/environments/raw') {
        sendJson(res, 200, { environments: store.data.environments }, cors)
        return
      }

      if (route === '/api/save' && req.method === 'POST') {
        const body = await readJson(req)
        const list = Array.isArray(body.environments) ? body.environments : []
        const seen = new Map()
        const nameSeen = new Set()
        for (let i = 0; i < list.length; i++) {
          const e = list[i]
          if (!e || typeof e !== 'object') {
            sendJson(res, 400, { error: `第 ${i + 1} 项不是有效的环境对象` }, cors)
            return
          }
          // 名称是运行池的键：必须非空且全局唯一（改名=替换原环境，不允许双份）
          const nm = String(e.name || '').trim()
          if (!nm) {
            sendJson(res, 400, { error: `第 ${i + 1} 项缺少环境名称` }, cors)
            return
          }
          if (nameSeen.has(nm)) {
            sendJson(res, 400, { error: `环境名称重复：「${nm}」出现多次。改名会替换原环境；如需保留两份请给它们不同的名称` }, cors)
            return
          }
          nameSeen.add(nm)
          if (e.enabled === false) continue
          const norm = normalizeEnv(e, i)
          if (!norm) {
            sendJson(res, 400, { error: `环境「${e.name || `#${i + 1}`}」配置无效（本地端口需为 1024-65535 整数，上游地址不能为空）` }, cors)
            return
          }
          const p = norm.listenPort
          if (seen.has(p)) {
            sendJson(res, 400, { error: `本地端口 ${p} 被「${seen.get(p)}」和「${norm.name}」同时使用` }, cors)
            return
          }
          if (p === port) {
            sendJson(res, 400, { error: `环境「${norm.name}」的本地端口 ${p} 与控制端口冲突，请换一个端口` }, cors)
            return
          }
          seen.set(p, norm.name)
        }
        store.save({ environments: list })
        const toStart = pool.rebuild()
        await pool.ensureMany(toStart)
        sendJson(res, 200, { ok: true, started: toStart }, cors)
        return
      }

      if (route === '/api/idle' && req.method === 'POST') {
        const body = await readJson(req)
        const minutes = Number(body.idleMinutes)
        if (!Number.isFinite(minutes) || minutes < 0) {
          sendJson(res, 400, { error: '空闲时间需为不小于 0 的数字（0 = 永不回收）' }, cors)
          return
        }
        store.save({ idleMinutes: minutes })
        sendJson(res, 200, { ok: true, idleMinutes: minutes }, cors)
        return
      }

      if (route === '/api/start' && req.method === 'POST') {
        const body = await readJson(req)
        await pool.ensure(String(body.name))
        sendJson(res, 200, { ok: true }, cors)
        return
      }

      if (route === '/api/stop' && req.method === 'POST') {
        const body = await readJson(req)
        pool.stopOne(String(body.name))
        sendJson(res, 200, { ok: true }, cors)
        return
      }

      if (route === '/api/start-all' && req.method === 'POST') {
        await pool.startAll()
        sendJson(res, 200, { ok: true }, cors)
        return
      }

      if (route === '/api/probe' && req.method === 'POST') {
        const body = await readJson(req)
        const host = String(body.host || '').trim()
        if (!host) { sendJson(res, 400, { error: '缺少 host' }, cors); return }
        const protocol = String(body.protocol || 'https').toLowerCase() === 'http' ? 'http' : 'https'
        const p = Number(body.port) || (protocol === 'https' ? 443 : 80)
        const result = protocol === 'http'
          ? await probeHttp(host, p)
          : await probeHttps(host, p, String(body.sni || ''))
        sendJson(res, 200, result, cors)
        return
      }

      sendJson(res, 404, { error: 'not found' }, cors)
    } catch (e) {
      log(`控制 API 错误：${e.message}`)
      sendJson(res, 500, { error: e.message }, cors)
    }
  })

  server.on('error', (e) => {
    log(e.code === 'EADDRINUSE'
      ? `控制端口 ${port} 已被占用，配置文件里改 controlPort`
      : `控制服务错误：${e.message}`)
  })

  server.listen(port, '127.0.0.1', () => {
    log(`控制 API 就绪 http://127.0.0.1:${port}/`)
  })

  return server
}

// ---------------------------------------------------------------- 插件入口

export function apply(ctx, config) {
  const logger = (msg) => {
    try { ctx.logger?.info?.(`[env-proxy] ${msg}`) } catch (e) { /* ignore */ }
  }

  // 数据目录优先级：
  //   cordis.patch.yml 的 config.dataDir（优先级 1，个人工作台同款方案）
  //   > 环境变量 DSH_ENV_PROXY_DATA_DIR
  //   > %DSH_PROFILE_DIR%\.dsh-env-proxy
  //   > %DSH_HOME%\profiles\<DSH_PROFILE>\.dsh-env-proxy
  //   > <cwd>\.dsh-env-proxy
  const envDataDir = String(process.env.DSH_ENV_PROXY_DATA_DIR || '').trim()
  const dataRoot = String(config?.dataDir || '').trim()
    || envDataDir
    || (process.env.DSH_PROFILE_DIR
      ? path.join(process.env.DSH_PROFILE_DIR, '.dsh-env-proxy')
      : '')
    || (process.env.DSH_HOME && process.env.DSH_PROFILE
      ? path.join(process.env.DSH_HOME, 'profiles', process.env.DSH_PROFILE, '.dsh-env-proxy')
      : '')
    || path.join(process.cwd(), '.dsh-env-proxy')
  const store = new ConfigStore(path.join(dataRoot, 'config.json'), logger)

  // 首次启动（配置文件不存在）时，用 patch 里的 config 作为种子。
  // 注意必须整体 seed 一次：此前“只在 data.controlPort 为空时写入”的写法
  // 永远不会生效（默认值已占位）。
  if (!fs.existsSync(store.file)) {
    store.save({
      environments: Array.isArray(config?.environments) ? config.environments : [],
      idleMinutes: Number.isFinite(Number(config?.idleMinutes)) && Number(config?.idleMinutes) >= 0
        ? Number(config?.idleMinutes)
        : 5,
      controlPort: Number(config?.controlPort) > 0 ? Number(config?.controlPort) : DEFAULT_CONTROL_PORT,
      token: String(config?.token || ''),
      keepListening: config?.keepListening === true,
      graceSeconds: Number.isFinite(Number(config?.graceSeconds)) && Number(config?.graceSeconds) >= 0
        ? Number(config?.graceSeconds)
        : 30,
    })
  }
  store.load()

  const pool = new ProxyPool(store, logger)
  let control = undefined

  ctx.effect(() => {
    // 端口常驻模式：启用中的环境全部常驻监听，URL 永远可用；
    // 否则沿用「启用即监听 + 空闲回收」语义。
    const toStart = pool.rebuild()
    pool.armTimer()
    control = startControlServer(pool, store, logger)
    const initialStart = store.data.keepListening === true
      ? [...pool.runtimes.keys()]
      : toStart
    pool.ensureMany(initialStart).catch((e) => logger(`初始化失败：${e.message}`))
    return () => {
      try { if (control) control.close() } catch (e) { /* ignore */ }
      pool.stopAll()
    }
  })
}
