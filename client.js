window.__ModuleLoader__.load({
  id: '@local/dsh-env-proxy',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    // 控制 API 端口。Host 端默认 18555，可在插件配置里改 controlPort。
    // 用 localStorage 记住实际端口，避免两边不一致。
    const PORT_KEY = 'dsh-env-proxy-control-port'
    const DEFAULT_PORT = 18555
    // 访问令牌：config.json 里设置 token 后，这里填同一个值（存本页 localStorage）。
    const TOKEN_KEY = 'dsh-env-proxy-token'

    function tokenFromStorage() {
      try { return String(window.localStorage.getItem(TOKEN_KEY) || '') } catch (e) { return '' }
    }

    function controlPort() {
      try {
        const v = window.localStorage.getItem(PORT_KEY)
        const n = Number(v)
        return Number.isInteger(n) && n > 1024 ? n : DEFAULT_PORT
      } catch (e) {
        return DEFAULT_PORT
      }
    }

    async function api(route, init) {
      const url = 'http://127.0.0.1:' + controlPort() + route
      const headers = Object.assign({}, (init && init.headers) || {})
      const token = tokenFromStorage()
      if (token) headers.authorization = 'Bearer ' + token
      const res = await fetch(url, Object.assign({ cache: 'no-store' }, init || {}, { headers }))
      const text = await res.text()
      let data = {}
      try { data = text ? JSON.parse(text) : {} } catch (e) { data = { error: text } }
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status))
      return data
    }

    const post = (route, body) => api(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    })

    const CSS = `
.envpx-root{display:flex;flex-direction:column;gap:14px;padding:4px 0 24px;font-size:13px}
.envpx-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.envpx-title{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}
.envpx-hint{font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary,#6b7280)}
.envpx-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.envpx-card{border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:8px;padding:12px 14px;display:flex;flex-direction:column;gap:9px}
.envpx-cardtop{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.envpx-name{font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary,#1f2328)}
.envpx-badge{font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid transparent;white-space:nowrap}
.envpx-badge.on{color:var(--dsw-alias-state-success-primary,#0a7d33);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7d33) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0a7d33) 30%,transparent)}
.envpx-badge.off{color:var(--dsw-alias-label-secondary,#6b7280);background:var(--dsw-alias-bg-layer-2,#f3f4f6);border-color:var(--dsw-alias-border-l1,#e5e7eb)}
.envpx-badge.err{color:var(--dsw-alias-state-error-primary,#b42318);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#b42318) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#b42318) 30%,transparent)}
.envpx-url{font-family:var(--dsw-font-markdown-code-font-family,ui-monospace,monospace);font-size:12px;background:var(--dsw-alias-bg-layer-2,#f3f4f6);border-radius:5px;padding:4px 8px;user-select:all}
.envpx-btn{font-size:12px;padding:4px 11px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,#d0d5dd);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2328);cursor:pointer;line-height:1.5;font-family:inherit}
.envpx-btn:hover{background:var(--dsw-alias-bg-layer-2,#f3f4f6)}
.envpx-btn:disabled{opacity:.5;cursor:default}
.envpx-btn.primary{background:var(--dsw-alias-brand-primary,#2563eb);border-color:var(--dsw-alias-brand-primary,#2563eb);color:#fff}
.envpx-btn.primary:hover{filter:brightness(1.06)}
.envpx-btn.danger{color:var(--dsw-alias-state-error-primary,#b42318);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#b42318) 30%,transparent)}
.envpx-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.envpx-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.envpx-label{font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280)}
.envpx-input,.envpx-select{font-size:12px;padding:5px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,#d0d5dd);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2328);width:100%;box-sizing:border-box;font-family:inherit}
.envpx-input:focus,.envpx-select:focus{outline:2px solid var(--dsw-focus-ring-color,#93b4f8);outline-offset:-1px}
.envpx-log{font-family:var(--dsw-font-markdown-code-font-family,ui-monospace,monospace);font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary,#6b7280);background:var(--dsw-alias-bg-layer-2,#f3f4f6);border-radius:6px;padding:8px 10px;max-height:140px;overflow:auto;white-space:pre-wrap;word-break:break-all}
.envpx-err{font-size:12px;color:var(--dsw-alias-state-error-primary,#b42318)}
.envpx-ok{font-size:12px;color:var(--dsw-alias-state-success-primary,#0a7d33)}
.envpx-check{display:flex;align-items:center;gap:5px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer}
`

    function Field(props) {
      return h('div', { className: 'envpx-field' },
        h('label', { className: 'envpx-label' }, props.label),
        props.children)
    }

    function Badge(props) {
      return h('span', { className: 'envpx-badge ' + props.kind }, props.children)
    }

    function emptyDraft() {
      return {
        name: '', desc: '', listenPort: '',
        upstreamProtocol: 'https', upstreamHost: '', upstreamPort: '', sni: '',
        originMode: 'auto', originValue: '',
        verifyCert: false, stripSecureCookie: true, enabled: true,
      }
    }

    function Panel() {
      const [state, setState] = useState({ environments: [], config: { idleMinutes: 5 } })
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState('')
      const [msg, setMsg] = useState(null)
      const [draft, setDraft] = useState(emptyDraft())
      const [probe, setProbe] = useState(null)
      const [port, setPort] = useState(String(controlPort()))
      const [tok, setTok] = useState(tokenFromStorage())
      // 编辑中的环境原名：改名保存时用它把旧条目一并替换掉
      const [editing, setEditing] = useState(null)

      const refresh = useCallback(async () => {
        try {
          const r = await api('/api/status')
          setState(r)
          setLoading(false)
        } catch (e) {
          setLoading(false)
          setMsg({ kind: 'err', text: '无法连接代理控制端口（' + controlPort() + '）：' + e.message })
        }
      }, [])

      useEffect(() => {
        refresh()
        const t = setInterval(refresh, 4000)
        return () => clearInterval(t)
      }, [refresh])

      const act = async (label, fn, okText) => {
        setBusy(label)
        setMsg(null)
        try {
          await fn()
          await refresh()
          if (okText) setMsg({ kind: 'ok', text: okText })
        } catch (e) {
          setMsg({ kind: 'err', text: e.message })
        } finally {
          setBusy('')
        }
      }

      const applyPort = () => {
        const n = Number(port)
        if (!Number.isInteger(n) || n < 1025 || n > 65535) {
          setMsg({ kind: 'err', text: '控制端口需在 1025-65535 之间' })
          return
        }
        try { window.localStorage.setItem(PORT_KEY, String(n)) } catch (e) { /* ignore */ }
        setMsg({ kind: 'ok', text: '已切换到控制端口 ' + n })
        refresh()
      }

      const applyToken = () => {
        try { window.localStorage.setItem(TOKEN_KEY, tok.trim()) } catch (e) { /* ignore */ }
        setMsg({ kind: 'ok', text: '令牌已保存到本页面' })
        refresh()
      }

      const doProbe = async () => {
        setBusy('probe')
        setProbe(null)
        setMsg(null)
        try {
          const host = draft.upstreamHost.trim()
          if (!host) throw new Error('请先填写上游地址')
          const r = await post('/api/probe', {
            host,
            port: Number(draft.upstreamPort) || undefined,
            protocol: draft.upstreamProtocol,
            sni: draft.sni || undefined,
          })
          setProbe(r)
        } catch (e) {
          setMsg({ kind: 'err', text: e.message })
        } finally {
          setBusy('')
        }
      }

      const saveEnv = async () => {
        const name = draft.name.trim()
        const port = Number(draft.listenPort)
        if (!name) { setMsg({ kind: 'err', text: '请填写环境名称' }); return }
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          setMsg({ kind: 'err', text: '本地端口需为 1024-65535 的整数' }); return
        }
        if (!draft.upstreamHost.trim()) { setMsg({ kind: 'err', text: '请填写上游地址' }); return }

        const item = {
          name,
          desc: draft.desc.trim(),
          listenPort: port,
          upstreamProtocol: draft.upstreamProtocol,
          upstreamHost: draft.upstreamHost.trim(),
          upstreamPort: Number(draft.upstreamPort) || (draft.upstreamProtocol === 'https' ? 443 : 80),
          sni: draft.sni.trim(),
          originMode: draft.originMode,
          originValue: draft.originValue.trim(),
          verifyCert: draft.verifyCert,
          stripSecureCookie: draft.stripSecureCookie,
          enabled: draft.enabled,
        }

        try {
          const raw = await api('/api/environments/raw')
          const list = Array.isArray(raw.environments) ? raw.environments : []
          // 编辑=替换原环境：只按原名(editing)过滤；撞其他环境名要报错而不是悄悄顶掉
          const next = list.filter((e) => e && e.name !== editing)
          const clashName = next.find((e) => e && e.name === item.name)
          if (clashName) throw new Error(`名称「${item.name}」已被其他环境使用，请换一个名称`)
          const clash = next.find((e) => e && e.enabled !== false && Number(e.listenPort) === port)
          if (clash) throw new Error(`本地端口 ${port} 已被「${clash.name}」使用，请换一个端口`)
          const ctrl = Number(state.config && state.config.controlPort) || controlPort()
          if (ctrl === port) throw new Error(`本地端口 ${port} 与控制端口冲突，请换一个端口`)

          await post('/api/save', { environments: next.concat([item]) })
          setMsg({ kind: 'ok', text: '已保存环境「' + item.name + '」' })
          setEditing(null)
          setDraft(emptyDraft())
          setProbe(null)
          await refresh()
        } catch (e) {
          // 保存失败时保留表单内容，只显示错误（此前会把填好的表单清空）
          setMsg({ kind: 'err', text: e.message })
        }
      }

      const removeEnv = (name) => {
        api('/api/environments/raw').then((raw) => {
          const list = Array.isArray(raw.environments) ? raw.environments : []
          return act('remove', () => post('/api/save', { environments: list.filter((e) => e && e.name !== name) }),
            '已删除环境「' + name + '」')
        }).catch((e) => setMsg({ kind: 'err', text: e.message }))
      }

      const editEnv = (env) => {
        setEditing(env.name || null)
        setDraft({
          name: env.name || '',
          desc: env.desc || '',
          listenPort: '',
          upstreamProtocol: '',
          upstreamHost: '',
          upstreamPort: '',
          sni: '',
          originMode: 'auto',
          originValue: '',
          verifyCert: false,
          stripSecureCookie: true,
          enabled: true,
        })
        // 从原始配置取完整字段
        api('/api/environments/raw').then((raw) => {
          const list = Array.isArray(raw.environments) ? raw.environments : []
          const found = list.find((e) => e && e.name === env.name)
          if (!found) return
          setDraft({
            name: found.name || '',
            desc: found.desc || '',
            listenPort: String(found.listenPort || ''),
            upstreamProtocol: found.upstreamProtocol || 'https',
            upstreamHost: found.upstreamHost || '',
            upstreamPort: String(found.upstreamPort || ''),
            sni: found.sni || '',
            originMode: found.originMode || 'auto',
            originValue: found.originValue || '',
            verifyCert: found.verifyCert === true,
            stripSecureCookie: found.stripSecureCookie !== false,
            enabled: found.enabled !== false,
          })
        }).catch((e) => setMsg({ kind: 'err', text: e.message }))
        setProbe(null)
        setMsg(null)
      }

      const running = state.environments || []
      const idle = state.config && state.config.idleMinutes != null ? state.config.idleMinutes : 5
      const keepListening = state.config && state.config.keepListening === true
      const grace = state.config && state.config.graceSeconds != null ? state.config.graceSeconds : 30
      const idleHint = keepListening
        ? '端口常驻'
        : (Number(idle) > 0 ? '空闲 ' + idle + ' 分钟自动停止' : '不自动停止')
      const setPolicy = (next) => act('policy', () => post('/api/policy', next), '运行策略已更新')

      return h('div', { className: 'envpx-root' },
        // 头部：空闲回收 / 访问令牌 / 控制端口 / 刷新
        h('div', { className: 'envpx-head' },
          h('div', { className: 'envpx-title' }, '内网环境代理'),
          h('div', { className: 'envpx-row' },
            h('span', { className: 'envpx-hint' }, idleHint),
            keepListening
              ? null
              : h('input', {
                  className: 'envpx-input', style: { width: '58px' }, title: '空闲回收分钟数，0 = 永不回收',
                  value: String(idle),
                  onChange: (e) => {
                    const v = e.target.value.replace(/[^\d.]/g, '')
                    setState((s) => ({ ...s, config: { ...s.config, idleMinutes: v } }))
                  },
                  onBlur: () => {
                    const n = Number(idle)
                    const v = Number.isFinite(n) && n >= 0 ? n : 5
                    setState((s) => ({ ...s, config: { ...s.config, idleMinutes: v } }))
                    act('idle', () => post('/api/idle', { idleMinutes: v }), '空闲回收已更新')
                  },
                }),
            keepListening ? null : h('span', { className: 'envpx-hint' }, '分钟'),
            h('span', { className: 'envpx-hint' }, '令牌'),
            h('input', {
              type: 'password', className: 'envpx-input', style: { width: '130px' },
              placeholder: 'config.json 的 token',
              value: tok, onChange: (e) => setTok(e.target.value),
            }),
            h('button', { className: 'envpx-btn', onClick: applyToken }, '应用'),
            h('span', { className: 'envpx-hint' }, '端口'),
            h('input', {
              className: 'envpx-input', style: { width: '70px' },
              value: port, onChange: (e) => setPort(e.target.value.replace(/[^\d]/g, '')),
            }),
            h('button', { className: 'envpx-btn', onClick: applyPort }, '应用'),
            h('button', { className: 'envpx-btn', onClick: refresh, disabled: !!busy }, '刷新'))),

        h('div', { className: 'envpx-hint' },
          keepListening
            ? `端口常驻：输入 ${'http://127.0.0.1:<本地端口>/'} 永远可直接访问；关闭浏览器约 ${grace} 秒后释放到上游的连接（端口保留）。`
            : '代理运行在 DSH 进程内。启用中的环境随 DSH 启动或保存后立即监听；空闲超时（可设为 0 关闭）自动释放端口。'),
        // 运行策略：端口常驻（URL 永远可用）与空闲回收二选一
        h('div', { className: 'envpx-row' },
          h('label', { className: 'envpx-check' },
            h('input', {
              type: 'checkbox', checked: keepListening,
              onChange: (e) => setPolicy({ keepListening: e.target.checked }),
            }), '端口常驻（URL 永远可用，关浏览器只释放上游连接）'),
          keepListening
            ? h('span', { className: 'envpx-hint' }, '释放宽限')
            : null,
          keepListening
            ? h('input', {
                className: 'envpx-input', style: { width: '58px' }, title: '关闭浏览器后等待多少秒释放上游连接',
                value: String(grace),
                onChange: (e) => {
                  const v = e.target.value.replace(/[^\d]/g, '')
                  setState((s) => ({ ...s, config: { ...s.config, graceSeconds: v } }))
                },
                onBlur: () => {
                  const n = Number(grace)
                  const v = Number.isFinite(n) && n >= 0 ? n : 30
                  setState((s) => ({ ...s, config: { ...s.config, graceSeconds: v } }))
                  act('policy', () => post('/api/policy', { graceSeconds: v }), '释放宽限已更新')
                },
              })
            : null,
          keepListening ? h('span', { className: 'envpx-hint' }, '秒') : null),
        h('div', { className: 'envpx-hint' },
          '控制端口与令牌只影响本页面与 Host 的连接；令牌需与插件数据目录 config.json 的 token 一致。'),

        msg ? h('div', { className: msg.kind === 'err' ? 'envpx-err' : 'envpx-ok' }, msg.text) : null,

        // 列表
        running.length === 0
          ? h('div', { className: 'envpx-hint' }, loading ? '加载中…' : '还没有配置环境。在下面添加第一个。')
          : running.map((env, i) => h('div', { className: 'envpx-card', key: env.name + i },
              h('div', { className: 'envpx-cardtop' },
                h('span', { className: 'envpx-name' }, env.name),
                env.desc ? h('span', { className: 'envpx-hint' }, env.desc) : null,
                env.running ? h(Badge, { kind: 'on' }, '运行中') : h(Badge, { kind: 'off' }, '未启动'),
                env.error && !env.running ? h(Badge, { kind: 'err' }, '出错') : null,
                h('span', { style: { flex: 1 } }),
                env.running
                  ? h('button', {
                      className: 'envpx-btn', disabled: !!busy,
                      onClick: () => act('stop', () => post('/api/stop', { name: env.name })),
                    }, '停止')
                  : h('button', {
                      className: 'envpx-btn primary', disabled: !!busy,
                      onClick: () => act('start', () => post('/api/start', { name: env.name })),
                    }, '启动'),
                h('button', { className: 'envpx-btn', onClick: () => editEnv(env) }, '编辑'),
                h('button', { className: 'envpx-btn danger', onClick: () => removeEnv(env.name) }, '删除')),
              h('div', { className: 'envpx-row' }, h('span', { className: 'envpx-url' }, env.url)),
              h('div', { className: 'envpx-hint' },
                '上游 ' + env.upstream + '  ·  Origin ' + env.origin +
                (env.running ? '  ·  空闲 ' + env.idleSeconds + 's' : '') +
                (env.running && env.upstreamConnected === false ? '  ·  上游连接已释放（下次访问自动重连）' : '') +
                (env.running && env.liveConnections ? '  ·  活动连接 ' + env.liveConnections : '')),
              env.error ? h('div', { className: 'envpx-err' }, env.error) : null,
              env.logs && env.logs.length ? h('div', { className: 'envpx-log' }, env.logs.join('\n')) : null)),

        // 表单
        h('div', { className: 'envpx-card' },
          h('div', { className: 'envpx-name' }, draft.name ? '编辑环境' : '添加环境'),
          h('div', { className: 'envpx-form' },
            h(Field, { label: '名称' }, h('input', {
              className: 'envpx-input', placeholder: '如 my-env', value: draft.name,
              onChange: (e) => setDraft({ ...draft, name: e.target.value }),
            })),
            h(Field, { label: '说明（可选）' }, h('input', {
              className: 'envpx-input', placeholder: '如 财务系统测试环境', value: draft.desc,
              onChange: (e) => setDraft({ ...draft, desc: e.target.value }),
            })),
            h(Field, { label: '本地端口（浏览器访问）' }, h('input', {
              className: 'envpx-input', placeholder: '如 18443', value: draft.listenPort,
              onChange: (e) => setDraft({ ...draft, listenPort: e.target.value.replace(/[^\d]/g, '') }),
            })),
            h(Field, { label: '上游协议' }, h('select', {
              className: 'envpx-select', value: draft.upstreamProtocol,
              onChange: (e) => setDraft({ ...draft, upstreamProtocol: e.target.value }),
            }, h('option', { value: 'https' }, 'https'), h('option', { value: 'http' }, 'http'))),
            h(Field, { label: '上游地址' }, h('input', {
              className: 'envpx-input', placeholder: '如 10.0.0.8', value: draft.upstreamHost,
              onChange: (e) => setDraft({ ...draft, upstreamHost: e.target.value }),
            })),
            h(Field, { label: '上游端口' }, h('input', {
              className: 'envpx-input', placeholder: '留空=443', value: draft.upstreamPort,
              onChange: (e) => setDraft({ ...draft, upstreamPort: e.target.value.replace(/[^\d]/g, '') }),
            })),
            h(Field, { label: 'SNI 主机名（可选）' }, h('input', {
              className: 'envpx-input', placeholder: '如 www.example.com', value: draft.sni,
              onChange: (e) => setDraft({ ...draft, sni: e.target.value }),
            })),
            h(Field, { label: 'Origin 改写策略' }, h('select', {
              className: 'envpx-select', value: draft.originMode,
              onChange: (e) => setDraft({ ...draft, originMode: e.target.value }),
            },
              h('option', { value: 'auto' }, 'auto（按上游地址）'),
              h('option', { value: 'custom' }, '自定义'),
              h('option', { value: 'keep' }, '保持原样'),
              h('option', { value: 'none' }, '移除 Origin'))),
            draft.originMode === 'custom'
              ? h(Field, { label: '自定义 Origin' }, h('input', {
                  className: 'envpx-input', placeholder: '如 https://10.0.0.9',
                  value: draft.originValue,
                  onChange: (e) => setDraft({ ...draft, originValue: e.target.value }),
                }))
              : null),

          h('div', { className: 'envpx-row' },
            h('label', { className: 'envpx-check' },
              h('input', {
                type: 'checkbox', checked: draft.verifyCert,
                onChange: (e) => setDraft({ ...draft, verifyCert: e.target.checked }),
              }), '校验上游证书（自签名环境请勿勾选）'),
            h('label', { className: 'envpx-check' },
              h('input', {
                type: 'checkbox', checked: draft.stripSecureCookie,
                onChange: (e) => setDraft({ ...draft, stripSecureCookie: e.target.checked }),
              }), '去掉 Cookie 的 Secure 标记'),
            // 说明：曾有一个「DSH 启动时自动开启」勾选框，因语义已被
            // 「启用即监听 / 端口常驻」取代且不产生任何效果，已移除。
            h('span', { className: 'envpx-hint' },
              '启用中的环境由上方「端口常驻 / 空闲回收」策略控制启动行为')),

          h('div', { className: 'envpx-row' },
            h('button', { className: 'envpx-btn', disabled: busy === 'probe', onClick: doProbe },
              busy === 'probe' ? '探测中…' : '探测上游'),
            h('button', { className: 'envpx-btn primary', disabled: !!busy, onClick: saveEnv }, '保存环境'),
            draft.name
              ? h('button', {
                  className: 'envpx-btn',
                  onClick: () => { setDraft(emptyDraft()); setProbe(null); setEditing(null); setMsg(null) },
                }, '清空')
              : null),

          probe ? h('div', { className: 'envpx-log' },
            probe.error ? '探测失败：' + probe.error : [
              '连通性：' + (probe.http ? 'HTTP ' + probe.http.status + '（' + probe.http.length + ' 字节）' : '无响应'),
              probe.cert ? [
                '证书主体：' + probe.cert.subject,
                '签发者：' + probe.cert.issuer,
                '自签名：' + (probe.cert.selfSigned ? '是' : '否'),
                '证书链长度：' + probe.cert.chainLength,
                '有效期：' + probe.cert.validFrom + ' → ' + probe.cert.validTo,
                'SAN：' + probe.cert.san,
                '',
                '提示：自签名证书无法作为信任锚导入（Windows 要求 CA 能力），',
                '      请保持「校验上游证书」不勾选。',
                '      若路由 Vary 含 Origin，说明后端有 CORS 白名单，需正确设置 Origin 策略。',
              ].join('\n') : '（明文 HTTP，无证书）',
              probe.http && probe.http.vary ? 'Vary：' + probe.http.vary : '',
            ].join('\n')) : null),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 样式：用 DOM 注入，不依赖内置 styles
        ctx.effect(() => {
          const el = document.createElement('style')
          el.setAttribute('data-plugin', '@local/dsh-env-proxy')
          el.textContent = CSS
          document.head.appendChild(el)
          return () => { try { el.remove() } catch (e) { /* ignore */ } }
        })

        ctx.slots.inject('plugins.row.config', () =>
          ctx.slots.register(
            { name: 'plugins.row.config', key: '@local/dsh-env-proxy#dsh-env-proxy' },
            Panel),
        )
      },
    }
  },
})
