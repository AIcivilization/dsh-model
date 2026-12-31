/* global window, document, fetch, navigator, setTimeout, clearTimeout, setInterval, clearInterval */
// plugin/client.js — dsh-model 的设置页（设计 §14）
//
// 手写单文件 bundle，没有构建链：由 dsh web 客户端的 ModuleLoader 注入（写法照 dsh-vps-manager）。
// 挂在「设置 → dsh-model」：来源开关 + 订阅用量、API key 状态、模型统计。
// 界面只通过 /api-dsh-model/call 调宿主，宿主再转给 dsh-model 守护进程；页面拿不到任何密钥。
// 硬约束：界面崩了不能影响 dsh，注册一律包在 try/catch 里。

window.__ModuleLoader__.load({
  id: 'dsh-model',
  factory: (require) => {
    const module = { exports: {} }
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    // —— 语言：跟着页面（dsh 只有中文、英文两种）——
    const isZh = () => {
      const l = (document.documentElement.lang || navigator.language || 'zh').toLowerCase()
      return l.startsWith('zh')
    }
    const L = (zh, en) => (isZh() ? zh : en)

    // —— 调宿主 ——
    let token = window.__DSH_MODEL_TOKEN__ || ''
    async function refreshToken() {
      const r = await fetch('/api-dsh-model/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' })
      const j = await r.json().catch(() => ({}))
      if (j.token) token = j.token
    }
    async function api(method, path, body, retried) {
      const r = await fetch('/api-dsh-model/call', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-dsh-model-token': token },
        body: JSON.stringify({ method, path, lang: isZh() ? 'zh' : 'en', ...(body !== undefined ? { body } : {}) }),
      })
      const j = await r.json().catch(() => ({}))
      if (r.status === 403 && !retried && j?.error?.code === 'refused') {
        await refreshToken()
        return api(method, path, body, true)
      }
      if (!r.ok || j?.error) {
        const e = new Error(j?.error?.message || `HTTP ${r.status}`)
        e.code = j?.error?.code
        e.hint = j?.error?.hint
        throw e
      }
      return j
    }

    // —— 样式（用 dsh 的颜色变量，跟随明暗主题）——
    const C = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      sub: 'var(--dsw-alias-label-secondary, #888)',
      faint: 'var(--dsw-alias-label-tertiary, #999)',
      border: 'var(--dsw-alias-border-l3, rgba(127,127,127,.25))',
      layer: 'var(--dsw-alias-bg-layer-1, transparent)',
      base: 'var(--dsw-alias-bg-base, #fff)',
      ok: 'var(--dsw-alias-state-success-primary, #1a7f37)',
      warn: 'var(--dsw-alias-state-warn-primary, #b7791f)',
      err: 'var(--dsw-alias-state-error-primary, #cf222e)',
      accent: 'var(--primary, #4d6bfe)',
      accentFg: 'var(--primary-foreground, #fff)',
    }
    const S = {
      section: { margin: '0 0 28px' },
      h: { fontSize: 15, fontWeight: 600, margin: '0 0 4px', color: C.text },
      note: { fontSize: 12, color: C.sub, margin: '0 0 12px', lineHeight: 1.6 },
      card: { border: `1px solid ${C.border}`, borderRadius: 10, background: C.layer, overflow: 'hidden' },
      row: { padding: '12px 14px', borderTop: `1px solid ${C.border}` },
      rowFirst: { padding: '12px 14px' },
      line: { display: 'flex', alignItems: 'center', gap: 10, minHeight: 28 },
      label: { fontSize: 14, fontWeight: 500, color: C.text },
      meta: { fontSize: 12, color: C.sub },
      grow: { flex: 1, minWidth: 0 },
      btn: { fontSize: 12, padding: '4px 10px', borderRadius: 6, border: `1px solid ${C.border}`, background: 'transparent', color: C.text, cursor: 'pointer' },
      btnPrimary: { fontSize: 12, padding: '5px 12px', borderRadius: 6, border: 'none', background: C.accent, color: C.accentFg, cursor: 'pointer' },
      input: { fontSize: 13, padding: '6px 8px', borderRadius: 6, border: `1px solid ${C.border}`, background: C.base, color: C.text, minWidth: 0 },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: { textAlign: 'left', fontWeight: 500, color: C.sub, padding: '6px 10px', borderBottom: `1px solid ${C.border}` },
      td: { padding: '6px 10px', borderBottom: `1px solid ${C.border}`, color: C.text, whiteSpace: 'nowrap' },
    }

    // —— 小部件 ——
    function Switch({ on, busy, onChange, label }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': on,
        'aria-label': label,
        disabled: busy,
        onClick: () => onChange(!on),
        style: {
          width: 36, height: 20, borderRadius: 10, border: 'none', padding: 2, cursor: busy ? 'wait' : 'pointer', flex: 'none',
          background: on ? C.ok : 'var(--dsw-alias-border-l4, rgba(127,127,127,.4))', opacity: busy ? 0.6 : 1, transition: 'background .15s',
        },
      }, h('span', { style: { display: 'block', width: 16, height: 16, borderRadius: 8, background: '#fff', transform: on ? 'translateX(16px)' : 'none', transition: 'transform .15s' } }))
    }

    function Bar({ pct }) {
      const p = Math.max(0, Math.min(100, pct))
      const color = p >= 90 ? C.err : p >= 70 ? C.warn : C.ok
      return h('span', { style: { display: 'inline-block', width: 120, height: 6, borderRadius: 3, background: 'var(--dsw-alias-border-l2, rgba(127,127,127,.2))', verticalAlign: 'middle', overflow: 'hidden' } },
        h('span', { style: { display: 'block', width: `${p}%`, height: '100%', background: color } }))
    }

    /** 距离 iso 还有多久："2 天 3 小时" / "3 小时 5 分" / "12 分"；已过去返回 '' */
    const dur = (iso) => {
      const ms = iso ? Date.parse(iso) - Date.now() : NaN
      if (!(ms > 0)) return ''
      const m = Math.max(1, Math.round(ms / 60000))
      const d = Math.floor(m / 1440)
      const hh = Math.floor((m % 1440) / 60)
      const mm = m % 60
      return d ? L(`${d} 天 ${hh} 小时`, `${d}d ${hh}h`) : hh ? L(`${hh} 小时 ${mm} 分`, `${hh}h ${mm}m`) : L(`${mm} 分`, `${mm}m`)
    }
    const until = (iso) => {
      if (!iso) return ''
      const t = dur(iso)
      return t ? L(`${t}后重置`, `resets in ${t}`) : L('即将重置', 'resetting')
    }
    /** 额度用完了吗：用完的窗口里最晚恢复的那个时间（全部恢复才能用）；积分用完也算 */
    const exhausted = (usage) => {
      if (!usage || usage.noAccess) return null
      const full = (usage.windows || []).filter((w) => w.usedPercent != null && w.usedPercent >= 100)
      if (full.length) {
        const at = full.map((w) => w.resetAt).filter(Boolean).sort().pop()
        return { at }
      }
      const c = usage.credits
      if (c && !c.unlimited && c.remaining <= 0) return { at: c.next && c.next.renews ? c.next.at : undefined }
      return null
    }
    const winLabel = (w) => ({ '5h': L('5 小时', '5 hours'), '7d': L('每周', 'Weekly'), '30d': L('每月', 'Monthly'), quota: L('总额度', 'Quota'), 'Opus 7d': L('Opus 每周', 'Opus weekly'), 'Sonnet 7d': L('Sonnet 每周', 'Sonnet weekly') }[w.label] || w.label)
    const pct = (x) => (x == null ? '-' : `${Math.round(x * 100)}%`)
    const ms = (x) => (x == null ? '-' : x >= 1000 ? `${(x / 1000).toFixed(1)}s` : `${x}ms`)
    const ago = (iso) => {
      if (!iso) return '-'
      const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
      return m < 1 ? L('刚刚', 'just now') : m < 60 ? L(`${m} 分钟前`, `${m}m ago`) : m < 1440 ? L(`${Math.round(m / 60)} 小时前`, `${Math.round(m / 60)}h ago`) : L(`${Math.round(m / 1440)} 天前`, `${Math.round(m / 1440)}d ago`)
    }
    const rateColor = (x) => (x == null ? C.sub : x >= 0.98 ? C.ok : x >= 0.9 ? C.warn : C.err)

    function Usage({ usage, subscribeUrl }) {
      if (!usage) return null
      if (usage.noAccess) {
        return h('div', { style: { ...S.line, alignItems: 'flex-start', fontSize: 12, color: C.warn, marginTop: 6, paddingLeft: 46, lineHeight: 1.6 } },
          h('span', { style: S.grow }, L(`当前账号没有可用订阅，调用会被拒绝（不会扣费），所以它的模型已在 dsh 中隐藏。开通后把开关关掉再打开即可恢复。${usage.error ? `（${usage.error}）` : ''}`, 'This account has no usable subscription — calls are refused (no charge), so its models are hidden in dsh. After subscribing, turn the switch off and on again.')),
          subscribeUrl ? h('a', { href: subscribeUrl, target: '_blank', rel: 'noopener noreferrer', style: { ...S.btnPrimary, textDecoration: 'none', flex: 'none' } }, L('去开通 ↗', 'Subscribe ↗')) : null)
      }
      if (usage.unsupported) return h('div', { style: { ...S.meta, marginTop: 6, paddingLeft: 46 } }, L('已实测可以调用；用量暂不支持查询', 'Tested OK; usage not available yet'))
      const lines = []
      if (usage.plan) lines.push(h('div', { key: 'plan', style: { ...S.meta, marginTop: 6 } }, `${L('套餐', 'Plan')}：${usage.plan}`))
      for (const w of usage.windows || []) {
        lines.push(h('div', { key: w.id, style: { ...S.line, minHeight: 22, fontSize: 12, color: C.text } },
          h('span', { style: { width: 72, color: C.sub } }, winLabel(w)),
          w.usedPercent != null ? h(Bar, { pct: w.usedPercent }) : null,
          w.usedPercent != null ? h('span', { style: { width: 40, textAlign: 'right' } }, `${Math.round(w.usedPercent)}%`) : null,
          w.used != null && w.limit != null ? h('span', { style: { color: C.sub } }, `${w.used}/${w.limit}`) : null,
          h('span', { style: { color: C.faint } }, until(w.resetAt))))
      }
      if (usage.credits) {
        const c = usage.credits
        lines.push(h('div', { key: 'credits', style: { ...S.line, minHeight: 22, fontSize: 12 } },
          h('span', { style: { width: 72, color: C.sub } }, L('积分', 'Credits')),
          c.total ? h(Bar, { pct: 100 - (c.remaining / c.total) * 100 }) : null,
          h('span', null, c.unlimited ? L('不限量', 'Unlimited') : L(`剩余 ${c.remaining.toLocaleString()}${c.total ? ` / ${c.total.toLocaleString()}` : ''}`, `${c.remaining.toLocaleString()} left${c.total ? ` of ${c.total.toLocaleString()}` : ''}`)),
          c.next && dur(c.next.at) ? h('span', { style: { color: !c.next.renews && Date.parse(c.next.at) - Date.now() < 3 * 86400000 ? C.warn : C.faint } },
            c.next.renews
              ? (c.next.amount ? L(`${c.next.amount.toLocaleString()} 积分 ${dur(c.next.at)}后重置`, `${c.next.amount.toLocaleString()} reset in ${dur(c.next.at)}`) : L(`${dur(c.next.at)}后重置`, `resets in ${dur(c.next.at)}`))
              : L(`${c.next.amount.toLocaleString()} 积分 ${dur(c.next.at)}后到期，先用这些`, `${c.next.amount.toLocaleString()} expire in ${dur(c.next.at)}; use them first`)) : null))
      }
      if (usage.error) lines.push(h('div', { key: 'err', style: { fontSize: 12, color: C.warn, marginTop: 4 } }, `${L('用量暂不可用', 'Usage unavailable')}：${usage.error}`))
      return h('div', { style: { marginTop: 4, paddingLeft: 46 } }, lines)
    }

    // —— 登录弹窗 ——
    function Modal({ title, children, onClose }) {
      return h('div', {
        role: 'dialog', 'aria-modal': true,
        style: { position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
        onClick: (e) => { if (e.target === e.currentTarget) onClose() },
      }, h('div', { style: { width: 'min(520px, 100%)', background: C.base, color: C.text, borderRadius: 12, padding: 20, boxShadow: 'var(--dsw-elevation-soft, 0 8px 30px rgba(0,0,0,.2))' } },
        h('div', { style: { ...S.line, marginBottom: 12 } }, h('div', { style: { ...S.h, ...S.grow, margin: 0 } }, title), h('button', { type: 'button', style: S.btn, onClick: onClose }, L('关闭', 'Close'))),
        children))
    }

    async function copy(text) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        // 非安全上下文（http 访问）没有 clipboard API：退回老办法
        try {
          const t = document.createElement('textarea')
          t.value = text
          t.style.position = 'fixed'
          t.style.opacity = '0'
          document.body.appendChild(t)
          t.select()
          const done = document.execCommand('copy')
          t.remove()
          return done
        } catch {
          return false
        }
      }
    }

    /** 复制按钮：get 可以是异步取值（例如取完整 key）；点完显示"已复制" */
    function CopyButton({ get, label, style }) {
      const [state, setState] = useState('')
      const timer = useRef(null)
      useEffect(() => () => clearTimeout(timer.current), [])
      const onClick = async () => {
        let done = false
        try { done = await copy(typeof get === 'function' ? await get() : get) } catch { done = false }
        setState(done ? 'ok' : 'fail')
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setState(''), 1500)
      }
      return h('button', { type: 'button', style: { ...S.btn, ...(style || {}), ...(state === 'ok' ? { color: C.ok } : state === 'fail' ? { color: C.err } : {}) }, onClick },
        state === 'ok' ? L('已复制', 'Copied') : state === 'fail' ? L('复制失败', 'Copy failed') : (label || L('复制', 'Copy')))
    }

    // —— 访问地址 ——
    function EndpointCard({ endpoints }) {
      if (!endpoints) return null
      const rows = [
        ...(endpoints.public ? [{ id: 'public', name: L('外网地址', 'Public'), url: endpoints.public, note: L('你的电脑、手机或其他软件用这个', 'Use this from your computer, phone or other tools') }] : []),
        { id: 'local', name: L('本机地址', 'Local'), url: endpoints.local, note: endpoints.public ? L('只在这台服务器上能用（dsh 自己用的就是它）', 'Only works on this server (dsh itself uses it)') : L('只在本机能用；要从别的设备访问，在服务器上执行 dsh-model remote enable', 'Only works on this machine; to reach it from other devices run dsh-model remote enable') },
      ]
      return h('div', { style: S.section },
        h('div', { style: S.h }, L('访问地址', 'Endpoint')),
        h('p', { style: S.note }, L('所有模型都经同一个 OpenAI 兼容端点提供：Base URL 填下面的地址，API key 用下方任意一把。', 'Every model is served from one OpenAI-compatible endpoint: use the address below as Base URL and any key below as the API key.')),
        h('div', { style: S.card }, rows.map((r, i) => h('div', { key: r.id, style: i ? S.row : S.rowFirst },
          h('div', { style: S.line },
            h('span', { style: { ...S.label, width: 72, flex: 'none' } }, r.name),
            h('code', { style: { ...S.mono, ...S.grow, wordBreak: 'break-all' } }, r.url),
            h(CopyButton, { get: r.url })),
          h('div', { style: { ...S.meta, paddingLeft: 82 } }, r.note)))))
    }

    function LoginDialog({ source, session, onDone, onClose }) {
      const [s, setS] = useState(session)
      const [paste, setPaste] = useState('')
      const [msg, setMsg] = useState('')
      useEffect(() => {
        let stop = false
        const tick = async () => {
          if (stop) return
          try {
            const st = await api('GET', `/login/${encodeURIComponent(session.id)}`)
            setS(st)
            if (st.status === 'ok') { onDone(); return }
            if (st.status === 'error' || st.status === 'cancelled') return
          } catch { /* 网络抖动：下一轮 */ }
          setTimeout(tick, 2000)
        }
        const t = setTimeout(tick, 2000)
        return () => { stop = true; clearTimeout(t) }
      }, [session.id])
      const submit = async (value) => {
        const v = String(value ?? paste).trim()
        if (!v) return
        const lobster = source.id === 'lobsterai-checkin'
        // LobsterAI 的回调在 127.0.0.1/auth/callback：整条地址、查询串（code=…&state=…）或裸授权码都认
        const ok = lobster
          ? /(?:^|[?&])code=[^&\s]+/.test(v) || /^[A-Za-z0-9._~-]+$/.test(v)
          : /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/.*[?&]code=/i.test(v)
        if (!ok) {
          setMsg(lobster
            ? L('这不像登录完成后的回调地址：请复制浏览器地址栏里那一整条 http://127.0.0.1:…/auth/callback?code=…&state=… 地址', 'This does not look like the callback address: copy the full http://127.0.0.1:…/auth/callback?code=…&state=… address from the browser')
            : L('这不像授权后的跳转地址：应以 http://localhost 或 http://127.0.0.1 开头，并带 code=', 'This does not look like the redirect address: it should start with http://localhost or http://127.0.0.1 and contain code='))
          return
        }
        setMsg(L('已提交，等待确认…', 'Submitted, waiting…'))
        try { await api('POST', `/login/${encodeURIComponent(session.id)}/callback`, { redirectUrl: v }) } catch (e) { setMsg(e.message) }
      }
      const fromClipboard = async () => {
        try {
          const t = (await navigator.clipboard.readText()).trim()
          setPaste(t)
          await submit(t)
        } catch {
          setMsg(L('浏览器不允许读剪贴板：请手动粘贴到输入框', 'The browser blocked clipboard access: paste into the box manually'))
        }
      }
      const cancel = async () => {
        try { await api('DELETE', `/login/${encodeURIComponent(session.id)}`) } catch { /* ignore */ }
        onClose()
      }
      return h(Modal, { title: L(`登录 ${source.label}`, `Sign in to ${source.label}`), onClose: cancel },
        h('p', { style: S.note }, L('在浏览器里打开下面的链接并授权（这台服务器不需要浏览器，用你自己的电脑或手机都行）。', 'Open this link in a browser and approve (any device works; this server needs no browser).')),
        h('div', { style: { ...S.line, marginBottom: 10 } },
          h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', style: { ...S.btnPrimary, textDecoration: 'none' } }, L('打开授权页', 'Open authorization page')),
          h('button', { type: 'button', style: S.btn, onClick: () => copy(s.url) }, L('复制链接', 'Copy link'))),
        s.userCode ? h('div', { style: { ...S.line, marginBottom: 10 } },
          h('span', { style: S.meta }, L('授权页要求输入的码：', 'Code to enter:')),
          h('span', { style: { ...S.mono, fontSize: 18, fontWeight: 600, letterSpacing: 2 } }, s.userCode),
          h('button', { type: 'button', style: S.btn, onClick: () => copy(s.userCode) }, L('复制', 'Copy'))) : null,
        s.needsPaste ? h('div', { style: { marginBottom: 10 } },
          h('div', { style: { ...S.note, color: C.text } },
            h('div', null, L('授权完成后还差一步：', 'One more step after approving:')),
            h('div', null, L('① 浏览器会跳到一个打不开的页面（「无法访问此网站」「拒绝连接」），地址以 http://localhost 或 http://127.0.0.1 开头——这是正常的。', '① The browser lands on a page that cannot load ("This site can\'t be reached"), starting with http://localhost or http://127.0.0.1 — that is expected.')),
            h('div', null, L('② 复制那个页面地址栏里的完整地址，回到这里点「从剪贴板粘贴」（或粘到输入框点提交）。', '② Copy the full address from its address bar, come back and press "Paste from clipboard" (or paste into the box and submit).')),
            h('div', { style: { color: C.sub } }, L(`这个跳转地址是 ${source.label} 写死的，服务商只接受它，没法换成网址；所以要你把它带回来。`, `${source.label} fixes this redirect address and accepts nothing else, so it cannot be a web URL; you carry it back instead.`))),
          h('div', { style: S.line },
            h('input', { style: { ...S.input, ...S.grow }, placeholder: 'http://127.0.0.1:…/callback?code=…', value: paste, onChange: (e) => setPaste(e.target.value), onPaste: (e) => { const t = e.clipboardData?.getData('text'); if (t) setTimeout(() => void submit(t), 0) } }),
            h('button', { type: 'button', style: S.btnPrimary, onClick: fromClipboard }, L('从剪贴板粘贴', 'Paste from clipboard')),
            h('button', { type: 'button', style: S.btn, onClick: () => void submit() }, L('提交', 'Submit')))) : null,
        h('p', { style: { ...S.note, marginTop: 4 } }, L('授权页本身报错（例如 Operation timed out、糟糕出错了）多半是你的浏览器访问该网站的网络问题：换个代理节点，在那个页面点「重试」。', 'If the authorization page itself errors (e.g. "Operation timed out"), it is usually your browser\'s network path to that site: switch proxy nodes and press Retry on that page.')),
        h('div', { style: { fontSize: 12, color: s.status === 'error' ? C.err : C.sub } },
          s.status === 'pending' ? (msg || L('等待授权中…', 'Waiting for approval…')) : s.status === 'ok' ? L('已登录', 'Signed in') : `${L('登录没有完成', 'Login did not complete')}：${s.error || s.status}`))
    }

    /** 填 API key：OpenCode Zen，以及 Gemini / Groq / OpenRouter / 硅基流动 / DeepSeek / 其他 OpenAI 兼容服务 */
    function KeyDialog({ source, onDone, onClose }) {
      const opencode = !source || source.kind === 'opencode'
      // 地址要用户填的：其他 OpenAI 兼容服务、手动加的 custom-*、Cloudflare（地址里带账户 ID）
      const custom = Boolean(source && (source.id === 'custom' || source.id === 'cloudflare' || /^custom-/.test(source.id)))
      const basePlaceholder = source && source.id === 'cloudflare' ? 'https://api.cloudflare.com/client/v4/accounts/<账户 ID>/ai/v1' : 'https://api.example.com/v1'
      const [key, setKey] = useState('')
      const [base, setBase] = useState('')
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const submit = async () => {
        setBusy(true)
        setMsg(opencode ? L('正在用一个免费模型实测这把 key…', 'Testing the key against a free model…') : L('正在用这把 key 读取模型列表…', 'Reading the model list with this key…'))
        try {
          if (opencode) await api('POST', '/opencode/key', { key: key.trim() })
          else await api('POST', `/apikey/${source.id}`, { key: key.trim(), ...(custom ? { baseUrl: base.trim() } : {}) })
          onDone()
        } catch (e) {
          setMsg(e.hint ? `${e.message}（${e.hint}）` : e.message)
          setBusy(false)
        }
      }
      const label = opencode ? 'OpenCode Zen' : source.label
      const link = opencode ? 'https://opencode.ai/auth' : source.subscribeUrl
      return h(Modal, { title: label, onClose },
        h('p', { style: S.note },
          opencode
            ? L('需要你的 OpenCode Zen API key（要先充值）。写入前会先用一个免费模型实测。', 'Needs your OpenCode Zen API key (top-up required). It is tested against a free model first.')
            : custom
              ? L('填服务的地址（以 /v1 结尾）和 API key。保存前会用它读取一次模型列表，读得到才保存。', 'Enter the service URL (ending in /v1) and the API key. It reads the model list once before saving.')
              : L(`填 ${label} 的 API key。保存前会用它读取一次模型列表（不花额度），读得到才保存。${source.pricing ? source.pricing.zh + '。' : ''}`, `Enter your ${label} API key. It reads the model list once before saving (no quota used).${source.pricing ? ' ' + source.pricing.en + '.' : ''}`),
          link ? h('a', { href: link, target: '_blank', rel: 'noopener noreferrer', style: { color: C.accent, marginLeft: 6 } }, L('去创建 key ↗', 'Create a key ↗')) : null),
        custom ? h('div', { style: { ...S.line, marginBottom: 8 } }, h('input', { style: { ...S.input, ...S.grow }, placeholder: basePlaceholder, value: base, onChange: (e) => setBase(e.target.value) })) : null,
        h('div', { style: S.line },
          h('input', { type: 'password', style: { ...S.input, ...S.grow }, placeholder: 'API key', value: key, onChange: (e) => setKey(e.target.value) }),
          h('button', { type: 'button', style: S.btnPrimary, disabled: busy || !key.trim() || (custom && !base.trim() && !/^custom-/.test(source.id)), onClick: submit }, L('保存', 'Save'))),
        msg ? h('div', { style: { ...S.meta, marginTop: 8 } }, msg) : null)
    }

    // —— 来源 ——
    const RISKY_KEY = 'dsh-model.showRisky'
    const REST_KEY = 'dsh-model.showSignedOut'
    /** 用户选过就按他选的；没选过返回 null（由是否已有登录的来源决定） */
    const readShowRest = () => {
      try {
        const v = window.localStorage.getItem(REST_KEY)
        return v === '1' ? true : v === '0' ? false : null
      } catch {
        return null
      }
    }
    const readRisky = () => {
      try { return window.localStorage.getItem(RISKY_KEY) === '1' } catch { return false }
    }
    /** 勾选这个来源的哪些模型显示在 dsh 里（统一端点照常提供全部） */
    function ModelPicker({ source, onClose }) {
      const [data, setData] = useState(null)
      const [sel, setSel] = useState(new Set())
      const [q, setQ] = useState('')
      const [msg, setMsg] = useState('')
      const [saving, setSaving] = useState(false)
      const [tests, setTests] = useState({})
      const test = async (id, batch) => {
        setTests((t) => ({ ...t, [id]: { running: true } }))
        try {
          const r = await api('POST', '/models/test', { model: id, ...(batch ? { batch: true } : {}) })
          setTests((t) => ({ ...t, [id]: r }))
          return r
        } catch (e) {
          const r = { ok: false, advice: e.message }
          setTests((t) => ({ ...t, [id]: r }))
          return r
        }
      }
      // 「全部测一下」（GitHub #7）：按列表（搜索后）逐个测，一次一个、隔开一点，免得撞上免费档的每分钟限速。
      // 收费模型测一次也要花一点钱：先问，不同意就只测不花钱的
      const [all, setAll] = useState(null) // { done, total, ok, stop }
      const stopRef = useRef(false)
      useEffect(() => () => { stopRef.current = true }, []) // 收起面板就停
      const testAll = async (list) => {
        const paid = list.filter((m) => m.paid)
        let targets = list
        if (paid.length && !window.confirm(L(`这里有 ${paid.length} 个收费模型：每个会发一次很短的测试请求，会花一点钱（有赠送额度的先扣赠送额度）。\n\n确定：连收费的一起测\n取消：只测不花钱的 ${list.length - paid.length} 个`, `${paid.length} of these are paid models: each gets one very short test request, which costs a little (gift credit first where the provider does that).\n\nOK: test the paid ones too\nCancel: only the ${list.length - paid.length} that cost nothing`))) targets = list.filter((m) => !m.paid)
        if (!targets.length) return
        stopRef.current = false
        let ok = 0
        let learned = false
        setAll({ done: 0, total: targets.length, ok: 0 })
        for (let i = 0; i < targets.length && !stopRef.current; i++) {
          if (i) await new Promise((r) => setTimeout(r, 1500))
          const r = await test(targets[i].id, true)
          if (r.ok) ok++
          if (r.learned) learned = true
          setAll({ done: i + 1, total: targets.length, ok })
        }
        setAll((a) => a && { ...a, finished: true, stopped: stopRef.current })
        // 测出用不了的已经记下：全部测完再同步一次 dsh 的模型列表
        if (learned) await api('POST', '/models/test-done', {}).catch(() => {})
      }
      useEffect(() => {
        let alive = true
        api('GET', `/sources/${source.id}/models`).then((r) => {
          if (!alive) return
          setData(r)
          setSel(new Set(r.models.filter((m) => m.selected).map((m) => m.id)))
        }, (e) => alive && setMsg(e.message))
        return () => { alive = false }
      }, [source.id])
      if (!data) return h('div', { style: { ...S.meta, paddingLeft: 46, marginTop: 8 } }, msg || L('加载中…', 'Loading…'))
      // 勾一个收费模型：先说清楚会花钱，用户确认了才勾（§14.37）
      const flip = (id) => {
        const m = data.models.find((x) => x.id === id)
        if (m && m.paid && !sel.has(id) && !window.confirm(L(`「${m.name}」是收费模型：在 dsh 里用它，每次请求都会花钱（有赠送额度的先扣赠送额度）。确定要放进 dsh 的模型列表吗？`, `"${m.name}" is a paid model: every request through it in dsh costs money (gift credit first where the provider does that). Put it in the dsh model list?`))) return
        setSel((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n })
      }
      const save = async (models) => {
        setSaving(true)
        setMsg('')
        try {
          await api('POST', `/sources/${source.id}/models`, { models })
          onClose(true)
        } catch (e) {
          setMsg(e.message)
        } finally {
          setSaving(false)
        }
      }
      const shown = data.models.filter((m) => !q || `${m.name} ${m.id}`.toLowerCase().includes(q.toLowerCase()))
      return h('div', { style: { marginTop: 10, marginLeft: 46, padding: 10, border: `1px solid ${C.border}`, borderRadius: 8 } },
        data.models.some((m) => m.paid) ? h('div', { style: { fontSize: 12, color: C.warn, marginBottom: 6 } }, L('默认只勾不花钱的模型；标「收费」的要你亲手勾，勾的时候会再确认一次。', 'Only models that cost nothing are checked by default; ones marked "Paid" have to be checked by hand, with a confirmation.')) : null,
        h('div', { style: { ...S.line, marginBottom: 6, flexWrap: 'wrap' } },
          h('span', { style: { ...S.meta, ...S.grow } }, L(`勾选的模型显示在 dsh 的模型列表里（已选 ${sel.size} / ${data.models.length}）。其他软件经统一端点仍可用全部模型。`, `Checked models appear in dsh's model list (${sel.size} / ${data.models.length} selected). Other tools can still use every model through the endpoint.`)),
          data.models.length > 10 ? h('input', { style: { ...S.input, width: 140 }, placeholder: L('搜索', 'Search'), value: q, onChange: (e) => setQ(e.target.value) }) : null,
          all && !all.finished
            ? h('button', { type: 'button', style: S.btn, onClick: () => { stopRef.current = true } }, L(`停止（${all.done} / ${all.total}）`, `Stop (${all.done} / ${all.total})`))
            : h('button', { type: 'button', style: S.btn, disabled: !shown.length, title: L('按列表一个一个测（一次一个，隔 1.5 秒）', 'Tests the listed models one by one (one at a time, 1.5 s apart)'), onClick: () => void testAll(shown) }, q ? L(`测搜到的 ${shown.length} 个`, `Test these ${shown.length}`) : L('全部测一下', 'Test all'))),
        all && all.finished ? h('div', { style: { ...S.meta, marginBottom: 6 } }, L(`${all.stopped ? '已停止：' : ''}测了 ${all.done} 个，${all.ok} 个可用${all.done - all.ok ? `，${all.done - all.ok} 个没通（原因写在每一行后面）` : ''}`, `${all.stopped ? 'Stopped: ' : ''}${all.done} tested, ${all.ok} working${all.done - all.ok ? `, ${all.done - all.ok} failed (reason on each row)` : ''}`)) : null,
        h('div', { style: { maxHeight: 300, overflowY: 'auto' } }, shown.map((m) => h('label', { key: m.id, style: { ...S.line, minHeight: 26, fontSize: 13, cursor: 'pointer' } },
          h('input', { type: 'checkbox', checked: sel.has(m.id), onChange: () => flip(m.id) }),
          h('span', { style: S.grow }, m.name),
          m.paid ? h('span', { style: { fontSize: 11, color: C.err } }, L('收费', 'Paid')) : null,
          m.recommended ? h('span', { style: { fontSize: 11, color: C.accent } }, L('推荐', 'Suggested')) : null,
          tests[m.id] ? h('span', { style: { fontSize: 11, color: tests[m.id].running ? C.sub : tests[m.id].ok ? C.ok : C.err, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: tests[m.id].message || tests[m.id].reply || '' },
            tests[m.id].running ? L('测试中…', 'Testing…') : tests[m.id].ok ? L(`可用 · ${(tests[m.id].ms / 1000).toFixed(1)} 秒${tests[m.id].reply ? ` · ${tests[m.id].reply}` : ''}`, `OK · ${(tests[m.id].ms / 1000).toFixed(1)}s${tests[m.id].reply ? ` · ${tests[m.id].reply}` : ''}`) : `${tests[m.id].retryAt ? L(`约 ${dur(tests[m.id].retryAt) || '片刻'}后恢复（${hhmm(tests[m.id].retryAt)}）· `, `back in about ${dur(tests[m.id].retryAt) || 'a moment'} (${hhmm(tests[m.id].retryAt)}) · `) : ''}${tests[m.id].advice || L('不可用', 'Not working')}`) : null,
          tests[m.id]?.ok && tests[m.id].note ? h('span', { style: { fontSize: 11, color: C.warn } }, tests[m.id].note) : null,
          h('button', { type: 'button', style: { ...S.btn, padding: '2px 8px' }, disabled: tests[m.id]?.running, onClick: (e) => { e.preventDefault(); void test(m.id) } }, L('测一下', 'Test'))))),
        msg ? h('div', { style: { fontSize: 12, color: C.err, marginTop: 6 } }, msg) : null,
        h('div', { style: { ...S.line, marginTop: 8, flexWrap: 'wrap' } },
          h('button', { type: 'button', style: S.btnPrimary, disabled: saving, onClick: () => save([...sel]) }, saving ? L('保存中…', 'Saving…') : L('保存', 'Save')),
          h('button', { type: 'button', style: S.btn, disabled: saving, onClick: () => save(null) }, L('恢复推荐', 'Use suggested')),
          // 「全选」只选不花钱的；收费的要一个个亲手勾
          h('button', { type: 'button', style: S.btn, onClick: () => setSel(new Set(data.models.filter((m) => !m.paid).map((m) => m.id))) }, data.models.some((m) => m.paid) ? L('全选免费的', 'All free ones') : L('全选', 'All')),
          h('button', { type: 'button', style: S.btn, onClick: () => setSel(new Set()) }, L('全不选', 'None')),
          h('span', { style: S.grow }),
          h('button', { type: 'button', style: S.btn, onClick: () => onClose(false) }, L('取消', 'Cancel'))))
    }

    function SourcesCard({ sources, reload, onLogin, onKey }) {
      const [picking, setPicking] = useState('')
      const [busy, setBusy] = useState({})
      const [err, setErr] = useState('')
      const [showRisky, setShowRisky] = useState(readRisky)
      const toggleRisky = (v) => {
        setShowRisky(v)
        try { window.localStorage.setItem(RISKY_KEY, v ? '1' : '0') } catch { /* 无痕模式等：只在本次生效 */ }
      }
      // 高风险来源默认隐藏；已登录的照常显示，方便退出登录
      const visible = sources.filter((s) => showRisky || !s.risky || s.loggedIn)
      const hidden = sources.length - visible.length
      const toggle = async (s, on) => {
        setErr('')
        setBusy((b) => ({ ...b, [s.id]: true }))
        try {
          if (!on) await api('POST', `/sources/${s.id}/disable`)
          else if ((s.kind === 'opencode' || s.kind === 'apikey') && !s.loggedIn) onKey(s)
          else {
            let r = await api('POST', `/sources/${s.id}/enable`, {})
            if (r.riskNotice) {
              if (!window.confirm(r.riskNotice)) return
              r = await api('POST', `/sources/${s.id}/enable`, { acceptRisk: true })
            }
            if (r.login) onLogin(s, r.login)
          }
          await reload()
        } catch (e) {
          setErr(`${s.label}：${e.message}`)
        } finally {
          setBusy((b) => ({ ...b, [s.id]: false }))
        }
      }
      const logout = async (s) => {
        if (!window.confirm(s.kind === 'apikey' ? L(`删除 ${s.label} 的 key？（它的模型会从 dsh 里消失）`, `Remove the ${s.label} key? (its models disappear from dsh)`) : L(`退出 ${s.label} 的登录？（它的模型会从 dsh 里消失）`, `Sign out of ${s.label}? (its models disappear from dsh)`))) return
        try { await api('POST', `/sources/${s.id}/logout`); await reload() } catch (e) { setErr(e.message) }
      }
      // 本机模型服务改地址（§14.51）：LM Studio / Ollama 装在别的机器上时填那台的地址；留空 = 恢复默认
      const changeBase = async (s) => {
        const v = window.prompt(L(`${s.label} 的地址（装在别的机器上就填那台的，比如 http://192.168.1.20:${s.id === 'ollama' ? 11434 : 1234}）。\n留空恢复默认（本机）。`, `${s.label} address (if it runs on another machine, enter that one, e.g. http://192.168.1.20:${s.id === 'ollama' ? 11434 : 1234}).\nLeave empty for the default (this machine).`), s.customBase ? s.base.replace(/\/v1$/, '') : '')
        if (v === null) return
        setBusy((b) => ({ ...b, [s.id]: true }))
        try { await api('POST', `/sources/${s.id}/base`, { base: v.trim() || null }); setErr(''); await reload() } catch (e) { setErr(e.message) } finally { setBusy((b) => ({ ...b, [s.id]: false })) }
      }
      // 已登录的照常列出；没登录的收进一个可折叠的列表（默认收起；一个都没登录时默认展开）
      // 顶部只放正在用的（已登录且打开）；没登录的、关掉的都收进折叠列表
      const byActivity = (a, b) => (b.requests24h || 0) - (a.requests24h || 0)
      const signedIn = visible.filter((s) => s.loggedIn && s.enabled).sort(byActivity)
      const rest = visible.filter((s) => !(s.loggedIn && s.enabled)).sort((a, b) => Number(a.stage === 'experimental') - Number(b.stage === 'experimental') || byActivity(a, b))
      const [restPref, setRestPref] = useState(readShowRest)
      const openRest = restPref ?? signedIn.length === 0
      const toggleRest = (v) => {
        setRestPref(v)
        try { window.localStorage.setItem(REST_KEY, v ? '1' : '0') } catch { /* 无痕模式：只在本次生效 */ }
      }
      const row = (s, i) => h('div', { key: s.id, style: i ? S.row : S.rowFirst },
          h('div', { style: S.line },
            h(Switch, { on: s.enabled, busy: busy[s.id], label: s.label, onChange: (on) => toggle(s, on) }),
            h('div', { style: S.grow },
              h('span', { style: S.label }, s.label),
              h(PriceTag, { pricing: s.pricing }),
              s.stage === 'experimental' ? h('span', { style: { fontSize: 11, color: C.warn, marginLeft: 6, border: `1px solid ${C.warn}`, borderRadius: 4, padding: '0 4px' } }, L('试验来源', 'Experimental')) : null,
              s.risky ? h('span', { style: { fontSize: 11, color: C.err, marginLeft: 6, border: `1px solid ${C.err}`, borderRadius: 4, padding: '0 4px' } }, L('高风险', 'High risk')) : null,
              (() => {
                const x = s.enabled ? exhausted(s.usage) : null
                if (!x) return null
                const t = dur(x.at)
                return h('span', { style: { fontSize: 11, color: C.err, marginLeft: 6, border: `1px solid ${C.err}`, borderRadius: 4, padding: '0 4px' } }, t ? L(`已用完 · ${t}后恢复`, `Used up · back in ${t}`) : L('已用完', 'Used up'))
              })(),
              h('span', { style: { ...S.meta, marginLeft: 8 } },
                s.loggedIn ? (s.account || '') : s.kind === 'local' ? L('未运行', 'Not running') : L('未登录', 'Signed out'),
                s.models ? ` · ${L(`${s.models} 个模型`, `${s.models} models`)}` : '',
                s.requests24h ? ` · ${L(`近 24 小时 ${s.requests24h} 次请求`, `${s.requests24h} requests in 24h`)}` : '',
                s.lastVerifiedAt ? ` · ${L(`上次验证 ${ago(s.lastVerifiedAt)}`, `last verified ${ago(s.lastVerifiedAt)}`)}` : '',
                s.loggedIn && s.kind === 'apikey' && s.detail ? ` · ${s.detail}` : '')),
            s.loggedIn && s.enabled && s.models && !s.usage?.noAccess ? h('button', { type: 'button', style: S.btn, onClick: () => setPicking(picking === s.id ? '' : s.id) }, L('选模型', 'Models')) : null,
            s.loggedIn && s.kind !== 'opencode' && s.kind !== 'local' ? h('button', { type: 'button', style: S.btn, onClick: () => logout(s) }, s.kind === 'apikey' ? L('删除 key', 'Remove key') : L('退出登录', 'Sign out')) : null,
            (s.kind === 'opencode' || s.kind === 'apikey') && s.loggedIn ? h('button', { type: 'button', style: S.btn, onClick: () => onKey(s) }, L('换 key', 'Change key')) : null,
            s.kind === 'local' ? h('button', { type: 'button', style: S.btn, disabled: busy[s.id], title: s.base || '', onClick: () => changeBase(s) }, L('改地址', 'Change address')) : null),
          picking === s.id ? h(ModelPicker, { source: s, onClose: (saved) => { setPicking(''); if (saved) void reload() } }) : null,
          s.kind === 'workbuddy' && s.loggedIn ? h('div', { style: { fontSize: 12, color: C.warn, paddingLeft: 46, marginTop: 4, lineHeight: 1.6 } }, L('注意：WorkBuddy 现在会认出 dsh 发出的对话并拦下（「请求被拦截」），「测一下」能通也不代表能用。积分建议在官方 WorkBuddy 软件里用；签到照常。', 'Note: WorkBuddy now recognises conversations sent by dsh and blocks them ("请求被拦截"); a passing Test does not mean it works. Use the credits in the official WorkBuddy app; check-in still works.')) : null,
          s.enabled ? h(Usage, { usage: s.usage, subscribeUrl: s.subscribeUrl }) : null,
          !s.loggedIn && s.pricing ? h('div', { style: { ...S.meta, paddingLeft: 46, marginTop: 4 } },
            L(s.pricing.zh, s.pricing.en),
            s.subscribeUrl && s.kind === 'local' ? h('a', { href: s.subscribeUrl, target: '_blank', rel: 'noopener noreferrer', style: { color: C.accent, marginLeft: 8 } }, L('去下载 ↗', 'Download ↗')) : null,
            s.subscribeUrl && s.pricing.tier !== 'free' ? h('a', { href: s.subscribeUrl, target: '_blank', rel: 'noopener noreferrer', style: { color: C.accent, marginLeft: 8 } }, s.kind === 'opencode' ? L('去充值 ↗', 'Top up ↗') : L('看套餐 ↗', 'Plans ↗')) : null) : null,
          !s.loggedIn && s.detail ? h('div', { style: { ...S.meta, paddingLeft: 46, marginTop: 4 } }, s.detail) : null)
      return h('div', { style: S.section },
        h('div', { style: S.line },
          h('div', { style: { ...S.h, ...S.grow, margin: 0 } }, L('来源', 'Sources')),
          h('label', { style: { ...S.meta, display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: showRisky, onChange: (e) => toggleRisky(e.target.checked) }),
            L(`显示高风险来源${!showRisky && hidden ? `（${hidden}）` : ''}`, `Show high-risk sources${!showRisky && hidden ? ` (${hidden})` : ''}`))),
        h('p', { style: S.note }, L('打开就接入，没登录会弹出登录；关闭只停用，登录保留。标「需付费」的来源，要先在那家开通套餐，登录后才能用。', 'Turn on to connect (signs in if needed); turning off keeps the sign-in. Sources marked Paid need a plan from that provider before they work.')),
        err ? h('div', { style: { fontSize: 12, color: C.err, margin: '0 0 8px' } }, err) : null,
        showRisky ? h('p', { style: { ...S.note, color: C.warn } }, L('高风险来源（Claude、Antigravity）：服务商有封禁第三方使用订阅的先例，账号可能被封。仅在你清楚风险时使用。', 'High-risk sources (Claude, Antigravity): the providers have banned third-party use of subscriptions before; your account may be suspended. Use only if you accept the risk.')) : null,
        signedIn.length ? h('div', { style: S.card }, signedIn.map(row)) : h('div', { style: { ...S.note, margin: '0 0 8px' } }, L('还没有接入任何来源：展开下面的列表挑一个。', 'No source connected yet: open the list below and pick one.')),
        rest.length ? h('button', { type: 'button', style: { ...S.btn, marginTop: 10 }, 'aria-expanded': openRest, onClick: () => toggleRest(!openRest) },
          openRest ? L(`▾ 收起没在用的来源（${rest.length} 个：未登录或已关闭）`, `▾ Hide sources not in use (${rest.length}: signed out or off)`) : L(`▸ 没在用的来源（${rest.length} 个：未登录或已关闭）`, `▸ Sources not in use (${rest.length}: signed out or off)`)) : null,
        openRest && rest.length ? h('div', { style: { ...S.card, marginTop: 8 } }, rest.map(row)) : null)
    }

    /** 费用标签：免费 / 免费·额度少 / 需付费 */
    function PriceTag({ pricing }) {
      if (!pricing) return null
      const color = pricing.tier === 'free' ? C.ok : pricing.tier === 'limited' ? C.warn : C.err
      const text = pricing.tier === 'free' ? L('免费', 'Free') : pricing.tier === 'limited' ? L('免费·额度少', 'Free · limited') : L('需付费', 'Paid')
      return h('span', { title: L(pricing.zh, pricing.en), style: { fontSize: 11, color, marginLeft: 6, border: `1px solid ${color}`, borderRadius: 4, padding: '0 4px', whiteSpace: 'nowrap' } }, text)
    }

    // —— key ——
    function KeysCard({ keys, reload }) {
      const [name, setName] = useState('')
      const [fresh, setFresh] = useState(null)
      const [err, setErr] = useState('')
      const add = async () => {
        setErr('')
        try { const r = await api('POST', '/keys', { name: name.trim() }); setFresh(r); setName(''); await reload() } catch (e) { setErr(e.message) }
      }
      const rotate = async (k) => {
        if (!window.confirm(L(`轮换 ${k.name}？旧 key 立即失效。`, `Rotate ${k.name}? The old key stops working immediately.`))) return
        try { const r = await api('POST', `/keys/${encodeURIComponent(k.name)}/rotate`); if (r.key) setFresh(r); await reload() } catch (e) { setErr(e.message) }
      }
      const revoke = async (k) => {
        if (!window.confirm(L(`吊销 ${k.name}？用它的设备会立即无法访问。`, `Revoke ${k.name}? Devices using it lose access immediately.`))) return
        try { await api('DELETE', `/keys/${encodeURIComponent(k.name)}`); await reload() } catch (e) { setErr(e.message) }
      }
      return h('div', { style: S.section },
        h('div', { style: S.h }, 'API key'),
        h('p', { style: S.note }, L('OpenAI 格式，点「复制」拿完整 key。dsh 用名为 dsh 的那把（自动配置）；其他设备或软件各领一把，丢了就吊销。下面是最近 24 小时的状态。', 'OpenAI-style; click Copy to get the full key. dsh uses the "dsh" key (configured automatically); give each other device or tool its own key and revoke it if lost. Stats cover the last 24 hours.')),
        err ? h('div', { style: { fontSize: 12, color: C.err, margin: '0 0 8px' } }, err) : null,
        fresh ? h('div', { style: { ...S.card, padding: 12, marginBottom: 10 } },
          h('div', { style: S.meta }, L(`新 key「${fresh.name}」只显示这一次：`, `New key "${fresh.name}" is shown only once:`)),
          h('div', { style: { ...S.line, marginTop: 6 } }, h('code', { style: { ...S.mono, ...S.grow, wordBreak: 'break-all' } }, fresh.key), h(CopyButton, { get: fresh.key }), h('button', { type: 'button', style: S.btn, onClick: () => setFresh(null) }, L('我已保存', 'Saved')))) : null,
        h('div', { style: S.card },
          h('table', { style: S.table },
            h('thead', null, h('tr', null, [L('名称', 'Name'), 'Key', L('请求', 'Requests'), L('成功率', 'Success'), L('平均延迟', 'Latency'), 'tokens/s', L('最后使用', 'Last used'), ''].map((t, i) => h('th', { key: i, style: S.th }, t)))),
            h('tbody', null, keys.map((k) => {
              const st = k.stats?.d1
              return h('tr', { key: k.name },
                h('td', { style: S.td }, k.name),
                h('td', { style: { ...S.td, ...S.mono } }, k.key),
                h('td', { style: S.td }, st ? st.requests : 0),
                h('td', { style: { ...S.td, color: rateColor(st?.successRate) } }, pct(st?.successRate)),
                h('td', { style: S.td }, ms(st?.avgLatencyMs)),
                h('td', { style: S.td }, st?.tokensPerSec ?? '-'),
                h('td', { style: S.td }, ago(st?.lastUsedAt)),
                h('td', { style: { ...S.td, textAlign: 'right', whiteSpace: 'nowrap' } },
                  h(CopyButton, { get: async () => (await api('POST', `/keys/${encodeURIComponent(k.name)}/reveal`)).key, style: { marginRight: 6 } }),
                  h('button', { type: 'button', style: S.btn, onClick: () => rotate(k) }, L('轮换', 'Rotate')),
                  k.name !== 'dsh' ? h('button', { type: 'button', style: { ...S.btn, marginLeft: 6, color: C.err }, onClick: () => revoke(k) }, L('吊销', 'Revoke')) : null))
            })))),
        h('div', { style: { ...S.line, marginTop: 10 } },
          h('input', { style: { ...S.input, width: 200 }, placeholder: L('新 key 名称，如 laptop', 'New key name, e.g. laptop'), value: name, onChange: (e) => setName(e.target.value) }),
          h('button', { type: 'button', style: S.btnPrimary, disabled: !name.trim(), onClick: add }, L('新增 key', 'Add key'))))
    }

    /**
     * 最近失败的请求：平时一行"最近 24 小时失败 N 次（多是…）▸"，点开看明细；「知道了」之后这一批不再显示，有新的失败才重新出现。
     * 已经自己恢复的（同一个模型之后又成功过）守护进程那边就去掉了。
     */
    const FAIL_ACK = 'dsh-model.failuresSeenAt'
    const readAck = () => {
      try { return Number(window.localStorage.getItem(FAIL_ACK)) || 0 } catch { return 0 }
    }
    const KIND_LABEL = {
      blocked: () => L('被服务商拦截', 'blocked by the provider'),
      rate: () => L('限流', 'rate limits'),
      quota: () => L('额度或套餐不足', 'quota or plan'),
      auth: () => L('登录或 key 失效', 'sign-in or key'),
      model: () => L('模型不存在', 'missing models'),
      upstream: () => L('上游或网络问题', 'upstream or network'),
      other: () => L('其他原因', 'other causes'),
    }
    /** 组合切换：几个模型按顺序排好，在 dsh 里就是一个模型；一个不行自动换下一个 */
    function CombosCard() {
      const [data, setData] = useState(null)
      const [editing, setEditing] = useState(null)
      const [err, setErr] = useState('')
      const load = useCallback(() => api('GET', '/combos').then((d) => { setData(d); setErr('') }, (e) => setErr(e.message)), [])
      useEffect(() => { void load() }, [load])
      if (!data) return err ? h('div', { style: S.section }, h('div', { style: { ...S.h } }, L('组合切换', 'Combos')), h('div', { style: { fontSize: 12, color: C.err } }, err)) : null
      const byId = new Map(data.models.map((m) => [m.id, m]))
      const pretty = (id) => { const m = byId.get(id); return m ? `${m.groupLabel} · ${m.name.split(' · ')[0]}` : id }
      const remove = async (c) => {
        if (!window.confirm(L(`删除组合「${c.name}」？（它会从 dsh 里消失）`, `Delete combo "${c.name}"? (it disappears from dsh)`))) return
        try { await api('DELETE', `/combos/${c.id}`); await load() } catch (e) { setErr(e.message) }
      }
      const canBuild = data.models.length >= 2
      return h('div', { style: S.section },
        h('div', { style: S.line },
          h('div', { style: { ...S.h, ...S.grow, margin: 0 } }, L('组合切换', 'Combos')),
          canBuild ? h('button', { type: 'button', style: S.btn, onClick: () => setEditing('new') }, L('新建组合', 'New combo')) : null),
        h('p', { style: S.note }, L('把几个模型按顺序排好，它在 dsh 里就是一个模型（「组合切换」分组）：先用第一个，限流、额度用完或出错就自动换下一个；已经开始回答后不再换。其他软件用模型名 combo/<id>。', 'Put a few models in order and it becomes one model in dsh (the "Combos" group): the first one is used, and on a rate limit, used-up quota or error the next one takes over; once an answer has started it stays put. Other tools use the model name combo/<id>.')),
        err ? h('div', { style: { fontSize: 12, color: C.err, margin: '0 0 8px' } }, err) : null,
        data.combos.length
          ? h('div', { style: S.card }, data.combos.map((c, i) => h('div', { key: c.id, style: i ? S.row : S.rowFirst },
              h('div', { style: S.line },
                h('div', { style: S.grow },
                  h('span', { style: S.label }, c.name),
                  h('span', { style: { ...S.meta, ...S.mono, marginLeft: 8 } }, `combo/${c.id}`)),
                h(CopyButton, { get: `combo/${c.id}`, label: L('复制模型名', 'Copy name') }),
                h('button', { type: 'button', style: S.btn, onClick: () => setEditing(c) }, L('编辑', 'Edit')),
                h('button', { type: 'button', style: S.btn, onClick: () => void remove(c) }, L('删除', 'Delete'))),
              h('div', { style: { ...S.meta, marginTop: 4, lineHeight: 1.7 } }, c.models.map((m, j) => h('span', { key: m },
                j ? ' → ' : '',
                h('span', { title: byId.has(m) ? m : L(`${m}：现在用不了（来源关了或没登录），会被跳过`, `${m}: not available now (source off or signed out); it is skipped`), style: byId.has(m) ? undefined : { color: C.err, textDecoration: 'line-through' } }, pretty(m))))))))
          : h('div', { style: S.meta }, canBuild ? L('还没有组合。例如「主力」：Codex → Kimi → WorkBuddy，订阅额度用完自动换到免费的。', 'No combos yet. For example "Main": Codex → Kimi → WorkBuddy, moving to a free source when the subscription quota runs out.') : L('至少接入两个模型后才能建组合。', 'Connect at least two models to build a combo.')),
        editing ? h(ComboDialog, { combo: editing === 'new' ? null : editing, models: data.models, onClose: (saved) => { setEditing(null); if (saved) void load() } }) : null)
    }

    function ComboDialog({ combo, models, onClose }) {
      const [name, setName] = useState(combo ? combo.name : '')
      const [list, setList] = useState(combo ? combo.models : [])
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const byId = new Map(models.map((m) => [m.id, m]))
      const groups = []
      for (const m of models) {
        let g = groups.find((x) => x.label === m.groupLabel)
        if (!g) groups.push((g = { label: m.groupLabel, models: [] }))
        g.models.push(m)
      }
      const MAX = 8
      const move = (i, d) => { const n = [...list]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setList(n) }
      const save = async () => {
        setBusy(true)
        setMsg('')
        try {
          if (combo) await api('PUT', `/combos/${combo.id}`, { name: name.trim(), models: list })
          else await api('POST', '/combos', { name: name.trim(), models: list })
          onClose(true)
        } catch (e) {
          setMsg(e.message)
          setBusy(false)
        }
      }
      return h(Modal, { title: combo ? L('编辑组合', 'Edit combo') : L('新建组合', 'New combo'), onClose: () => onClose(false) },
        h('div', { style: { ...S.line, marginBottom: 10 } },
          h('input', { style: { ...S.input, ...S.grow }, placeholder: L('名字，如：主力', 'Name, e.g. Main'), maxLength: 30, value: name, onChange: (e) => setName(e.target.value), 'aria-label': L('组合名字', 'Combo name') })),
        h('div', { style: { ...S.meta, marginBottom: 6 } }, L(`按尝试顺序排（第一个最先用），2–${MAX} 个：`, `In the order to try (the first goes first), 2–${MAX} models:`)),
        list.length ? h('div', { style: { ...S.card, marginBottom: 10 } }, list.map((id, i) => h('div', { key: id, style: { ...(i ? S.row : S.rowFirst), padding: '6px 10px' } },
          h('div', { style: S.line },
            h('span', { style: { ...S.meta, width: 18 } }, `${i + 1}.`),
            h('span', { style: { ...S.grow, fontSize: 13 } }, byId.has(id) ? `${byId.get(id).groupLabel} · ${byId.get(id).name}` : id),
            h('button', { type: 'button', style: S.btn, disabled: i === 0, onClick: () => move(i, -1), 'aria-label': L('上移', 'Move up') }, '↑'),
            h('button', { type: 'button', style: S.btn, disabled: i === list.length - 1, onClick: () => move(i, 1), 'aria-label': L('下移', 'Move down') }, '↓'),
            h('button', { type: 'button', style: S.btn, onClick: () => setList(list.filter((x) => x !== id)), 'aria-label': L('移除', 'Remove') }, '✕'))))) : null,
        list.length < MAX ? h('div', { style: { ...S.line, marginBottom: 12 } },
          h('select', { style: { ...S.input, ...S.grow }, value: '', 'aria-label': L('加一个模型', 'Add a model'), onChange: (e) => { const v = e.target.value; if (v && !list.includes(v)) setList([...list, v]) } },
            h('option', { value: '' }, L('加一个模型…', 'Add a model…')),
            groups.map((g) => h('optgroup', { key: g.label, label: g.label }, g.models.filter((m) => !list.includes(m.id)).map((m) => h('option', { key: m.id, value: m.id }, m.name)))))) : null,
        h('div', { style: S.line },
          msg ? h('span', { style: { ...S.grow, fontSize: 12, color: C.err } }, msg) : h('span', { style: S.grow }),
          h('button', { type: 'button', style: S.btn, onClick: () => onClose(false) }, L('取消', 'Cancel')),
          h('button', { type: 'button', style: S.btnPrimary, disabled: busy || !name.trim() || list.length < 2, onClick: () => void save() }, busy ? L('保存中…', 'Saving…') : L('保存', 'Save'))))
    }

    // —— 免费额度（设计 §14.25–14.27）——
    const CYCLE_LABEL = {
      daily: () => L('每天', 'daily'),
      monthly: () => L('每月', 'monthly'),
      once: () => L('一次性', 'one-off'),
      limited: () => L('限时', 'limited time'),
      forever: () => L('长期', 'ongoing'),
      local: () => L('本机', 'local'),
    }
    const FREE_SHOW_ALL = 'dsh-model.freeShowAll'
    const FREE_OPEN = 'dsh-model.freeOpen'
    const FREE_LIST_OPEN = 'dsh-model.freeListOpen'
    /** 「免费池」醒目标签：主题色底、白字，一眼能看到，点了展开看顺序 */
    const PoolPill = ({ onClick, title }) => h(onClick ? 'button' : 'span', {
      ...(onClick ? { type: 'button', onClick, title } : {}),
      style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13, fontWeight: 600, padding: '2px 10px', borderRadius: 999, border: 'none', background: C.accent, color: C.accentFg, cursor: onClick ? 'pointer' : 'default', verticalAlign: 'middle', whiteSpace: 'nowrap' },
    }, L('🆓 免费池', '🆓 Free pool'))
    const fmtTokens = (n) => (n >= 1e8 ? L(`${(n / 1e8).toFixed(1)} 亿`, `${(n / 1e6).toFixed(0)}M`) : n >= 1e4 ? L(`${Math.round(n / 1e4)} 万`, `${Math.round(n / 1e3)}k`) : String(n))
    const hhmm = (iso) => { try { return new Date(iso).toLocaleString(isZh() ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) } catch { return iso } }

    /** 一把 key 用上各家官方的免费额度：羊毛目录、免费池、防扣费、探测、手动添加来源 */
    function FreeCard({ sources, onKey, reload }) {
      const [data, setData] = useState(null)
      const [err, setErr] = useState('')
      const [busy, setBusy] = useState('')
      const [showAll, setShowAll] = useState(() => { try { return window.localStorage.getItem(FREE_SHOW_ALL) === '1' } catch { return false } })
      const [showPool, setShowPool] = useState(false)
      const [modelNotice, setModelNotice] = useState('')
      const [adding, setAdding] = useState(false)
      // 卡片可折叠：记住用户的选择；没选过时，免费池还空着就展开（引导去领），有了就收起
      const [open, setOpenRaw] = useState(() => { try { const v = window.localStorage.getItem(FREE_OPEN); return v === '1' ? true : v === '0' ? false : null } catch { return null } })
      const setOpen = (v) => { setOpenRaw(v); try { window.localStorage.setItem(FREE_OPEN, v ? '1' : '0') } catch { /* 无痕 */ } }
      // 额度列表很长：默认收起，记住用户的选择
      const [listOpen, setListOpenRaw] = useState(() => { try { return window.localStorage.getItem(FREE_LIST_OPEN) === '1' } catch { return false } })
      const setListOpen = (v) => { setListOpenRaw(v); try { window.localStorage.setItem(FREE_LIST_OPEN, v ? '1' : '0') } catch { /* 无痕 */ } }
      // 后台服务比页面旧（还没有 /free）：说人话，并且隔一会儿自己再试（后台会自己切到新版，设计 §14.29）
      const [spend, setSpend] = useState(null)
      const [routes, setRoutes] = useState([])
      const loadSpend = useCallback(() => { api('GET', '/spend').then(setSpend, () => {}); api('GET', '/routes').then((r) => setRoutes((r || []).filter((x) => String(x.route).startsWith('free/'))), () => {}) }, [])
      useEffect(() => { loadSpend(); const t = setInterval(loadSpend, 60_000); return () => clearInterval(t) }, [loadSpend])
      const load = useCallback(() => api('GET', '/free').then((d) => { setData(d); setErr('') }, (e) => setErr(e.code === 'not_found' ? L('后台服务还是旧版本，还不认识「免费额度」：看页面顶部的提示。它更新好后这里会自动出现', 'The background service is an older version that does not know "Free quota" yet: see the notice at the top of the page. This card appears by itself once it is updated') : e.message)), [])
      useEffect(() => { if (!err || data) return; const t = setInterval(() => void load(), 30_000); return () => clearInterval(t) }, [err, data, load])
      useEffect(() => { void load() }, [load])
      // 来源列表变了（填了 key、开关）也刷新一次
      const sig = (sources || []).map((s) => `${s.id}:${s.loggedIn ? 1 : 0}${s.enabled ? 1 : 0}`).join(',')
      useEffect(() => { void load() }, [sig, load])
      if (!data) return err ? h('div', { style: S.section }, h('div', { style: S.h }, L('免费额度', 'Free quota')), h('div', { style: { fontSize: 12, color: C.err } }, err)) : null
      const act = async (tag, method, path, body) => {
        if (busy === 'models') return false
        setModelNotice('')
        setBusy(tag)
        try {
          setData(await api(method, path, body))
          setErr('')
          return true
        } catch (e) {
          setErr(e.hint ? `${e.message}（${e.hint}）` : e.message)
          return false
        } finally { setBusy('') }
      }
      const sourceOf = (id) => (sources || []).find((s) => s.id === id)
      const fill = (e) => { const s = sourceOf(e.source); if (s) onKey(s) }
      const optIn = (e) => {
        const v = window.prompt(L(`「${e.name}」用完会自动扣钱（${(e.gates || []).join('、') || '转按量付费'}）。\n放进免费池要设一个 token 上限，用到 90% 就自动移出。\n上限（token 数）：`, `"${e.name}" charges you once used up.\nSet a token cap to add it to the free pool; it is taken out at 90%.\nCap (tokens):`), String(e.capTokens || 1000000))
        if (v == null) return
        void act(e.id, 'POST', '/free/optin', { source: e.source, capTokens: Number(String(v).replace(/[,\s_]/g, '')) })
      }
      const sum = data.summary
      const memberCount = data.members?.length ?? sum.poolModels.auto
      const list = showAll ? data.entries : data.entries.filter((e) => e.status !== 'connected' || e.kind === 'api')
      const statusTag = (e) => {
        const color = { connected: C.ok, cooling: C.warn, optin: C.warn, capped: C.err, missing: C.faint, confirm: C.warn, spent: C.err, checkin: C.warn, stale: C.err, suspect: C.err }[e.status]
        const text = {
          confirm: L('要你确认一句才进池', 'needs your confirmation'),
          checkin: L('今天还没签到，签上才进池', 'not checked in today; joins after the check-in'),
          stale: L('核实已超过 90 天，已移出免费池', 'not re-checked for 90+ days; out of the pool'),
          suspect: L('可能失效了，已移出免费池', 'may be gone; out of the pool'),
          spent: L('充值余额变少了，已移出', 'paid balance dropped, taken out'),
          connected: e.kind === 'checkin' ? L('已在签', 'checking in') : L('在免费池里', 'in the pool'),
          cooling: L(`冷却到 ${hhmm(e.coolingUntil)}`, `cooling until ${hhmm(e.coolingUntil)}`),
          optin: L('会扣钱，没放进池', 'charges, not in the pool'),
          capped: L('已到上限', 'cap reached'),
          missing: L('还没领', 'not claimed'),
        }[e.status]
        return h('span', { style: { fontSize: 12, color, whiteSpace: 'nowrap' } }, text)
      }
      const actions = (e) => {
        if (e.kind === 'checkin') return e.status === 'missing' ? h('a', { href: e.url, target: '_blank', rel: 'noopener noreferrer', style: { ...S.btn, textDecoration: 'none' } }, L('官网 ↗', 'Site ↗')) : null
        const out = []
        if (e.status === 'missing') {
          out.push(h('a', { key: 'go', href: e.url, target: '_blank', rel: 'noopener noreferrer', style: { ...S.btn, textDecoration: 'none' } }, L('去领 ↗', 'Claim ↗')))
          if (sourceOf(e.source)) out.push(h('button', { key: 'key', type: 'button', style: S.btnPrimary, onClick: () => fill(e) }, L('填 key', 'Add key')))
        }
        else out.push(h('a', { key: 'evidence', href: e.url, target: '_blank', rel: 'noopener noreferrer', style: { ...S.btn, textDecoration: 'none' } }, L('核对官网 ↗', 'Check source ↗')))
        if (e.status === 'confirm') out.push(h('button', { key: 'cf', type: 'button', style: S.btn, disabled: busy === e.id, onClick: () => {
          if (!window.confirm(L(`放进免费池之前请确认：\n\n「${e.confirm}」\n\n如果不是这样，用它的请求可能会扣你的钱。确认属实吗？`, `Before adding it to the free pool, please confirm:\n\n"${e.confirm}"\n\nIf this is not true, requests through it may charge you. Is it true?`))) return
          void act(e.id, 'POST', '/free/confirm', { source: e.source, on: true })
        } }, L('确认后放进池…', 'Confirm and add…')))
        if (e.status === 'suspect') out.push(h('button', { key: 'rt', type: 'button', style: S.btn, disabled: busy === e.id, onClick: () => void act(e.id, 'POST', '/free/retry', { source: e.source }) }, L('再试一次', 'Try again')))
        if (e.status === 'spent') out.push(h('button', { key: 'sp', type: 'button', style: S.btn, disabled: busy === e.id, onClick: () => void act(e.id, 'POST', '/free/spent', { source: e.source, action: 'keep' }) }, L('知道了，继续用', 'Got it, keep using')))
        if (e.status === 'optin') out.push(h('button', { key: 'in', type: 'button', style: S.btn, disabled: busy === e.id, onClick: () => optIn(e) }, L('放进免费池…', 'Add to pool…')))
        if (e.charges && (e.status === 'connected' || e.status === 'capped')) {
          out.push(h('button', { key: 'cap', type: 'button', style: S.btn, onClick: () => optIn(e) }, L('改上限', 'Change cap')))
          out.push(h('button', { key: 'out', type: 'button', style: S.btn, disabled: busy === e.id, onClick: () => void act(e.id, 'POST', '/free/optout', { source: e.source }) }, L('移出', 'Remove')))
        }
        if (e.status === 'cooling') out.push(h('button', { key: 'retry', type: 'button', style: S.btn, disabled: busy === e.id, onClick: () => void act(e.id, 'POST', '/free/cooldown/clear', { source: e.source }) }, L('现在再试', 'Retry now')))
        return out
      }
      const toggleModels = async (aliases, on) => {
        if (open == null) setOpenRaw(true) // 空池首次加模型后仍留在管理列表
        const saved = await act('models', 'POST', '/free/model', aliases.length === 1 ? { alias: aliases[0], on } : { aliases, on })
        if (saved) setModelNotice(on ? L(`已添加 ${aliases.length} 个模型`, `Added ${aliases.length} to the pool`) : L(`已移出 ${aliases.length} 个模型`, `Removed ${aliases.length} from the pool`))
        return saved
      }
      const flagged = (data.userAdded || []).filter((u) => u.warning)
      const expanded = open == null ? !memberCount : open
      const alerts = data.alerts || []
      const fresh = data.discoveries.length
      return h('div', { style: S.section },
        h('div', { style: S.line },
          h('button', { type: 'button', 'aria-expanded': expanded, onClick: () => setOpen(!expanded), style: { ...S.grow, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', ...S.h, marginBottom: 0 } },
            `${expanded ? '▾' : '▸'} ${L('免费额度', 'Free quota')}`,
            !expanded && fresh ? h('span', { style: { fontSize: 12, fontWeight: 400, color: C.accent, marginLeft: 8 } }, L(`${fresh} 条新发现`, `${fresh} new`)) : null),
          expanded ? h('button', { type: 'button', style: S.btn, disabled: busy === 'discover', onClick: () => void act('discover', 'POST', '/free/discover') }, busy === 'discover' ? L('探测中…', 'Checking…') : L('探测新额度', 'Look for new')) : null,
          expanded ? h('button', { type: 'button', style: S.btn, onClick: () => setAdding(true) }, L('+ 手动添加来源', '+ Add a source')) : null),
 alerts.length ? h('div', { style: { ...S.card, padding: '10px 14px', margin: '8px 0', borderColor: C.err } }, alerts.map((a) => h('div', { key: a.id, style: { marginBottom: 4 } },
          h('div', { style: { fontSize: 13, color: C.err, lineHeight: 1.7 } }, L(`${a.label} 的充值余额从 ¥${a.from} 变成了 ¥${a.to}（少了 ¥${(a.from - a.to).toFixed(2)}）。可能是免费池用到了它的收费模型，也可能是你自己直接用了它的收费模型。为了不替你花钱，这家已经整个移出免费池。`, `The paid balance of ${a.label} went from ¥${a.from} to ¥${a.to} (¥${(a.from - a.to).toFixed(2)} less). Either the free pool used one of its paid models, or you used one directly. So it does not spend your money, this provider is out of the free pool.`)),
          h('div', { style: { ...S.line, marginTop: 4 } },
            h('span', { style: S.grow }),
            h('button', { type: 'button', style: S.btn, disabled: busy === a.id, onClick: () => void act(a.id, 'POST', '/free/spent', { source: a.source, action: 'keep' }) }, L('是我自己用的，放回池里', 'It was me; put it back')),
            h('button', { type: 'button', style: S.btnPrimary, disabled: busy === a.id, onClick: () => void act(a.id, 'POST', '/free/spent', { source: a.source, action: 'exclude' }) }, L('这家不再放进免费池', 'Keep it out of the pool')))))) : null,
        expanded ? h('p', { style: S.note },
          L('一把 key 用上各家官方 API 的免费额度：在 dsh 的模型列表里选 ', 'One key for the free quotas of official APIs: in the dsh model list pick '),
          h(PoolPill, null),
          L(' 分组里的模型（其他软件用 free/auto、free/smart、free/fast）。每天、每月重置的和快过期的先用，一家限流或用完就冷却到它重置、换下一家。用完会扣钱的额度默认不进池，要你设上限才放进来。只签到的积分在上面的签到卡片里。', ' group (other tools use free/auto, free/smart, free/fast). Daily and monthly quotas and soon-to-expire ones go first; a provider that hits its limit cools down until it resets and the next one takes over. Quotas that charge you once used up stay out until you set a cap. Check-in-only credits are in the check-in card above.')) : null,
        h('div', { style: { ...S.card, padding: '10px 14px', marginBottom: 10, border: memberCount ? `1px solid ${C.accent}` : S.card.border } },
          h('div', { style: { fontSize: 13, lineHeight: 1.8 } },
            h(PoolPill, { onClick: () => { setOpen(true); setShowPool(true) }, title: L('看免费池里有哪些模型、先用哪个', 'See which models are in the pool and in what order') }),
            ' ',
            L(`现有 ${memberCount} 个模型 · 已接入 ${sum.connected} 份额度`, `${memberCount} models · ${sum.connected} quotas connected`),
            memberCount !== sum.poolModels.auto ? h('span', { style: S.meta }, L(` · free/auto 当前尝试 ${sum.poolModels.auto} 个`, ` · ${sum.poolModels.auto} currently in the free/auto order`)) : null,
            sum.missing ? h('span', { style: { color: C.sub } }, L(` · 还有 ${sum.missing} 份可领`, ` · ${sum.missing} more to claim`)) : null,
            h('span', { style: { color: C.sub } }, L(` · 签到 ${sum.checkinConnected}/${sum.checkinConnected + sum.checkinMissing} 家`, ` · check-in ${sum.checkinConnected}/${sum.checkinConnected + sum.checkinMissing}`))),
          memberCount ? h('div', { style: { ...S.line, marginTop: 4 } },
            h('span', { style: { ...S.meta, ...S.grow } }, L('在 dsh 里：模型列表 → ', 'In dsh: model list → '), h('b', { style: { color: C.accent } }, L('「🆓 免费池」分组', 'the "🆓 Free pool" group')), L('；其他软件的模型名：', '; model names elsewhere: '), h('span', { style: S.mono }, 'free/auto · free/smart · free/fast')),
            h(CopyButton, { get: 'free/auto', label: L('复制 free/auto', 'Copy free/auto') })) : h('div', { style: { fontSize: 12, color: C.warn, marginTop: 4, lineHeight: 1.6 } }, L('免费池还是空的，所以 dsh 的模型列表里还没有 free/auto。领一份官方免费额度、填上 key 就会出现。最省事的是智谱 GLM（Flash 系列免费）、硅基流动、魔搭 ModelScope，点开下面的「各家免费额度」，在「还没领」的里点「去领」再「填 key」。WorkBuddy、Trae 这类积分只能在它们自己的软件里用，不进免费池。', 'The free pool is empty, so free/auto is not in the dsh model list yet. Claim an official free quota and add its key and it appears. The quickest are Zhipu GLM (Flash models are free), SiliconFlow and ModelScope: open "Free quotas by provider" below and use "Claim" then "Add key" on one not claimed yet. Credits from WorkBuddy, Trae and the like only work in their own apps, so they never join the pool.'))),
        spend ? h(SpendLine, { spend }) : null,
        spend ? h('label', { style: { ...S.line, gap: 6, fontSize: 12, margin: '-4px 0 10px', cursor: 'pointer' } },
          h('input', { type: 'checkbox', checked: Boolean(spend.freeOnly), onChange: (e) => { api('POST', '/dsh/free-only', { on: e.target.checked }).then(setSpend, (er) => setErr(er.message)) } }),
          L('dsh 的模型列表里只放免费模型（免费池、免费模型、本机模型；计费、订阅、扣积分的先不放）', 'Only free models in the dsh model list (free pool, free and local models; paid, subscription and credit models are left out)')) : null,
        err ? h('div', { style: { fontSize: 12, color: C.err, margin: '0 0 8px' } }, err) : null,
        expanded && routes.length ? h(RouteList, { routes: routes.slice(0, 8), title: L('最近的免费池请求（谁回答的）', 'Recent free pool requests (who answered)') }) : null,
        expanded ? h(PoolRules, null) : null,
        expanded ? h('div', null,
        data.discoveries.length ? h('div', { style: { ...S.card, marginBottom: 10 } }, data.discoveries.map((d, i) => h('div', { key: d.id, style: i ? S.row : S.rowFirst },
          h('div', { style: S.line },
            h('span', { style: { fontSize: 12, color: C.accent } }, L('新发现', 'New')),
            h('span', { style: { ...S.grow, fontSize: 13 } }, d.title),
            h('button', { type: 'button', style: S.btnPrimary, disabled: busy === d.id, onClick: () => {
              if (d.kind === 'offer' && d.url) window.open(d.url, '_blank', 'noopener,noreferrer')
              void act(d.id, 'POST', '/free/discovery', { id: d.id, accept: true })
            } }, d.kind === 'offer' ? L('去看看', 'Open') : L('加进免费池', 'Add to pool')),
            h('button', { type: 'button', style: S.btn, disabled: busy === d.id, onClick: () => void act(d.id, 'POST', '/free/discovery', { id: d.id, accept: false }) }, L('忽略', 'Dismiss')))))) : null,
        h('button', { type: 'button', 'aria-expanded': listOpen, onClick: () => setListOpen(!listOpen), style: { ...S.card, display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', cursor: 'pointer', fontSize: 13, color: C.text, marginBottom: listOpen ? 8 : 0 } },
          `${listOpen ? '▾' : '▸'} `,
          h('b', null, L('各家免费额度', 'Free quotas by provider')),
          h('span', { style: { color: C.sub, marginLeft: 8 } }, L(`共 ${data.entries.filter((e) => e.kind === 'api').length} 份 · ${sum.missing} 份还没领`, `${data.entries.filter((e) => e.kind === 'api').length} in all · ${sum.missing} not claimed`)),
          listOpen ? null : h('span', { style: { color: C.accent, marginLeft: 8 } }, L('点开领取', 'open to claim'))),
        listOpen ? h('div', { style: S.card }, list.map((e, i) => h('div', { key: e.id, style: i ? S.row : S.rowFirst },
          h('div', { style: S.line },
            h('div', { style: S.grow },
              h('div', { style: { fontSize: 13, color: C.text } }, e.name),
              h('div', { style: { ...S.meta, marginTop: 2, lineHeight: 1.6 } },
                [CYCLE_LABEL[e.cycle] ? CYCLE_LABEL[e.cycle]() : e.cycle, e.amount, ...(e.gates || []), e.until ? L(`到 ${e.until}`, `until ${e.until}`) : '', e.kind === 'checkin' ? L('只能签到，在产品里用', 'check-in only, used inside the product') : '', e.charges && e.kind === 'api' ? L('用完会扣钱', 'charges once used up') : ''].filter(Boolean).join(' · '),
                e.used != null && e.capTokens ? h('span', { style: { marginLeft: 6 } }, h(Bar, { pct: (e.used / e.capTokens) * 100 }), ` ${fmtTokens(e.used)} / ${fmtTokens(e.capTokens)}`) : null,
                e.note ? h('div', null, e.note) : null,
                // 实时价格兜底（§14.55）：名单里查到已经不免费的，已拿掉
                (e.liveRemoved || []).length ? h('div', { style: { color: C.warn } }, L(
                  `实时价格查到已经不免费，已移出免费池：${e.liveRemoved.map((r) => r.reason === 'missing' ? `${r.model}（价格页上找不到）` : `${r.model}（输入 ${r.input ?? '?'} / 输出 ${r.output ?? '?'} 元每百万）`).join('、')}`,
                  `Live prices show these are no longer free, so they left the pool: ${e.liveRemoved.map((r) => r.reason === 'missing' ? `${r.model} (not on the pricing page)` : `${r.model} (${r.input ?? '?'} in / ${r.output ?? '?'} out per million)`).join(', ')}`)) : null,
                e.liveCheckedAt ? h('div', { style: { color: C.sub } }, L(`每 12 小时核对一次官网实时价格，上次 ${new Date(e.liveCheckedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`, `Live prices checked every 12 hours, last ${new Date(e.liveCheckedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`)) : null,
                e.kind === 'api' ? h('div', { style: { color: C.sub } }, ({
                  account: L('判定依据：账号免费档', 'Basis: free account tier'),
                  priced: L('判定依据：平台模型目录实时标价', 'Basis: live platform model pricing'),
                  list: e.proofModelCount ? L(`判定依据：逐个核验的 ${e.proofModelCount} 个免费模型`, `Basis: ${e.proofModelCount} individually verified free models`) : L('判定依据：免费模型名单尚未登记具体型号', 'Basis: no specific free models are listed yet'),
                  pattern: L('判定依据：官方免费型号规则', 'Basis: official free-model pattern'),
                }[e.proof] || L('判定依据：目录记录', 'Basis: catalog entry'))) : null,
                // 新不新、还活不活（§14.40）；平台实时定价不依赖目录核验日期
                h('div', null,
                  e.kind === 'api' && e.proof === 'priced' ? h('span', { style: { color: C.sub, marginRight: 10 } }, L('每次按平台模型目录价格判断', 'checked against platform model pricing'))
                    : e.kind === 'api' && e.verifiedDays == null ? h('span', { style: { color: C.warn, marginRight: 10 } }, L('没有核验日期', 'no verification date'))
                      : e.kind === 'api' ? h('span', { style: { color: e.fresh === 'stale' ? C.err : e.fresh === 'warn' ? C.warn : C.sub, marginRight: 10 } }, e.fresh === 'warn' ? L(`核实于 ${e.verifiedDays} 天前，待重新核实`, `checked ${e.verifiedDays} days ago, due for a re-check`) : L(`核实于 ${e.verifiedDays} 天前`, `checked ${e.verifiedDays} days ago`)) : null,
                  e.health && (e.health.ok || e.health.fail) ? h('span', { style: { color: e.health.ok ? C.ok : C.err, marginRight: 10 } }, L(`最近 7 天：成功 ${e.health.ok} 次 · 失败 ${e.health.fail} 次`, `last 7 days: ${e.health.ok} ok · ${e.health.fail} failed`)) : null,
                  e.status === 'suspect' && e.suspectReason ? h('span', { style: { color: C.err } }, L(`原因：${e.suspectReason}`, `Why: ${e.suspectReason}`)) : null),
                (e.related || []).length ? h('div', { style: { color: C.accent } }, L('同一家还有：', 'Same company: '), e.related.map((r) => `${r.name}（${r.kind === 'checkin' ? (r.status === 'connected' ? '在签' : '没加签到') : r.status === 'missing' ? '还没领' : r.status === 'connected' ? '在免费池' : '已接入'}）`).join('；')) : null)),
            statusTag(e),
            actions(e))))) : null,
        h('div', { style: { ...S.line, marginTop: 8 } },
          listOpen ? h('button', { type: 'button', style: { ...S.btn, border: 'none', padding: 0, color: C.sub }, onClick: () => { const v = !showAll; setShowAll(v); try { window.localStorage.setItem(FREE_SHOW_ALL, v ? '1' : '0') } catch { /* 无痕 */ } } }, showAll ? L('▾ 收起已在签的', '▾ Hide check-ins already running') : L('▸ 也显示已在签的', '▸ Also show check-ins already running')) : null,
          h('button', { type: 'button', style: { ...S.btn, border: 'none', padding: 0, color: C.sub }, onClick: () => setShowPool(!showPool) }, showPool ? L('▾ 收起免费池顺序', '▾ Hide pool order') : L('▸ 看免费池顺序', '▸ Show pool order')),
          h('span', { style: { ...S.meta, ...S.grow, textAlign: 'right' } }, L(`目录 ${data.catalogUpdatedAt}`, `Catalog ${data.catalogUpdatedAt}`))),
        // 价格提醒始终显示，不受管理列表的筛选影响（§14.56）
        flagged.length ? h('div', { style: { ...S.card, marginTop: 8, padding: '8px 14px', borderColor: C.warn } },
          h('b', { style: { fontSize: 12 } }, L('你自己加进免费池的模型有价格提醒', 'Price alerts for models you added')),
          flagged.map((u) => h('div', { key: u.alias, style: { ...S.line, fontSize: 12 } },
            h('span', { style: { ...S.grow, overflowWrap: 'anywhere' } }, `${u.label} · ${u.model}　`,
              h('span', { style: { color: C.warn } }, u.warning.reason === 'priced'
                ? L(`官网价格页显示收费（输入 ${u.warning.input ?? '?'} / 输出 ${u.warning.output ?? '?'} 元每百万 token），${ago(u.warning.at)}查的`, `The pricing page shows a price (input ${u.warning.input ?? '?'} / output ${u.warning.output ?? '?'} CNY per million tokens), checked ${ago(u.warning.at)}`)
                : L(`官网价格页上找不到它，${ago(u.warning.at)}查的`, `Not on the pricing page, checked ${ago(u.warning.at)}`))),
            h('button', { type: 'button', style: S.btn, disabled: !!busy, onClick: () => void toggleModels([u.alias], false) }, L('移出免费池', 'Take out'))))) : null,
        busy === 'models' || modelNotice ? h('div', { role: 'status', style: { ...S.meta, color: C.ok, marginTop: 8 } }, modelNotice || L('正在更新免费池…', 'Updating the free pool…')) : null,
        h(PoolManager, { data, sources, busy: !!busy, onToggle: toggleModels }),
        showPool ? h('div', { style: { ...S.card, marginTop: 8, padding: '8px 14px' } },
          h('div', { style: { ...S.meta, marginBottom: 4 } }, L('按这个顺序试：前面的限流或用完了，就换下一个。每一行写着它为什么算免费。', 'Tried in this order; when one is rate limited or used up the next takes over. Each row says why it counts as free.')),
          data.pool.map((p) => h('div', { key: p.tier, style: { padding: '4px 0' } },
            h('div', { style: { fontSize: 12, fontWeight: 600 } }, { auto: L('free/auto（全部，强的在前）', 'free/auto (all, stronger first)'), smart: L('free/smart（只用大模型）', 'free/smart (large models only)'), fast: L('free/fast（只用小而快的）', 'free/fast (small and fast only)') }[p.tier] || `free/${p.tier}`),
            p.models.length ? p.models.map((m, j) => h('div', { key: m.alias, style: { ...S.line, minHeight: 22, fontSize: 12 } },
              h('span', { style: { color: C.faint, width: 18 } }, `${j + 1}.`),
              h('span', { style: S.grow },
                h('b', { style: { fontWeight: 500 } }, m.label || m.source), ` · ${m.model || m.alias}`,
                h('span', { style: { color: C.sub } }, `　${m.why || ''}（${(CYCLE_LABEL[m.cycle] || (() => m.cycle))()}）`),
                m.charges ? h('span', { style: { color: C.warn } }, L('　会扣钱，有上限', '　charges, capped')) : null),
              h('button', { type: 'button', title: L('移出免费池', 'Remove from the pool'), style: { ...S.btn, border: 'none', padding: '0 4px', color: C.faint }, disabled: !!busy, onClick: () => void toggleModels([m.alias], false) }, '✕'))) : h('div', { style: S.meta }, L('（没有）', '(none)'))))) : null) : null,
        adding ? h(CustomSourceDialog, { onClose: (saved) => { setAdding(false); if (saved) { void load(); reload() } } }) : null)
    }

    /** 模型 id → 给人看的「来源 · 模型」：siliconflow/Qwen/Qwen3-8B → siliconflow · Qwen/Qwen3-8B */
    const prettyModel = (id) => { const i = String(id || '').indexOf('/'); return i > 0 ? `${id.slice(0, i)} · ${id.slice(i + 1)}` : String(id || '') }
    const fmtMs = (ms) => (ms == null ? '' : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`)
    const COST_LABEL = {
      free: () => L('免费', 'free'), local: () => L('本机', 'local'), credits: () => L('扣积分', 'credits'),
      subscription: () => L('订阅额度', 'subscription'), paid: () => L('计费', 'paid'), mixed: () => L('含计费', 'includes paid'),
    }

    /** 最近 24 小时花在哪：按花费类别；计费的不为 0 时标红并列出模型（§14.35） */
    function SpendLine({ spend }) {
      const c = spend.classes || {}
      const order = ['free', 'local', 'credits', 'subscription', 'paid', 'mixed']
      const parts = order.filter((k) => c[k] && c[k].requests).map((k) => h('span', { key: k, style: { marginRight: 10, color: k === 'paid' || k === 'mixed' ? C.err : C.text } }, `${COST_LABEL[k]()} ${c[k].requests} ${L('次', 'req')}${c[k].tokens ? ` · ${fmtTokens(c[k].tokens)} token` : ''}`))
      return h('div', { style: { fontSize: 12, margin: '0 0 10px', lineHeight: 1.8 } },
        h('span', { style: { color: C.sub, marginRight: 8 } }, L('最近 24 小时：', 'Last 24 hours: ')),
        parts.length ? parts : h('span', { style: { color: C.sub } }, L('还没有请求', 'no requests yet')),
        (spend.paid || []).length ? h('div', { style: { color: C.err } }, L('花钱的：', 'Paid: '), spend.paid.slice(0, 5).map((p) => `${prettyModel(p.model)} ${p.requests} ${L('次', 'req')}`).join('、')) : h('div', { style: { color: C.ok } }, L('没有花钱的请求', 'No paid requests')))
    }

    /** 免费池 / 组合最近的请求：试了谁、为什么换、最后谁回答的、首字时间 */
    function RouteList({ routes, title }) {
      const [openIdx, setOpenIdx] = useState(-1)
      return h('div', { style: { ...S.card, padding: '8px 14px', marginBottom: 10 } },
        h('div', { style: { ...S.meta, marginBottom: 4 } }, title),
        routes.map((r, i) => h('div', { key: `${r.at}-${i}`, style: { fontSize: 12, lineHeight: 1.8, borderTop: i ? `1px solid ${C.border}` : 'none' } },
          h('button', { type: 'button', onClick: () => setOpenIdx(openIdx === i ? -1 : i), style: { background: 'none', border: 'none', padding: 0, cursor: r.tried.length ? 'pointer' : 'default', textAlign: 'left', width: '100%', color: C.text, fontSize: 12 } },
            h('span', { style: { color: C.faint, marginRight: 8 } }, ago(r.at)),
            h('span', { style: { ...S.mono, marginRight: 8 } }, r.route),
            r.answered ? h('span', { style: { color: C.ok } }, `✓ ${prettyModel(r.answered)}`) : h('span', { style: { color: C.err } }, L('✗ 都失败了', '✗ all failed')),
            r.firstByteMs != null ? h('span', { style: { color: C.sub, marginLeft: 8 } }, L(`首字 ${fmtMs(r.firstByteMs)}`, `first byte ${fmtMs(r.firstByteMs)}`)) : null,
            r.tried.length ? h('span', { style: { color: C.warn, marginLeft: 8 } }, `${openIdx === i ? '▾' : '▸'} ${L(`换过 ${r.tried.length} 次`, `${r.tried.length} switch${r.tried.length > 1 ? 'es' : ''}`)}`) : null),
          openIdx === i ? r.tried.map((t, j) => h('div', { key: j, style: { color: C.sub, paddingLeft: 16 } }, `${j + 1}. ${prettyModel(t.model)}：HTTP ${t.status} ${t.reason || ''}`)) : null)))
    }

    /**
     * 输入框旁边的读数（§14.35）：选中 dsh-model 的模型时显示它花不花钱、最近 24 小时用了多少；
     * 免费池还显示上一次是谁回答的。点开是 24 小时账单和最近的免费池请求。
     * dsh 给插槽一个 useProjection('modelSelection')：next（刚切换、还没发）优先于 lastUsed。
     */
    function ComposerSpend(props) {
      const projection = props.useProjection ? props.useProjection('modelSelection') : undefined
      const sel = projection ? (projection.next || projection.lastUsed) : undefined
      const provider = sel && typeof sel.provider === 'string' ? sel.provider : ''
      const model = sel ? String(sel.model || sel.modelId || sel.id || '') : ''
      const mine = provider.startsWith('dsh-model')
      const [info, setInfo] = useState(null)
      const [open, setOpen] = useState(false)
      const [routes, setRoutes] = useState([])
      useEffect(() => {
        if (!mine || !model) return undefined
        let stop = false
        const tick = () => api('GET', `/spend?model=${encodeURIComponent(model)}`).then((r) => { if (!stop) setInfo(r) }, () => {})
        void tick()
        const t = setInterval(tick, 30_000)
        return () => { stop = true; clearInterval(t) }
      }, [mine, model])
      useEffect(() => { if (open) api('GET', '/routes').then((r) => setRoutes(r || []), () => {}) }, [open])
      if (!mine || !model || !info || !info.model) return null
      const m = info.model
      const pool = model.startsWith('free/')
      const color = m.cost === 'paid' || m.cost === 'mixed' ? C.err : m.cost === 'free' || m.cost === 'local' ? C.ok : C.sub
      const text = pool
        ? `🆓 ${m.last && m.last.answered ? L(`上次：${prettyModel(m.last.answered)}`, `last: ${prettyModel(m.last.answered)}`) : L('免费池', 'Free pool')}`
        : `${COST_LABEL[m.cost] ? COST_LABEL[m.cost]() : m.cost} · ${L(`24 小时 ${m.requests} 次`, `${m.requests} in 24h`)}`
      return h('span', { style: { position: 'relative', display: 'inline-flex' } },
        h('button', { type: 'button', title: L('dsh-model：这个模型花不花钱、用了多少', 'dsh-model: what this model costs and how much it was used'), onClick: () => setOpen(!open), style: { fontSize: 12, padding: '2px 8px', borderRadius: 999, border: `1px solid ${color}`, background: 'transparent', color, cursor: 'pointer', whiteSpace: 'nowrap' } }, text),
        open ? h('div', { style: { position: 'absolute', bottom: '120%', right: 0, zIndex: 50, width: 360, background: C.base, color: C.text, border: `1px solid ${C.border}`, borderRadius: 10, padding: '10px 12px', boxShadow: 'var(--dsw-elevation-soft, 0 8px 30px rgba(0,0,0,.2))' } },
          h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 4 } }, m.name || prettyModel(m.id)),
          h('div', { style: { fontSize: 12, color, marginBottom: 6 } }, pool
            ? L('免费池：只用能证明不花钱的模型，按顺序试，一家用完换下一家。', 'Free pool: only models proven free, tried in order; when one runs out the next takes over.')
            : m.cost === 'paid' && m.giftFirst
              ? L('计费，但先扣赠送额度：这家官方规则是费用先从赠送额度（实名送的、活动送的）里扣，用完才扣你充值的钱。实际扣了多少，以官网的费用账单为准。', 'Paid, gift credit first: this provider charges its gift credit (sign-up or promotion credit) first and only then your top-up. See its billing page for the exact amount.')
              : { free: L('免费：不会扣钱。', 'Free: no charge.'), local: L('本机模型，不花钱。', 'Local model, no charge.'), credits: L('扣这个账号的积分（按倍率），不花真钱。', 'Uses account credits (by rate), no real money.'), subscription: L('用订阅套餐的额度，不另外花钱。', 'Uses your subscription quota.'), paid: L('计费：每次请求都会花钱（按量付费）。', 'Paid: every request costs money (pay as you go).'), mixed: L('含计费：里面有收费的来源，请求可能落到那里。', 'Includes paid sources; a request may land there.') }[m.cost] || ''),
          !pool && m.requests ? h('div', { style: { ...S.meta, marginBottom: 6 } }, L(`这个模型最近 24 小时：${m.requests} 次 · 输入 ${fmtTokens(m.inputTokens || 0)}（其中缓存 ${fmtTokens(m.cachedTokens || 0)}）· 输出 ${fmtTokens(m.outputTokens || 0)} token。dsh 每走一步都会把整段对话再发一遍，所以输入 token 涨得快；缓存命中的部分各家通常收得便宜。`, `This model in 24 hours: ${m.requests} requests · input ${fmtTokens(m.inputTokens || 0)} (cached ${fmtTokens(m.cachedTokens || 0)}) · output ${fmtTokens(m.outputTokens || 0)} tokens. dsh resends the whole conversation at every step, so input tokens grow fast; cached input is usually billed cheaper.`)) : null,
          h(SpendLine, { spend: info }),
          routes.filter((r) => !pool || r.route === model).length ? h(RouteList, { routes: routes.filter((r) => !pool || r.route === model).slice(0, 5), title: L('最近的免费池 / 组合请求', 'Recent free pool / combo requests') }) : null,
          h('div', { style: { ...S.line, marginTop: 6 } },
            h('label', { style: { ...S.grow, ...S.line, gap: 6, fontSize: 12, cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked: Boolean(info.freeOnly), onChange: (e) => { const on = e.target.checked; api('POST', '/dsh/free-only', { on, model }).then(setInfo, () => {}) } }),
              L('dsh 的模型列表里只放免费模型', 'Only free models in the dsh model list')),
            h('button', { type: 'button', style: S.btn, onClick: () => setOpen(false) }, L('关闭', 'Close')))) : null)
    }

    /** 从真实请求学到「在 dsh 里用不了」的模型和被拒的 key（§14.42）：已自动从模型列表去掉，这里说清楚、能恢复 */
    function ProductMetricsCard() {
      const [data, setData] = useState(null)
      const [open, setOpen] = useState(false)
      const load = useCallback(() => api('GET', '/product/metrics').then(setData, () => {}), [])
      useEffect(() => { void load(); const t = setInterval(load, 5 * 60_000); return () => clearInterval(t) }, [load])
      if (!data) return null
      const pct = (n, d) => d ? `${Math.round(n / d * 100)}%` : '—'
      return h('div', { style: S.section }, h('div', { style: S.card },
        h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open), style: { background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', width: '100%', fontSize: 13, color: C.text } }, `${open ? '▾' : '▸'} `, h('b', null, L('本机产品指标（近 7 天）', 'Local product metrics (7 days)'))),
        h('div', { style: { ...S.meta, marginTop: 5 } }, L('只保存在本机，不上传；用于查看 dsh 首次成功、免费池、签到和余额异常。', 'Stored locally and never uploaded; tracks first dsh success, free pool, check-in and balance alerts.')),
        open ? h('div', { style: { fontSize: 12, lineHeight: 1.8, marginTop: 6 } },
          h('div', null, L(`安装就绪 → 首次 dsh 成功：${data.setupToFirstDshSuccessMs == null ? '待产生真实成功请求' : `${Math.round(data.setupToFirstDshSuccessMs / 60000)} 分钟`}`, `Setup ready → first successful dsh request: ${data.setupToFirstDshSuccessMs == null ? 'waiting for a real successful request' : `${Math.round(data.setupToFirstDshSuccessMs / 60000)} min`}`)),
          h('div', null, L(`dsh key：${data.dshKey.successes}/${data.dshKey.requests} 成功`, `dsh key: ${data.dshKey.successes}/${data.dshKey.requests} succeeded`)),
          h('div', null, L(`免费池成功率：${pct(data.freePool.successes, data.freePool.requests)}（${data.freePool.successes}/${data.freePool.requests}）`, `Free pool success rate: ${pct(data.freePool.successes, data.freePool.requests)} (${data.freePool.successes}/${data.freePool.requests})`)),
          h('div', null, L(`签到成功率：${pct(data.checkin.successes, data.checkin.attempts)}（${data.checkin.successes}/${data.checkin.attempts}）`, `Check-in success rate: ${pct(data.checkin.successes, data.checkin.attempts)} (${data.checkin.successes}/${data.checkin.attempts})`)),
          h('div', null, L(`意外余额下降提醒：${data.balanceDropAlerts} 次`, `Unexpected balance drop alerts: ${data.balanceDropAlerts}`))) : null))
    }

    function ModelHealthCard() {
      const [data, setData] = useState(null)
      const [open, setOpen] = useState(false)
      const [err, setErr] = useState('')
      const load = useCallback(() => api('GET', '/models/health').then(setData, () => {}), [])
      useEffect(() => { void load(); const t = setInterval(load, 5 * 60_000); return () => clearInterval(t) }, [load])
      // 体检进行中：每 3 秒看一下进度
      useEffect(() => { if (!data || !data.sweeping) return undefined; const t = setInterval(load, 3000); return () => clearInterval(t) }, [data, load])
      if (!data) return null
      const act = async (method, path, body) => { try { setData(await api(method, path, body)); setErr('') } catch (e) { setErr(e.message) } }
      const why = { no_tools: L('不支持工具调用（dsh 每次都要用工具）', 'no tool calls (dsh always uses tools)'), gone: L('模型不存在或已下线', 'model missing or retired'), no_quota: L('免费档不给这个模型额度（limit: 0）', 'no free-tier quota for this model (limit: 0)') }
      return h('div', { style: S.section },
        h('div', { style: { ...S.card, padding: '10px 14px', ...(data.broken.length || data.badKeys.length ? { borderColor: C.warn } : {}) } },
          h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open), style: { background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', width: '100%', fontSize: 13, color: C.text } },
            `${open ? '▾' : '▸'} `,
            h('b', null, data.broken.length || data.badKeys.length ? L(`在 dsh 里用不了的：${data.broken.length} 个模型${data.badKeys.length ? `、${data.badKeys.length} 家 key 不对` : ''}`, `Not usable in dsh: ${data.broken.length} models${data.badKeys.length ? `, ${data.badKeys.length} rejected keys` : ''}`) : L('模型体检', 'Model check')),
            data.broken.length || data.badKeys.length ? h('span', { style: { color: C.sub, marginLeft: 8 } }, L('已自动从模型列表和免费池里去掉', 'taken out of the model list and the free pool')) : null),
          // 全面体检（§14.43）：上次结果、进度、「现在全部检查一遍」
          h('div', { style: { ...S.line, marginTop: 6, fontSize: 12, color: C.sub, flexWrap: 'wrap' } },
            h('span', { style: S.grow },
              data.sweeping
                ? L(`正在体检：${data.sweeping.done} / ${data.sweeping.total}${data.sweeping.current ? `（${prettyModel(data.sweeping.current)}）` : ''}`, `Checking: ${data.sweeping.done} / ${data.sweeping.total}${data.sweeping.current ? ` (${prettyModel(data.sweeping.current)})` : ''}`)
                : data.lastSweep
                  ? L(`上次体检 ${ago(data.lastSweep.at)}：测了 ${data.lastSweep.checked} 个免费模型，${data.lastSweep.ok} 个请求成功（附带工具参数）、${data.lastSweep.broken} 个明确不可用${data.lastSweep.skipped ? `、${data.lastSweep.skipped} 个这次没测成` : ''}${data.lastSweep.paidSkipped ? `；${data.lastSweep.paidSkipped} 个收费模型没自动测（要测就手动点「测一下」）` : ''}`, `Last check ${ago(data.lastSweep.at)}: ${data.lastSweep.checked} free models, ${data.lastSweep.ok} requests succeeded (with tools attached), ${data.lastSweep.broken} confirmed unusable${data.lastSweep.skipped ? `, ${data.lastSweep.skipped} not reached` : ''}${data.lastSweep.paidSkipped ? `; ${data.lastSweep.paidSkipped} paid models not tested automatically` : ''}`)
                  : L('还没做过全面体检：每天自动一次，也可以现在就测', 'No full check yet: it runs daily, or start one now')),
            h('button', { type: 'button', style: { ...S.btn, padding: '2px 8px' }, disabled: Boolean(data.sweeping), onClick: () => void act('POST', '/models/check', {}) }, data.sweeping ? L('体检中…', 'Checking…') : L('现在全部检查一遍', 'Check all now'))),
          // 推理档位（§14.56）：查实了才在 dsh 里打开；用户自己开的被上游拒了，提醒去 dsh 里关
          data.reasoning && (data.reasoning.auto || data.reasoning.user || data.reasoning.rejectedUser.length) ? h('div', { style: { ...S.meta, marginTop: 4 } },
            L(`推理档位：${data.reasoning.auto} 个模型已在 dsh 里打开（上游写明的，或体检实测高档确实比低档想得多）${data.reasoning.user ? `；${data.reasoning.user} 个是你在 dsh 里自己设的，保留不动` : ''}。上游拒绝推理参数的，我们开的会自动收回。`, `Reasoning levels: ${data.reasoning.auto} models have them in dsh (stated by the provider, or measured: high really thinks more than low)${data.reasoning.user ? `; ${data.reasoning.user} you set yourself in dsh are kept as they are` : ''}. Where a provider rejects them, the ones we turned on are taken back.`)) : null,
          (data.reasoning?.rejectedUser || []).map((r) => h('div', { key: `rr-${r.model}`, style: { fontSize: 12, color: C.warn, marginTop: 2 }, title: r.detail || '' },
            L(`${prettyModel(r.model)}：上游拒绝了推理参数，而推理档位是你在 dsh 里自己开的，我们没动。用不了的话在 dsh「设置 → 模型 → 推理等级」里关掉。`, `${prettyModel(r.model)}: the provider rejected the reasoning parameter. You turned it on in dsh yourself, so we left it. If requests fail, turn it off under dsh Settings → Models → Reasoning.`))),
          h('div', { style: { ...S.meta, marginTop: 4 } }, L('体检发送短请求并附带工具参数；成功说明接口接受了这次请求，不保证完整对话或实际工具调用都正常。', 'Checks send a short request with tools attached. Success means the endpoint accepted it; it does not guarantee a full conversation or actual tool execution.')),
          open ? h('div', { style: { marginTop: 8, fontSize: 12, lineHeight: 1.8 } },
            h('div', { style: { ...S.meta, marginBottom: 6 } }, L('证据分层：探测仅证明接口接受带工具参数的短请求；以下是 dsh API key 的真实请求记录。', 'Evidence levels: a probe only proves the endpoint accepted a short request with tool parameters; below are real requests made with the dsh API key.')),
            Object.entries(data.proof || {}).sort((a, b) => Date.parse(b[1].lastSuccessAt || '') - Date.parse(a[1].lastSuccessAt || '')).slice(0, 30).map(([model, p]) => h('div', { key: `proof-${model}`, style: { ...S.line, minHeight: 22 } },
              h('span', { style: S.grow }, h('span', { style: S.mono }, prettyModel(model)), h('span', { style: { color: C.sub, marginLeft: 8 } }, L(`${p.requests} 次真实请求，${p.failures} 次失败；最近成功 ${ago(p.lastSuccessAt)}`, `${p.requests} real requests, ${p.failures} failed; last success ${ago(p.lastSuccessAt)}`))))),
            data.badKeys.map((k) => h('div', { key: `k-${k.source}`, style: { color: C.err } }, L(`${k.label}：key 不对（请求被拒），在上面「来源」里点「填 key」重新填一把`, `${k.label}: key rejected; enter a new one under Sources above`))),
            data.broken.map((b) => h('div', { key: b.model, style: { ...S.line, minHeight: 22 } },
              h('span', { style: S.grow }, h('span', { style: S.mono }, prettyModel(b.model)), h('span', { style: { color: C.sub, marginLeft: 8 } }, why[b.reason] || b.reason)),
              h('button', { type: 'button', style: { ...S.btn, padding: '1px 6px' }, title: b.message, onClick: () => void act('POST', '/models/health/restore', { model: b.model }) }, L('恢复', 'Restore')))),
            h('label', { style: { ...S.line, gap: 6, marginTop: 6, cursor: 'pointer', color: C.sub } },
              h('input', { type: 'checkbox', checked: Boolean(data.showBroken), onChange: (e) => void act('POST', '/models/show-broken', { on: e.target.checked }) }),
              L('也在 dsh 的模型列表里显示它们（名字后面标「用不了」；免费池照样不用它们）', 'Also show them in the dsh model list (marked "not usable"; the free pool still skips them)')),
            err ? h('div', { style: { color: C.err } }, err) : null) : null))
    }

    /** 免费池规则，公开写出来（§14.38）：什么算免费、什么永远不进、怎么排、怎么兜底、记了什么 */
    function PoolRules() {
      const [open, setOpen] = useState(false)
      const items = [
        L('只收能证明不花钱的模型：账号本身扣不到钱的（如魔搭），平台接口标明价格每一项都是 0 的（如 OpenRouter 的 :free），或者我们对照官网价格页逐个登记过的（如硅基流动的免费模型）。', 'Only models proven to cost nothing: accounts that cannot be charged (e.g. ModelScope), models the platform prices at 0 on every item (e.g. OpenRouter :free), or ones we listed one by one from the official pricing page (e.g. the free SiliconFlow models).'),
        L('收费模型永远不会自己进池，也不按名字猜（名字带 free、flash、lite 不算数）。查不实的，我们不放、不提示；你确认后可以自己加。', 'Paid models never join by themselves, and nothing is guessed from names (free, flash or lite proves nothing). What we cannot verify we neither add nor hint at; you can add it yourself after checking.'),
        L('你自己核对后加进来的模型，我们不担保、也不替你拿掉；能查到实时价格的，查出收费会在页面和 dsh 右下角提醒你。', 'Models you checked and added yourself: we do not vouch for them and will not take them out for you; where live prices can be read, a price triggers a reminder on this page and in the dsh corner.'),
        L('能不能扣钱取决于你账号设置的（Gemini 项目开没开结算、Groq 升没升付费档等），要你先确认一句才进。', 'Where charging depends on your account settings (Gemini billing, Groq paid tier, …), you confirm first.'),
        L('手工登记的名单超过 90 天没重新核对就自动失效。要每天签到才有的额度，当天签上了才进。', 'Hand-kept lists expire after 90 days without re-checking. Quotas that need a daily check-in join only once it succeeded that day.'),
        L('能看实时价格的平台（目前是硅基流动），每 12 小时核对一次官网价格：名单里的模型一旦不再免费、或价格页上找不到，立刻移出免费池。只减不加，宁可少用一个，也不错用收费的。', 'Where live prices can be read (SiliconFlow for now), the official prices are checked every 12 hours: a listed model that is no longer free, or missing from the pricing page, leaves the pool at once. It only ever removes: better one model fewer than a paid one used by mistake.'),
        L('顺序：每天重置的 → 每月重置的 → 快过期的 → 长期免费的 → 本机模型。一家限流或用完，冷却到它重置再用，换下一家。', 'Order: daily → monthly → expiring soon → always free → local. A provider that hits its limit cools down until it resets and the next one takes over.'),
        L('兜底：能查充值余额的平台（目前是 DeepSeek），充值余额一变少就整家移出，并提醒你。', 'Safety net: where the paid balance can be read (DeepSeek for now), any drop takes the provider out and tells you.'),
        L('记录：每次免费池请求试了谁、为什么换、谁回答的，只存在本机内存里，不记对话内容，不发给任何人。', 'Records: who was tried, why it switched and who answered stay in local memory only, without conversation content, and go nowhere.'),
      ]
      return h('div', { style: { ...S.card, padding: '8px 14px', marginBottom: 10 } },
        h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open), style: { background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 12, color: C.text, textAlign: 'left', width: '100%' } },
          `${open ? '▾' : '▸'} `, h('b', null, L('免费池规则（公开透明）', 'Free pool rules (in the open)'))),
        open ? h('ol', { style: { margin: '6px 0 0', paddingLeft: 18, fontSize: 12, lineHeight: 1.7, color: C.sub } }, items.map((t, i) => h('li', { key: i }, t))) : null)
    }

    /** 管理用完整成员，不改变下面三档的实际调用顺序。旧后台只有分档列表，按别名合并。 */
    function PoolManager({ data, sources, busy, onToggle }) {
      const members = new Map((data.members || data.pool.flatMap((p) => p.models)).map((m) => [m.alias, m]))
      // 手动添加的即使暂时用不了（如来源已停用），也要能移出
      for (const u of data.userAdded || []) {
        const member = members.get(u.alias)
        members.set(u.alias, { ...member, ...u, manual: true, unavailable: !member })
      }
      const addable = new Map((data.addable || []).map((m) => [m.alias, m]))
      // 已移出的本机模型等不在 key 来源目录里，仍可放回
      for (const alias of data.config.exclude || []) {
        const source = alias.split('/')[0]
        const label = sources.find((s) => s.id === source)?.label || source
        addable.set(alias, { alias, source, label, model: alias.slice(source.length + 1), ...addable.get(alias), removed: true })
      }
      const [adding, setAdding] = useState(!members.size)
      if (!members.size && !addable.size) return null
      return h('div', { style: { ...S.card, padding: '10px 14px', marginTop: 8 } },
        h('div', { style: { ...S.line, flexWrap: 'wrap', marginBottom: 6 } },
          h('b', { style: { ...S.grow, minWidth: 100, fontSize: 13 } }, L('按来源管理免费池', 'Manage pool by source')),
          h('div', { style: { ...S.line, flexWrap: 'wrap', gap: 6 } },
            h('button', { type: 'button', 'aria-pressed': !adding, style: adding ? S.btn : S.btnPrimary, disabled: busy, onClick: () => setAdding(false) }, L(`池内模型（${members.size}）`, `In pool (${members.size})`)),
            h('button', { type: 'button', 'aria-pressed': adding, style: adding ? S.btnPrimary : S.btn, disabled: busy, onClick: () => setAdding(true) }, L(`自己加模型进免费池（${addable.size}）`, `Add to pool (${addable.size})`)))),
        h(PoolModelList, { key: String(adding), adding, items: [...(adding ? addable : members).values()], busy, onToggle }))
    }

    function PoolModelList({ adding, items, busy, onToggle }) {
      const [sourceId, setSource] = useState('')
      const [q, setQ] = useState('')
      const [only, setOnly] = useState(false)
      const [selected, setSelected] = useState(new Set())
      const [review, setReview] = useState(null)
      const [limit, setLimit] = useState(50)
      const filter = (set, value) => { set(value); setSelected(new Set()); setLimit(50) }
      const special = (it) => adding ? it.removed : it.manual
      const labels = new Map(items.map((it) => [it.source, it.label || it.source]))
      // 整家移出或加完以后，下拉框和列表都回到「全部来源」
      const source = labels.has(sourceId) ? sourceId : ''
      const terms = q.trim().toLowerCase().split(/\s+/)
      const groups = new Map()
      for (const it of items) {
        if ((source && it.source !== source) || (only && !special(it))) continue
        const text = `${it.label || ''} ${it.alias}`.toLowerCase()
        if (!terms.every((term) => text.includes(term))) continue
        if (!groups.has(it.source)) groups.set(it.source, [])
        groups.get(it.source).push(it)
      }
      const matches = [...groups.values()].flat()
      const picked = matches.filter((it) => selected.has(it.alias))
      const all = picked.length > 0 && picked.length === matches.length
      const flip = (alias) => {
        const next = new Set(selected)
        if (next.has(alias)) next.delete(alias)
        else next.add(alias)
        setSelected(next)
      }
      const apply = async (list) => {
        setReview(null)
        const aliases = list.map((it) => it.alias)
        if (await onToggle(aliases, adding)) {
          setSelected((prev) => { const next = new Set(prev); for (const alias of aliases) next.delete(alias); return next })
        }
      }
      const row = (it) => h('div', { key: it.alias, style: { ...S.line, fontSize: 12 } },
        h('label', { style: { ...S.line, ...S.grow, gap: 6, cursor: 'pointer' } },
          h('input', { type: 'checkbox', 'aria-label': it.alias, checked: selected.has(it.alias), disabled: busy, onChange: () => flip(it.alias) }),
          h('span', { style: { overflowWrap: 'anywhere' } }, it.model || it.alias,
            h('span', { style: { color: it.charges || it.warning ? C.warn : C.sub, marginLeft: 8 } },
              it.removed ? L('已移出', 'Removed') : it.manual ? L('自己添加', 'Added by you') : it.why,
              it.unavailable ? L(' · 暂不可用', ' · unavailable') : null,
              it.charges ? L(' · 会扣钱，有上限', ' · charges, capped') : null))),
        h('button', { type: 'button', style: { ...S.btn, padding: '2px 8px' }, disabled: busy, onClick: () => adding ? setReview([it]) : void apply([it]) },
          adding ? (it.removed ? L('放回', 'Restore') : L('加进免费池', 'Add')) : L('移出免费池', 'Remove')))
      let left = limit
      return h('div', null,
        h('div', { style: { ...S.meta, lineHeight: 1.6, marginBottom: 8 } }, adding
          ? L('请先在官网核对每个模型的价格。自己添加的模型可能收费，我们不会自动移出。', 'Check each model’s official pricing first. Models you add may cost money and will not be removed automatically.')
          : L('这里也列出冷却中和暂未排进调用顺序的模型。移出后可在「自己加模型进免费池」里放回。', 'Includes models on cooldown and outside the current routing order. Restore removed models under “Add to pool”.')),
        h('div', { style: { ...S.line, flexWrap: 'wrap', gap: 6 } },
          h('select', { 'aria-label': L('筛选来源', 'Filter by source'), value: source, disabled: busy, style: { ...S.input, maxWidth: '100%' }, onChange: (e) => filter(setSource, e.target.value) },
            h('option', { value: '' }, L('全部来源', 'All sources')),
            [...labels].map(([id, label]) => h('option', { key: id, value: id }, label))),
          h('input', { type: 'search', 'aria-label': L('搜索来源或模型', 'Search sources or models'), placeholder: L('搜索来源或模型', 'Search sources or models'), style: { ...S.input, flex: '1 1 160px' }, value: q, disabled: busy, onChange: (e) => filter(setQ, e.target.value) }),
          only || items.some(special) ? h('label', { style: { ...S.line, fontSize: 12, gap: 3 } },
            h('input', { type: 'checkbox', checked: only, disabled: busy, onChange: (e) => filter(setOnly, e.target.checked) }),
            adding ? L('只看已移出', 'Removed only') : L('只看自己添加的', 'Added by you only')) : null),
        h('div', { style: { ...S.line, margin: '6px 0', flexWrap: 'wrap' } },
          h('button', { type: 'button', style: S.btn, disabled: busy || !matches.length, onClick: () => setSelected(new Set(all ? [] : matches.map((it) => it.alias))) },
            all ? L('取消全选', 'Deselect all') : L('全选筛选结果', 'Select all matches')),
          h('span', { style: { ...S.meta, ...S.grow }, 'aria-live': 'polite' }, L(`已选 ${picked.length} / ${matches.length}`, `${picked.length} / ${matches.length} selected`)),
          h('button', { type: 'button', style: { ...S.btnPrimary, opacity: picked.length ? 1 : 0.5 }, disabled: busy || !picked.length, onClick: () => setReview(picked) },
            adding ? L('批量加入免费池', 'Add selected') : L('批量移出免费池', 'Remove selected'))),
        h('div', { style: { maxHeight: 320, overflowY: 'auto' } },
          !matches.length ? h('div', { style: { ...S.meta, padding: '8px 0' } }, L('没有符合条件的模型', 'No matching models')) : null,
          [...groups].map(([id, list]) => {
            if (left <= 0) return null
            const visible = list.slice(0, left)
            left -= visible.length
            const { url } = list[0]
            return h('div', { key: id, style: { borderTop: `1px solid ${C.border}`, padding: '4px 0' } },
              h('div', { style: { ...S.line, fontSize: 12 } },
                h('b', null, labels.get(id)), h('span', { style: S.meta }, L(`${list.length} 个模型`, `${list.length} models`)),
                url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', style: { color: C.accent } }, L('核对官网 ↗', 'Check source ↗')) : null),
              visible.map(row))
          }),
          matches.length > limit ? h('button', { type: 'button', style: S.btn, onClick: () => setLimit(limit + 50) }, L(`显示更多（还有 ${matches.length - limit} 个）`, `Show more (${matches.length - limit} left)`)) : null),
        review ? h(Modal, { title: adding ? L(`将 ${review.length} 个模型加入免费池？`, `Add ${review.length} models to the free pool?`) : L(`将 ${review.length} 个模型移出免费池？`, `Remove ${review.length} models from the free pool?`), onClose: () => setReview(null) },
          adding ? h('p', { style: { ...S.note, color: C.warn } }, L('我们没有核实这些模型是否免费。名字带 free、flash、lite 也可能收费。请逐个核对官网价格，确认后免费池会使用这些模型，调用收费模型会花钱。', 'We have not verified that these models are free. Names like free, flash or lite are no guarantee. Check each official price. The pool will use these models and paid requests will cost you money.')) : null,
          h('div', { style: { fontSize: 12, lineHeight: 1.8, overflowWrap: 'anywhere', maxHeight: '40vh', overflowY: 'auto' } },
            review.map((it) => h('div', { key: it.alias }, it.alias))),
          h('div', { style: { ...S.line, justifyContent: 'flex-end', marginTop: 12 } },
            h('button', { type: 'button', style: S.btn, onClick: () => setReview(null) }, L('取消', 'Cancel')),
            h('button', { type: 'button', style: S.btnPrimary, disabled: busy, onClick: () => void apply(review) }, adding ? L('已核对价格，确认加入', 'I checked the prices, add models') : L('确认移出', 'Remove models')))) : null)
    }

    /** 手动添加一个 OpenAI 兼容来源（可以勾成免费额度，进免费池） */
    function CustomSourceDialog({ onClose }) {
      const [name, setName] = useState('')
      const [base, setBase] = useState('')
      const [key, setKey] = useState('')
      const [free, setFree] = useState(true)
      const [cycle, setCycle] = useState('daily')
      const [until, setUntil] = useState('')
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const save = async () => {
        setBusy(true)
        setMsg(L('正在用这把 key 读取模型列表…', 'Reading the model list with this key…'))
        try {
          const r = await api('POST', '/custom-sources', { name: name.trim(), baseUrl: base.trim(), key: key.trim(), free, cycle, ...(until ? { until } : {}) })
          setMsg(L(`已添加，读到 ${r.models} 个模型`, `Added, ${r.models} models found`))
          onClose(true)
        } catch (e) {
          setMsg(e.hint ? `${e.message}（${e.hint}）` : e.message)
          setBusy(false)
        }
      }
      return h(Modal, { title: L('手动添加来源', 'Add a source'), onClose: () => onClose(false) },
        h('p', { style: S.note }, L('任何 OpenAI 兼容的服务都行：填名字、地址（以 /v1 结尾）和 key。保存前会读一次模型列表，读得到才保存。可以加很多个。', 'Any OpenAI-compatible service: a name, the URL (ending in /v1) and a key. It reads the model list once before saving. Add as many as you like.')),
        h('div', { style: { display: 'grid', gap: 8 } },
          h('input', { style: S.input, placeholder: L('名字，如：某某平台', 'Name, e.g. My provider'), maxLength: 30, value: name, onChange: (e) => setName(e.target.value) }),
          h('input', { style: S.input, placeholder: 'https://api.example.com/v1', value: base, onChange: (e) => setBase(e.target.value) }),
          h('input', { type: 'password', style: S.input, placeholder: 'API key', value: key, onChange: (e) => setKey(e.target.value) }),
          h('label', { style: { ...S.line, fontSize: 13 } },
            h('input', { type: 'checkbox', checked: free, onChange: (e) => setFree(e.target.checked) }),
            L('这是免费额度：它的模型全部进免费池（会不会扣钱你自己把关）', 'This is a free quota: all its models join the free pool (you make sure it never charges)')),
          free ? h('div', { style: S.line },
            h('span', { style: S.meta }, L('多久重置：', 'Resets:')),
            h('select', { style: S.input, value: cycle, onChange: (e) => setCycle(e.target.value) },
              h('option', { value: 'daily' }, L('每天', 'Daily')),
              h('option', { value: 'monthly' }, L('每月', 'Monthly')),
              h('option', { value: 'once' }, L('一次性', 'One-off')),
              h('option', { value: 'forever' }, L('长期免费', 'Always free'))),
            h('span', { style: S.meta }, L('到期日（可不填）：', 'Expires (optional):')),
            h('input', { type: 'date', style: S.input, value: until, onChange: (e) => setUntil(e.target.value) })) : null),
        h('div', { style: { ...S.line, marginTop: 12 } },
          msg ? h('span', { style: { ...S.grow, fontSize: 12, color: busy ? C.sub : C.err } }, msg) : h('span', { style: S.grow }),
          h('button', { type: 'button', style: S.btn, onClick: () => onClose(false) }, L('取消', 'Cancel')),
          h('button', { type: 'button', style: S.btnPrimary, disabled: busy || !name.trim() || !base.trim() || !key.trim(), onClick: () => void save() }, busy ? L('保存中…', 'Saving…') : L('保存', 'Save'))))
    }

    function FailuresCard({ failures }) {
      const [open, setOpen] = useState(false)
      const [ack, setAck] = useState(readAck)
      const fresh = (failures || []).filter((f) => Date.parse(f.at) > ack)
      if (!fresh.length) return null
      const counts = {}
      for (const f of fresh) counts[f.kind] = (counts[f.kind] || 0) + 1
      const top = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0]
      const color = (k) => (k === 'rate' || k === 'upstream' ? C.warn : C.err)
      const dismiss = () => {
        const latest = Math.max(...fresh.map((f) => Date.parse(f.at)))
        setAck(latest)
        setOpen(false)
        try { window.localStorage.setItem(FAIL_ACK, String(latest)) } catch { /* 无痕模式：只在本次生效 */ }
      }
      return h('div', { style: S.section },
        h('div', { style: { ...S.card, padding: '10px 14px' } },
          h('div', { style: S.line },
            h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open), style: { ...S.grow, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, color: color(top) } },
              `${open ? '▾' : '▸'} ${L(`最近 24 小时失败 ${fresh.length} 次（多是${(KIND_LABEL[top] || KIND_LABEL.other)()}）`, `${fresh.length} failed request${fresh.length > 1 ? 's' : ''} in 24 hours (mostly ${(KIND_LABEL[top] || KIND_LABEL.other)()})`)}`),
            h('button', { type: 'button', style: S.btn, onClick: dismiss }, L('知道了', 'Got it'))),
          open ? h('div', { style: { marginTop: 8 } },
            h('div', { style: { ...S.meta, marginBottom: 4 } }, L('经统一端点失败、之后也没再成功的请求。只记录模型和报错，不记录对话内容。', 'Requests that failed through the endpoint and have not succeeded since. Only the model and the error are kept, never the conversation.')),
            fresh.slice(0, 20).map((f, i) => h('div', { key: `${f.at}-${i}`, style: { borderTop: i ? `1px solid ${C.border}` : 'none', padding: '6px 0' } },
              h('div', { style: S.line },
                h('span', { style: { ...S.mono, ...S.grow, fontSize: 12, color: C.text } }, f.model || L('（未知模型）', '(unknown model)')),
                h('span', { style: { fontSize: 12, color: color(f.kind) } }, `HTTP ${f.status}`),
                h('span', { style: S.meta }, ago(f.at))),
              h('div', { style: { fontSize: 12, color: color(f.kind) } }, f.advice),
              f.message ? h('div', { style: { ...S.meta, ...S.mono, wordBreak: 'break-all' } }, f.message) : null))) : null))
    }

    /** token 数：1234 → 1.2k，1234567 → 1.2M */
    const tok = (n) => (!n ? '0' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))

    function ModelsCard({ stats }) {
      const rows = Object.entries(stats?.byModel || {}).sort((a, b) => b[1].d1.requests - a[1].d1.requests).slice(0, 30)
      if (!rows.length) return null
      const t = stats.total && stats.total.d1
      return h('div', { style: S.section },
        h('div', { style: S.h }, L('模型统计', 'Models')),
        h('p', { style: S.note }, L('最近 24 小时经统一端点的请求，按模型。挑模型时参考成功率和速度。', 'Requests through the unified endpoint in the last 24 hours, by model.')),
        // 24 小时合计：一眼看出今天用了多少
        t && t.requests ? h('div', { style: { ...S.line, flexWrap: 'wrap', gap: 16, fontSize: 13, marginBottom: 8 } },
          h('span', null, L(`请求 ${t.requests} 次`, `${t.requests} requests`)),
          h('span', { style: { color: rateColor(t.successRate) } }, L(`成功率 ${pct(t.successRate)}`, `${pct(t.successRate)} succeeded`)),
          h('span', null, L(`输入 ${tok(t.inputTokens)} / 输出 ${tok(t.outputTokens)} tokens`, `${tok(t.inputTokens)} in / ${tok(t.outputTokens)} out tokens`)),
          t.cacheHitRate != null ? h('span', { title: L('输入里命中缓存的比例：越高越省钱、越快', 'Share of input tokens served from cache: higher is cheaper and faster') }, L(`缓存命中 ${pct(t.cacheHitRate)}`, `${pct(t.cacheHitRate)} cache hits`)) : null) : null,
        h('div', { style: S.card }, h('table', { style: S.table },
          h('thead', null, h('tr', null, [L('模型', 'Model'), L('来源', 'Source'), L('请求', 'Requests'), L('成功率', 'Success'), L('平均延迟', 'Latency'), 'tokens/s', L('输入 / 输出', 'In / out'), L('缓存命中', 'Cache')].map((t, i) => h('th', { key: i, style: S.th }, t)))),
          h('tbody', null, rows.map(([m, v]) => h('tr', { key: m },
            h('td', { style: S.td }, m),
            h('td', { style: { ...S.td, color: C.sub } }, v.source),
            h('td', { style: S.td }, v.d1.requests),
            h('td', { style: { ...S.td, color: rateColor(v.d1.successRate) } }, pct(v.d1.successRate)),
            h('td', { style: S.td }, ms(v.d1.avgLatencyMs)),
            h('td', { style: S.td }, v.d1.tokensPerSec ?? '-'),
            h('td', { style: S.td }, `${tok(v.d1.inputTokens)} / ${tok(v.d1.outputTokens)}`),
            h('td', { style: S.td }, pct(v.d1.cacheHitRate))))))))
    }

    /** 最近请求：逐条看（时间、模型、耗时、token），失败的直接写原因（从「最近失败」里按模型和时间对上）。不含对话内容 */
    function RequestsCard({ failures }) {
      const [open, setOpen] = useState(false)
      const [rows, setRows] = useState(null)
      const [err, setErr] = useState('')
      const load = useCallback(() => api('GET', '/requests').then((r) => { setRows(r); setErr('') }, (e) => setErr(e.code === 'not_found' ? L('后台服务是旧版，点「关于 → 更新」后可用', 'The background service is older; update it under About') : e.message)), [])
      useEffect(() => { if (open) void load() }, [open, load])
      const reason = (r) => {
        if (!r.failed) return ''
        const t = Date.parse(r.at)
        const f = (failures || []).find((x) => x.model === r.model && Math.abs(Date.parse(x.at) - t) < 90_000)
        return f ? f.advice || f.message || '' : ''
      }
      return h('div', { style: S.section },
        h('div', { style: S.line },
          h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open), style: { ...S.grow, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', ...S.h, marginBottom: 0 } }, `${open ? '▾' : '▸'} ${L('最近请求', 'Recent requests')}`),
          open ? h('button', { type: 'button', style: S.btn, onClick: () => void load() }, L('刷新', 'Refresh')) : null),
        open ? h('div', { style: { marginTop: 8 } },
          h('p', { style: S.note }, L('经统一端点的每一条请求（最近 200 条、24 小时内）。只记录模型、耗时和 token 数，不记录对话内容。', 'Every request through the unified endpoint (latest 200, last 24 hours). Only the model, time taken and token counts are kept, never the conversation.')),
          err ? h('div', { style: { fontSize: 12, color: C.err } }, err) : null,
          rows && !rows.length ? h('div', { style: S.meta }, L('还没有请求', 'No requests yet')) : null,
          rows && rows.length ? h('div', { style: { ...S.card, maxHeight: 420, overflow: 'auto' } }, h('table', { style: S.table },
            h('thead', null, h('tr', null, [L('时间', 'Time'), L('模型', 'Model'), 'key', L('耗时', 'Time taken'), L('输入 / 输出', 'In / out'), L('缓存', 'Cache'), L('结果', 'Result')].map((t, i) => h('th', { key: i, style: S.th }, t)))),
            h('tbody', null, rows.map((r, i) => h('tr', { key: `${r.at}-${i}` },
              h('td', { style: { ...S.td, color: C.sub, whiteSpace: 'nowrap' } }, ago(r.at)),
              h('td', { style: { ...S.td, ...S.mono } }, r.model),
              h('td', { style: { ...S.td, color: C.sub } }, r.key),
              h('td', { style: S.td }, ms(r.latencyMs)),
              h('td', { style: S.td }, `${tok(r.inputTokens)} / ${tok(r.outputTokens)}`),
              h('td', { style: S.td }, r.cachedTokens ? tok(r.cachedTokens) : '-'),
              h('td', { style: { ...S.td, color: r.failed ? C.err : C.ok } }, r.failed ? (reason(r) ? h('span', { title: reason(r) }, L('失败：', 'Failed: '), reason(r)) : L('失败', 'Failed')) : L('成功', 'OK'))))))) : null) : null)
    }

    /** 守护进程还没装 / 没在运行：说明 + 一键安装（本机）或命令（VPS 上要 root） */
    function Onboarding({ code, onDone }) {
      const [busy, setBusy] = useState(false)
      const [res, setRes] = useState(null)
      const notInstalled = code === 'daemon_not_configured'
      const action = notInstalled ? 'setup' : 'repair'
      const setupCall = async (body, retried) => {
        const r = await fetch('/api-dsh-model/setup', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-dsh-model-token': token },
          body: JSON.stringify(body),
        })
        const j = await r.json().catch(() => ({}))
        if (r.status === 403 && !retried && j?.error?.code === 'refused') { await refreshToken(); return setupCall(body, true) }
        return j
      }
      const run = async () => {
        setBusy(true)
        setRes(null)
        try {
          let j = await setupCall({ action, lang: isZh() ? 'zh' : 'en' })
          if (j.vps) { setRes(j); return }
          // 每秒取一次新输出，一行一行显示出来
          while (j.running) {
            setRes({ ...j, code: null })
            await new Promise((r) => setTimeout(r, 1000))
            j = await setupCall({ poll: true })
          }
          setRes(j)
          if (j.code === 0) setTimeout(onDone, 1500)
        } catch (e) {
          setRes({ code: -1, output: e.message })
        } finally {
          setBusy(false)
        }
      }
      // 从插件市场装好：dsh 加载插件时已经在后台开始装了（plugin/index.js 的 autoSetup）。打开页面时：
      //   后台还在装 → 接着显示进度；装完了 → 成功就加载、失败就显示原因（按钮重试）；
      //   用户卸载过 → 不自动装；都没有 → 页面自己开始装（每个浏览器会话只自动一次，失败不循环）。
      // 「服务没在运行」的修复不自动（可能正在更新）。
      useEffect(() => {
        if (!notInstalled) return
        let stop = false
        ;(async () => {
          const p = await setupCall({ poll: true }).catch(() => ({}))
          if (stop) return
          if (p.local && p.running) return void run()
          if (p.local && p.code !== null && p.code !== undefined && p.action === 'setup') {
            if (p.code === 0) return void onDone()
            setRes(p)
            return
          }
          if (p.uninstalled) return
          const KEY = 'dsh-model.autoSetup'
          try { if (window.sessionStorage.getItem(KEY)) return; window.sessionStorage.setItem(KEY, '1') } catch { /* 存不了也照样装一次 */ }
          void run()
        })()
        return () => { stop = true }
      }, [])
      const cmds = notInstalled ? ['npm install -g dsh-model', 'dsh-model setup'] : ['dsh-model repair']
      // setup 什么缺了补什么（卸载到一半、服务被删了也能救回来），比 repair 稳
      const vpsCmds = notInstalled ? ['sudo npm install -g dsh-model', 'sudo dsh-model setup'] : ['sudo dsh-model setup']
      const cmdBlock = (list) => h('div', { style: { ...S.card, padding: '8px 12px', marginTop: 8 } }, list.map((c) => h('div', { key: c, style: { ...S.line, minHeight: 30 } }, h('code', { style: { ...S.mono, ...S.grow } }, c), h(CopyButton, { get: c }))))
      return h('div', { style: { color: C.text, maxWidth: 820 } },
        h('div', { style: S.section },
          h('div', { style: S.h }, notInstalled ? L('还差一步：在这台机器上装好 dsh-model', 'One more step: set up dsh-model on this machine') : L('dsh-model 的服务没在运行', 'The dsh-model service is not running')),
          h('p', { style: S.note }, notInstalled
            ? L('这个页面只是管理界面；模型由 dsh-model 在本机运行的服务提供（统一端点、WorkBuddy bridge、登录与用量）。第一次打开会自动安装（约 1 分钟，不用联 GitHub），装好后来源、key 和模型都在这里管理。', 'This page is only the control panel; models are served by dsh-model\'s local service (the unified endpoint, WorkBuddy bridge, sign-ins and usage). It sets itself up the first time you open it (about a minute, no GitHub needed); then manage sources, keys and models here.')
            : L('可能是电脑重启后服务没起来，或者刚升级。修复会按记录重新注册并启动服务。', 'The service may not have started after a reboot, or was just upgraded. Repair re-registers and starts it from the saved records.')),
          res?.vps ? h('div', null,
            h('p', { style: { ...S.note, color: C.text } }, L('这是 dsh-vps 服务器：这一步要 root 权限，而这台机器上还没有 dsh-model 的管理员服务。请在服务器终端里执行一次（之后页面上的按钮就能用）：', 'This is a dsh-vps server: this needs root, and dsh-model\'s admin service is not on this machine yet. Run this once in a server terminal (the page buttons work afterwards):')),
            cmdBlock(vpsCmds),
            h('p', { style: { ...S.note, marginTop: 8 } }, L('装好后刷新本页。', 'Reload this page when done.'))) : h('div', null,
            h('div', { style: S.line },
              h('button', { type: 'button', style: S.btnPrimary, disabled: busy, onClick: run }, busy ? (notInstalled ? L('安装中…（约 1 分钟）', 'Setting up… (about a minute)') : L('修复中…', 'Repairing…')) : (notInstalled ? L('一键安装', 'Set up now') : L('修复', 'Repair'))),
              h('button', { type: 'button', style: S.btn, onClick: onDone }, L('重新检测', 'Check again'))),
            h('p', { style: { ...S.note, marginTop: 10 } }, L('也可以在终端里执行：', 'Or run in a terminal:')),
            cmdBlock(cmds)),
          res && !res.vps ? h('div', { style: { marginTop: 12 } },
            h('div', { style: { fontSize: 12, color: res.code === null ? C.sub : res.code === 0 ? C.ok : C.err, marginBottom: 6 } }, res.code === null ? L('进行中…', 'Working…') : res.code === 0 ? L('完成，正在加载…', 'Done, loading…') : L(`没有完成（退出码 ${res.code}），输出如下：`, `Did not finish (exit code ${res.code}); output:`)),
            h('pre', { style: { ...S.mono, ...S.card, padding: 10, maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', margin: 0 } }, res.output || '')) : null))
    }

    const newer = (a, b) => {
      const pa = String(a || '').split(/[.-]/).map((x) => parseInt(x, 10) || 0)
      const pb = String(b || '').split(/[.-]/).map((x) => parseInt(x, 10) || 0)
      for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0)
      return false
    }

    /** 版本、更新、卸载 */
    function AboutCard({ onJob }) {
      const [info, setInfo] = useState(null)
      const [confirming, setConfirming] = useState(false)
      const [keepAuth, setKeepAuth] = useState(false)
      const [err, setErr] = useState('')
      const [starting, setStarting] = useState(false)
      useEffect(() => {
        let alive = true
        // 服务比页面旧（没有 /self）：也要给出办法，不能整块不显示
        api('GET', '/self').then((r) => alive && setInfo(r), (e) => alive && setInfo({ old: e.code === 'not_found' }))
        return () => { alive = false }
      }, [])
      if (!info) return null
      if (!info.version) {
        const cmd = 'npm install -g dsh-model && dsh-model setup'
        return h('div', { style: S.section },
          h('div', { style: S.h }, L('关于', 'About')),
          h('div', { style: { ...S.card, padding: '12px 14px' } },
            h('div', { style: S.meta }, info.old
              ? L('这台机器上的 dsh-model 服务比这个页面旧，不支持在页面上更新。在终端执行一次（服务器上加 sudo），之后就能在这里更新和卸载：', 'The dsh-model service on this machine is older than this page and cannot update from here. Run this once in a terminal (with sudo on a server); after that you can update and uninstall here:')
              : L('暂时查不到版本信息。可以在终端执行（服务器上加 sudo）：', 'Version info is unavailable right now. You can run in a terminal (with sudo on a server):')),
            h('div', { style: { ...S.line, minHeight: 30, marginTop: 6 } }, h('code', { style: { ...S.mono, ...S.grow } }, cmd), h(CopyButton, { get: cmd }))))
      }
      const hasUpdate = info.latest && newer(info.latest, info.version)
      const start = async (action) => {
        if (starting) return
        setErr('')
        setStarting(true)
        try {
          await api('POST', `/self/${action}`, action === 'uninstall' ? { keepAuth } : {})
          onJob({ action, from: info.version, target: info.latest })
        } catch (e) {
          // 连不上守护进程多半是它已经开始重启（任务已经在跑）：照样进进度页，等它回来
          if (e.code === 'daemon_unreachable') onJob({ action, from: info.version, target: info.latest })
          else setErr(e.message)
        } finally {
          setStarting(false)
        }
      }
      return h('div', { style: S.section },
        h('div', { style: S.h }, L('关于', 'About')),
        h('div', { style: { ...S.card, padding: '12px 14px' } },
          h('div', { style: S.line },
            h('span', { style: { ...S.label, ...S.grow } }, `dsh-model ${info.version}`,
              // 磁盘上已经是新版、后台还在跑旧的：后台一两分钟内会自己重启（设计 §14.29）
              info.installed ? h('span', { style: { ...S.meta, marginLeft: 8, color: C.warn } }, L(`已装 ${info.installed}，后台正在切换到新版（一两分钟）`, `${info.installed} is installed; the background service is switching to it (a minute or two)`))
                : h('span', { style: { ...S.meta, marginLeft: 8 } }, info.latest ? (hasUpdate ? L(`有新版本 ${info.latest}`, `${info.latest} available`) : L('已是最新', 'Up to date')) : L('查不到最新版本', 'Latest version unknown'))),
            info.canManage && hasUpdate ? h('button', { type: 'button', style: S.btnPrimary, disabled: starting, onClick: () => void start('update') }, starting ? L('正在开始…', 'Starting…') : L(`更新到 ${info.latest}`, `Update to ${info.latest}`)) : null,
            info.canManage ? h('button', { type: 'button', style: { ...S.btn, color: C.err }, onClick: () => setConfirming(true) }, L('卸载', 'Uninstall')) : null),
          !info.canManage ? h('div', { style: { marginTop: 8 } },
            h('div', { style: S.meta }, L('服务器上更新和卸载要 root 权限，请在服务器终端里执行：', 'On the server, update and uninstall need root; run in a server terminal:')),
            [[L('更新', 'Update'), info.commands.update], [L('卸载', 'Uninstall'), info.commands.uninstall]].map(([t, c]) => h('div', { key: c, style: { ...S.line, minHeight: 30 } },
              h('span', { style: { ...S.meta, width: 40 } }, t), h('code', { style: { ...S.mono, ...S.grow } }, c), h(CopyButton, { get: c })))) : null,
          confirming ? h('div', { style: { marginTop: 10, padding: 10, border: `1px solid ${C.err}`, borderRadius: 8 } },
            h('div', { style: { fontSize: 13, color: C.text, lineHeight: 1.7 } }, L('卸载会：关闭对外访问 → 移除这个管理页 → 把 dsh 里的模型配置还原 → 停止并删除引擎与守护进程 → 删除 dsh-model 的数据目录（含各家登录、OpenCode key、WorkBuddy 令牌副本；想留着可以先在上面「导出配置」）。', 'Uninstall will: turn off remote access → remove this page → restore dsh\'s model config → stop and delete the engine and daemon → delete the dsh-model data folder (including sign-ins, the OpenCode key and WorkBuddy token copies).')),
            h('label', { style: { ...S.line, fontSize: 13, marginTop: 6, cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked: keepAuth, onChange: (e) => setKeepAuth(e.target.checked) }),
              L('先把各家登录凭据备份到数据目录旁边（以后重装可以拷回来）', 'Back up provider sign-ins next to the data folder first (to reuse after reinstalling)')),
            h('div', { style: { ...S.line, marginTop: 8 } },
              h('button', { type: 'button', style: { ...S.btnPrimary, background: C.err }, disabled: starting, onClick: () => void start('uninstall') }, starting ? L('正在开始…', 'Starting…') : L('确认卸载', 'Uninstall')),
              h('button', { type: 'button', style: S.btn, onClick: () => setConfirming(false) }, L('取消', 'Cancel')))) : null,
          err ? h('div', { style: { fontSize: 12, color: C.err, marginTop: 6 } }, err) : null))
    }

    /** 调宿主的其他接口（/api-dsh-model/setup、/backup）：令牌过期悄悄换一次 */
    async function hostPost(path, body, retried) {
      const r = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-dsh-model-token': token },
        body: JSON.stringify(body),
      })
      const j = await r.json().catch(() => ({}))
      if (r.status === 403 && !retried && j?.error?.code === 'refused') { await refreshToken(); return hostPost(path, body, true) }
      if (!r.ok || j?.error) throw new Error(j?.error?.message || `HTTP ${r.status}`)
      return j
    }

    /**
     * 数据与备份（设计 §14.58，issue #7）：数据目录跟着 DSH 走；导出 / 导入配置（加密备份文件），重装系统、换电脑后一键恢复
     */
    function DataCard({ host }) {
      const [mode, setMode] = useState('')
      const [pw, setPw] = useState('')
      const [pw2, setPw2] = useState('')
      const [file, setFile] = useState(null)
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const [log, setLog] = useState('')
      const close = () => { if (busy) return; setMode(''); setPw(''); setPw2(''); setFile(null); setMsg(''); setLog('') }
      const lang = isZh() ? 'zh' : 'en'
      const doExport = async () => {
        if (pw.length < 6) return setMsg(L('密码至少 6 位', 'At least 6 characters'))
        if (pw !== pw2) return setMsg(L('两次输入的密码不一样', 'The passwords do not match'))
        setBusy(true)
        setMsg(L('正在导出…', 'Exporting…'))
        try {
          const r = await hostPost('/api-dsh-model/backup', { action: 'export', password: pw, lang })
          const bin = window.atob(r.data)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
          const a = document.createElement('a')
          a.href = url
          a.download = r.name
          document.body.appendChild(a)
          a.click()
          a.remove()
          setTimeout(() => URL.revokeObjectURL(url), 10_000)
          setMsg(L(`已导出 ${r.name}。把它和密码一起存好（比如 U 盘、网盘），导入时要用同一个密码。`, `Exported ${r.name}. Keep it with the password (USB drive, cloud drive); import needs the same password.`))
        } catch (e) {
          setMsg(e.message)
        } finally {
          setBusy(false)
        }
      }
      const doImport = async () => {
        if (!file) return setMsg(L('先选备份文件', 'Choose a backup file first'))
        if (!pw) return setMsg(L('填导出时设的密码', 'Enter the password set when exporting'))
        if (!window.confirm(L('导入会用备份覆盖这台机器上的 dsh-model 设置和登录（这台现在的会先另存一份到 backups 目录），然后重启后台服务。继续？', 'Importing replaces dsh-model settings and sign-ins on this machine with the backup (the current ones are saved to the backups folder first), then restarts the background services. Continue?'))) return
        setBusy(true)
        setMsg('')
        try {
          const buf = new Uint8Array(await file.arrayBuffer())
          let bin = ''
          for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000))
          let j = await hostPost('/api-dsh-model/backup', { action: 'import', password: pw, data: window.btoa(bin), lang })
          while (j.running) {
            setLog(j.output || '')
            await new Promise((r) => setTimeout(r, 1000))
            j = await hostPost('/api-dsh-model/setup', { poll: true })
          }
          setLog(j.output || '')
          setMsg(j.code === 0 ? L('导入完成。', 'Import complete.') : L('导入没有完成，看上面的输出。', 'Import did not finish; see the output above.'))
        } catch (e) {
          setMsg(e.message)
        } finally {
          setBusy(false)
        }
      }
      return h('div', { style: S.section },
        h('div', { style: S.h }, L('数据与备份', 'Data & backup')),
        h('p', { style: S.note }, L('dsh-model 的数据跟着 DSH 走，放在 DSH 的数据目录里；便携版 DSH 整个拷走，数据也一起带走。重装系统或换电脑前，导出一份配置备份，装好后导入就能恢复。', 'dsh-model keeps its data inside DSH\'s data folder, so copying a portable DSH takes it along. Before reinstalling the system or moving to another computer, export a settings backup and import it afterwards.')),
        h('div', { style: { ...S.card, padding: '12px 14px' } },
          host && host.home ? h('div', { style: { ...S.line, alignItems: 'flex-start' } },
            h('span', { style: { ...S.meta, width: 64, flex: 'none', lineHeight: '20px' } }, L('数据目录', 'Data folder')),
            h('span', { style: S.grow },
              h('code', { style: { ...S.mono, wordBreak: 'break-all' } }, host.home),
              host.homeTarget ? h('div', { style: { ...S.meta, color: C.warn, marginTop: 2 } }, L(`还在老位置，后台会自动搬到 ${host.homeTarget}`, `Still in the old place; it is moved to ${host.homeTarget} in the background`)) : null),
            h(CopyButton, { get: host.home })) : null,
          h('div', { style: { ...S.line, marginTop: host && host.home ? 8 : 0 } },
            h('span', { style: { ...S.meta, ...S.grow } }, L('备份包含各家登录、API key、访问 key、签到账号和各项设置，整份用你设的密码加密。', 'The backup holds sign-ins, API keys, access keys, check-in accounts and settings, all encrypted with a password you set.')),
            h('button', { type: 'button', style: S.btn, onClick: () => setMode('export') }, L('导出配置', 'Export settings')),
            h('button', { type: 'button', style: S.btn, onClick: () => setMode('import') }, L('导入配置', 'Import settings')))),
        mode === 'export' ? h(Modal, { title: L('导出配置', 'Export settings'), onClose: close },
          h('p', { style: S.note }, L('设一个密码（至少 6 位）。备份里有你的登录凭据，没有密码打不开；忘了密码就只能重新登录。', 'Set a password (6+ characters). The backup contains your sign-ins and cannot be opened without it; a forgotten password means signing in again.')),
          h('div', { style: { display: 'grid', gap: 8 } },
            h('input', { type: 'password', style: S.input, placeholder: L('密码', 'Password'), value: pw, onChange: (e) => setPw(e.target.value), 'aria-label': L('密码', 'Password') }),
            h('input', { type: 'password', style: S.input, placeholder: L('再输一次', 'Again'), value: pw2, onChange: (e) => setPw2(e.target.value), 'aria-label': L('再输一次', 'Again') })),
          h('div', { style: { ...S.line, marginTop: 10 } }, h('span', { style: S.grow }),
            h('button', { type: 'button', style: S.btnPrimary, disabled: busy, onClick: () => void doExport() }, busy ? L('导出中…', 'Exporting…') : L('导出并下载', 'Export and download'))),
          msg ? h('div', { style: { ...S.meta, marginTop: 8 } }, msg) : null) : null,
        mode === 'import' ? h(Modal, { title: L('导入配置', 'Import settings'), onClose: close },
          h('p', { style: S.note }, L('选之前导出的备份文件（.dshm-backup），填导出时设的密码。这台机器的端口、对外访问等本机设置保持不变。', 'Choose a backup file exported earlier (.dshm-backup) and enter its password. This machine\'s port, remote access and other local settings stay as they are.')),
          h('div', { style: { display: 'grid', gap: 8 } },
            h('input', { type: 'file', accept: '.dshm-backup', disabled: busy, onChange: (e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null), style: { fontSize: 12, color: C.text }, 'aria-label': L('备份文件', 'Backup file') }),
            h('input', { type: 'password', style: S.input, placeholder: L('密码', 'Password'), value: pw, disabled: busy, onChange: (e) => setPw(e.target.value), 'aria-label': L('密码', 'Password') })),
          h('div', { style: { ...S.line, marginTop: 10 } }, h('span', { style: S.grow }),
            h('button', { type: 'button', style: S.btnPrimary, disabled: busy, onClick: () => void doImport() }, busy ? L('导入中…', 'Importing…') : L('导入', 'Import'))),
          log ? h('pre', { style: { ...S.mono, ...S.card, padding: 10, maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap', margin: '10px 0 0' } }, log) : null,
          msg ? h('div', { style: { ...S.meta, marginTop: 8 } }, msg) : null) : null)
    }

    // —— 本插件作者的其他作品（写法照 dsh-pick 的「作者的其他作品」）：页面最下面一行，点开是卡片 ——
    // 只是介绍：链接到 GitHub / npm，不请求任何接口；装插件请用 dsh 的插件市场
    const OUR_WORKS = [
      { n: 'dsh-pick', d: L('插件选型助手：几个插件市场和 npm 的 3 万多个插件合成一个榜，去噪排名、AI 精选、一键安装', 'Plugin picker: 30k+ plugins from the markets and npm in one ranked list, AI picks, one-click install') },
      { n: 'dsh-vps-manager', d: L('在 DSH 里通过 SSH 管理 VPS：不花 token 的命令、对话里的终端、按风险分级确认的 AI 工具', 'Manage your VPS over SSH in DSH: zero-token commands, an in-chat terminal, risk-tiered AI tools') },
      { n: 'dsh-vps', d: L('把 DSH 部署到自己的 VPS：登录网关、自动 HTTPS、systemd 守护、一键升级', 'Ship DSH to your own VPS: login gateway, automatic HTTPS, systemd supervision, one-click upgrades') },
      { n: 'dsh-her', d: L('DSH 桌面女友：住在桌面上、壁纸里或网页里，语音聊天，会先开口，记得你', 'A desktop companion: lives on your desktop or wallpaper, talks by voice, speaks first, remembers you') },
      { n: 'dsh-mishu', d: L('开发者秘书：统一整理 GitHub、邮件、网页关注、提醒和随手记', 'A secretary for developers: GitHub, email, watched pages, reminders and notes in one place') },
      { n: 'dsh-tingdong', d: L('听懂：把英文有声书或文档变成听力课，带字幕和中文配音', 'Turn English audiobooks or documents into listening lessons with subtitles and Chinese voice-over') },
      { n: 'dsh-audiobook', d: L('搜书听：搜书、听书、转 MP3 下载、语音记心得', 'Search books, listen, download MP3 with subtitles, voice-note your thoughts') },
      { n: 'dsh-checkin-all', d: L('每日自动签到领积分：十几个 AI 服务，凭据从本机 App 自动读，零配置', 'Daily auto check-in for a dozen AI services, credentials read from local apps, zero setup') },
    ]
    const GH_ICON = h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, fill: 'currentColor', 'aria-hidden': 'true' }, h('path', { d: 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.4 7.4 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A7.99 7.99 0 0 0 16 8c0-4.42-3.58-8-8-8z' }))
    const NPM_ICON = h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': 'true' }, h('path', { fill: '#cb3837', d: 'M0 0h16v16H0z' }), h('path', { fill: '#fff', d: 'M3 3h10v10h-2.5V5.5H8V13H3z' }))
    function OurWorks() {
      const [open, setOpen] = useState(false)
      const accent = C.accent
      const link = (href, label, icon) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', title: `${label}：${href}`, 'aria-label': label,
        style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: 6, color: C.sub, textDecoration: 'none' } }, icon)
      return h('div', { style: { margin: '0 0 16px', border: `1px solid color-mix(in srgb, ${accent} 35%, ${C.border})`, borderRadius: 12, background: `color-mix(in srgb, ${accent} 7%, transparent)`, overflow: 'hidden' } },
        h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open),
          style: { appearance: 'none', width: '100%', display: 'flex', alignItems: 'center', gap: 8, border: 0, background: 'transparent', color: accent, fontFamily: 'inherit', fontSize: 13.5, fontWeight: 650, padding: '12px 16px', cursor: 'pointer', textAlign: 'left' } },
          h('span', null, L('✦ 本插件作者的其他作品', '✦ More plugins by the author of dsh-model')),
          h('span', { style: { fontSize: 11.5, fontWeight: 500, color: C.faint } }, L(`${OUR_WORKS.length} 个`, `${OUR_WORKS.length}`)),
          h('span', { 'aria-hidden': 'true', style: { marginLeft: 'auto', transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'none' } }, '▾')),
        open ? h('div', { style: { padding: '0 16px 12px' } },
          OUR_WORKS.map((w) => h('div', { key: w.n, style: { padding: '9px 0', borderTop: `1px solid ${C.border}` } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
              h('span', { style: { fontWeight: 650, color: C.text, fontSize: 13 } }, w.n),
              h('span', { style: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', flex: 'none' } },
                link(`https://github.com/AIcivilization/${w.n}`, 'GitHub', GH_ICON),
                link(`https://www.npmjs.com/package/${w.n}`, 'npm', NPM_ICON))),
            h('div', { title: w.d, style: { fontSize: 12, color: C.sub, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, w.d))),
          h('p', { style: { margin: '8px 0 0', fontSize: 11.5, lineHeight: 1.6, color: C.faint } }, L('这些是 dsh-model 作者自己做的插件，放在这里只是介绍；在 dsh 的插件市场里搜名字就能装。', 'These are other plugins by the author of dsh-model, listed here as an introduction; search their names in the dsh plugin market to install.'))) : null)
    }

    /** 更新 / 卸载进行中：守护进程会重启或消失，期间不显示别的 */
    function SelfProgress({ job, onDone }) {
      const [state, setState] = useState({ phase: 'running', log: '' })
      useEffect(() => {
        let stop = false
        const tick = async () => {
          if (stop) return
          try {
            const r = await api('GET', '/self')
            if (r.job?.log) setState((s) => ({ ...s, log: r.job.log }))
            if (job.action === 'update' && r.version !== job.from) { setState({ phase: 'done', log: r.job?.log || '' }); return }
          } catch (e) {
            if (job.action === 'uninstall' && e.code === 'daemon_not_configured') { setState((s) => ({ ...s, phase: 'done' })); return }
          }
          setTimeout(tick, 2000)
        }
        const t = setTimeout(tick, 2000)
        return () => { stop = true; clearTimeout(t) }
      }, [])
      const upd = job.action === 'update'
      const title = state.phase === 'done'
        ? (upd ? L('更新完成', 'Update complete') : L('已卸载', 'Uninstalled'))
        : (upd ? L(`正在更新到 ${job.target}…（服务会重启一下）`, `Updating to ${job.target}… (the service restarts briefly)`) : L('正在卸载…', 'Uninstalling…'))
      return h('div', { style: { color: C.text, maxWidth: 820 } },
        h('div', { style: S.section },
          h('div', { style: S.h }, title),
          state.phase === 'done' ? h('p', { style: { ...S.note, color: C.text } }, upd
            ? L('完全退出 dsh 再打开一次，管理页的新代码才会生效。', 'Quit dsh completely and open it again so the management page loads the new code.')
            : L('dsh 里的 dsh-model 模型已移除。完全退出 dsh 再打开，这一页就会消失。日志在主目录的 dsh-model-uninstall.log。', 'dsh-model\'s models are gone from dsh. Quit dsh completely and reopen it and this page disappears. The log is ~/dsh-model-uninstall.log.')) : null,
          state.log ? h('pre', { style: { ...S.mono, ...S.card, padding: 10, maxHeight: 300, overflow: 'auto', whiteSpace: 'pre-wrap', margin: 0 } }, state.log) : null,
          state.phase === 'done' && upd ? h('button', { type: 'button', style: { ...S.btn, marginTop: 10 }, onClick: onDone }, L('返回', 'Back')) : null))
    }

    /** 调宿主自己的接口（不经守护进程）：/api-dsh-model/host */
    async function hostCall(body, retried) {
      const r = await fetch('/api-dsh-model/host', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-dsh-model-token': token },
        body: JSON.stringify(body),
      })
      const j = await r.json().catch(() => ({}))
      if (r.status === 403 && !retried && j?.error?.code === 'refused') {
        await refreshToken()
        return hostCall(body, true)
      }
      if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`)
      return j
    }

    /** 插件已更新、但 dsh 还在跑旧代码：顶部提示，VPS 上可一键重启 */
    function RestartBanner({ host }) {
      const [state, setState] = useState('')
      if (!host || !host.installed || !host.running || host.installed === host.running) return null
      const restart = async () => {
        if (!window.confirm(L('重启 dsh？正在进行的对话会中断，大约十几秒后自动恢复。', 'Restart dsh? Ongoing conversations are interrupted; it comes back in about ten seconds.'))) return
        setState('restarting')
        try {
          await hostCall({ action: 'restart' })
        } catch (e) {
          setState(e.message)
          return
        }
        // 等它停下再起来：先连不上，再连得上，就刷新页面
        let wasDown = false
        for (let i = 0; i < 120; i++) {
          await new Promise((r) => setTimeout(r, 1000))
          const up = await fetch('/', { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.ok || r.status === 401 || r.status === 302, () => false)
          if (!up) wasDown = true
          else if (wasDown) { window.location.reload(); return }
        }
        window.location.reload()
      }
      return h('div', { style: { ...S.card, padding: '10px 14px', marginBottom: 16, borderColor: C.warn } },
        h('div', { style: S.line },
          h('span', { style: { ...S.grow, fontSize: 13, color: C.text } },
            L(`dsh-model 已更新到 ${host.installed}，但 dsh 还在运行 ${host.running} 的代码，重启 dsh 后生效。`, `dsh-model was updated to ${host.installed}, but dsh is still running ${host.running}; restart dsh to apply it.`),
            host.restart === 'desktop' ? h('span', { style: { color: C.sub } }, L('请完全退出 dsh（Windows 上连同右下角托盘的图标）再打开。', ' Quit dsh completely (on Windows, the tray icon too) and open it again.')) : null,
            host.restart === 'manual' ? h('span', { style: { color: C.sub } }, L('请重启 dsh。', ' Please restart dsh.')) : null),
          host.restart === 'vps' ? h('button', { type: 'button', style: S.btnPrimary, disabled: state === 'restarting', onClick: () => void restart() }, state === 'restarting' ? L('正在重启…', 'Restarting…') : L('重启 dsh', 'Restart dsh')) : null),
        state && state !== 'restarting' ? h('div', { style: { fontSize: 12, color: C.err, marginTop: 6 } }, state) : null)
    }

    /** 后台服务比插件旧（设计 §14.31）：宿主端在自动升级；升不上去给命令 */
    function DaemonBanner({ host }) {
      if (!host || !host.daemonUpgrade || !host.daemon) return null
      const stuck = host.daemonUpgrade === 'stuck'
      return h('div', { style: { ...S.card, padding: '10px 14px', marginBottom: 16, borderColor: stuck ? C.err : C.warn } },
        h('div', { style: { fontSize: 13, color: C.text, lineHeight: 1.7 } },
          stuck
            ? L(`后台服务还是 ${host.daemon}，比插件（${host.running}）旧，自动更新没成功。「免费额度」等新功能要等它更新后才有。请在服务器终端执行：`, `The background service is still ${host.daemon}, older than the plugin (${host.running}), and the automatic update did not work. New features such as "Free quota" need it updated. Run this in a terminal on the server:`)
            : L(`后台服务是 ${host.daemon}，比插件（${host.running}）旧，正在自动更新到新版（一两分钟）。好了「免费额度」等新功能会自己出现，不用做什么。`, `The background service is ${host.daemon}, older than the plugin (${host.running}); it is updating itself (a minute or two). New features such as "Free quota" appear by themselves when it is done.`)),
        stuck && host.upgradeCommand ? h('div', { style: { ...S.line, marginTop: 6 } },
          h('code', { style: { ...S.mono, ...S.grow } }, host.upgradeCommand),
          h(CopyButton, { get: host.upgradeCommand, label: L('复制', 'Copy') })) : null)
    }

    // —— 额度提醒（dsh 任何页面的右下角）——
    /** 额度快用完的来源：积分剩 10% 以下，或某个窗口用了 90% 以上 */
    function lowQuota(list) {
      const out = []
      for (const u of list || []) {
        if (u.error || u.noAccess) continue
        const label = u.label || u.source
        const c = u.credits
        if (c && !c.unlimited && c.total > 0 && c.remaining / c.total <= 0.1) {
          const pct = Math.max(0, Math.round((c.remaining / c.total) * 100))
          out.push({ key: `${u.source}:credits:${pct <= 0 ? 0 : 10}`, text: L(`${label} 积分只剩 ${pct}%（${c.remaining.toLocaleString()} / ${c.total.toLocaleString()}）`, `${label} credits are down to ${pct}% (${c.remaining.toLocaleString()} / ${c.total.toLocaleString()})`) })
        }
        for (const w of u.windows || []) {
          if (w.usedPercent != null && w.usedPercent >= 90) {
            out.push({ key: `${u.source}:${w.id}:${w.usedPercent >= 100 ? 100 : 90}`, text: L(`${label} 的 ${w.label} 额度已用 ${Math.round(w.usedPercent)}%${w.resetAt ? `，${until(w.resetAt)}` : ''}`, `${label} ${w.label} quota is ${Math.round(w.usedPercent)}% used${w.resetAt ? `, ${until(w.resetAt)}` : ''}`) })
          }
        }
      }
      return out
    }
    const DISMISS_KEY = 'dsh-model.quotaDismissed'
    const readDismissed = () => {
      try { return JSON.parse(window.localStorage.getItem(DISMISS_KEY) || '{}') } catch { return {} }
    }
    function QuotaNotice() {
      const [alerts, setAlerts] = useState([])
      const [dismissed, setDismissed] = useState(readDismissed)
      useEffect(() => {
        let stop = false
        const tick = () => api('GET', '/usage').then((u) => { if (!stop) setAlerts(lowQuota(u)) }, () => {})
        void tick()
        const t = setInterval(tick, 5 * 60 * 1000)
        return () => { stop = true; clearInterval(t) }
      }, [])
      const now = Date.now()
      const shown = alerts.filter((a) => !(dismissed[a.key] && now - dismissed[a.key] < 24 * 60 * 60 * 1000))
      if (!shown.length) return null
      const dismiss = () => {
        const next = { ...dismissed }
        for (const a of shown) next[a.key] = Date.now()
        setDismissed(next)
        try { window.localStorage.setItem(DISMISS_KEY, JSON.stringify(next)) } catch { /* 无痕模式：只在本次生效 */ }
      }
      return h('div', { role: 'status', style: { position: 'fixed', right: 16, bottom: 16, zIndex: 900, maxWidth: 360, background: C.base, color: C.text, border: `1px solid ${C.warn}`, borderRadius: 10, padding: '10px 12px', boxShadow: 'var(--dsw-elevation-soft, 0 8px 30px rgba(0,0,0,.2))', fontSize: 13 } },
        h('div', { style: { fontWeight: 600, marginBottom: 4, color: C.warn } }, L('dsh-model：额度快用完了', 'dsh-model: quota running low')),
        shown.map((a) => h('div', { key: a.key, style: { lineHeight: 1.6 } }, a.text)),
        h('div', { style: { ...S.line, marginTop: 6, justifyContent: 'flex-end' } }, h('button', { type: 'button', style: S.btn, onClick: dismiss }, L('知道了', 'Got it'))))
    }

    // —— 每日签到 ——
    const CHECKIN_TEXT = (r) => (r.state === 'signed' ? L(`成功${r.credit ? ` +${r.credit} 积分` : ''}`, `done${r.credit ? ` +${r.credit} credits` : ''}`) : r.state === 'already' ? L('今天已签过', 'already today') : r.state === 'none' ? L(`今天没有签到活动${r.message ? `（${r.message}）` : ''}`, `no check-in offered today${r.message ? ` (${r.message})` : ''}`) : r.state === 'waiting' ? L(`活动北京时间 ${r.message || ''} 开放，到点自动签`, `opens at ${r.message || ''} Beijing time; checked in automatically then`) : L(`失败：${r.message || ''}`, `failed: ${r.message || ''}`))

    function QoderDialog({ onDone, onClose, another }) {
      const [pat, setPat] = useState('')
      const [name, setName] = useState('')
      const [region, setRegion] = useState('cn')
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const save = async () => {
        setBusy(true)
        setMsg(L('正在验证这个令牌并签到…', 'Checking the token and checking in…'))
        try { await api('POST', '/checkin/qoder', { pat: pat.trim(), region, ...(name.trim() ? { name: name.trim() } : {}) }); onDone() } catch (e) { setMsg(e.message); setBusy(false) }
      }
      return h(Modal, { title: another ? L('再加一个 Qoder 账号', 'Add another Qoder account') : L('添加 Qoder 签到', 'Add Qoder check-in'), onClose },
        h('p', { style: S.note },
          L('登录 Qoder 网站，在「设置 → API 令牌」（有的版本叫「账号 → 集成」）里点「创建令牌」，复制生成的个人访问令牌（以 pt- 开头，只显示一次），粘贴到这里。只用来每天领签到积分，保存在本机。', 'Sign in on the Qoder website, open Settings → API Tokens (Account → Integrations in some versions), click Create token, then paste the personal access token here (it starts with pt- and is shown only once). It is only used to claim the daily credits, and stays on this machine.'),
          h('a', { href: region === 'cn' ? 'https://qoder.com.cn/account/integrations' : 'https://qoder.com/account/integrations', target: '_blank', rel: 'noopener noreferrer', style: { color: C.accent, marginLeft: 6 } }, region === 'cn' ? L('去 Qoder 国内版创建 ↗', 'Create on Qoder China ↗') : L('去 Qoder 国际版创建 ↗', 'Create on Qoder ↗'))),
        h('div', { style: { ...S.line, marginBottom: 8 } },
          ['cn', 'intl'].map((r) => h('label', { key: r, style: { ...S.meta, display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' } },
            h('input', { type: 'radio', name: 'qoder-region', checked: region === r, onChange: () => setRegion(r) }), r === 'cn' ? L('国内版', 'China') : L('国际版', 'International')))),
        another ? h('div', { style: { ...S.line, marginBottom: 8 } },
          h('input', { style: { ...S.input, ...S.grow }, maxLength: 20, placeholder: L('给这个账号起个名字，如：小号', 'A name for this account, e.g. Second'), value: name, onChange: (e) => setName(e.target.value), 'aria-label': L('账号名字', 'Account name') })) : null,
        h('div', { style: S.line },
          h('input', { type: 'password', style: { ...S.input, ...S.grow }, placeholder: L('个人访问令牌', 'Personal access token'), value: pat, onChange: (e) => setPat(e.target.value) }),
          h('button', { type: 'button', style: S.btnPrimary, disabled: busy || !pat.trim(), onClick: () => void save() }, L('保存', 'Save'))),
        msg ? h('div', { style: { ...S.meta, marginTop: 8 } }, msg) : null)
    }

    /** 从本机读豆包登录的结果说成一句话 */
    const scanText = (r) => [
      r.added.length ? L(`已添加：${r.added.join('、')}`, `Added: ${r.added.join(', ')}`) : '',
      ...r.skipped.map((x) => `${x.label}：${x.reason}`),
    ].filter(Boolean).join('；')

    /** 添加豆包签到：优先从本机已登录的豆包电脑版 / 浏览器自动读；读不了再手动粘贴 Cookie */
    function DoubaoDialog({ onDone, onClose, another, found, localRead }) {
      const [cookie, setCookie] = useState('')
      const [name, setName] = useState('')
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const [manual, setManual] = useState(false)
      const scan = async () => {
        setBusy(true)
        setMsg(localRead === 'mac' ? L('正在读取…macOS 会弹窗问是否允许读取钥匙串，请点「允许」（点「始终允许」以后就不再问）', 'Reading… macOS will ask to allow keychain access: click Allow (Always Allow skips the question next time)') : L('正在读取…', 'Reading…'))
        try {
          const r = await api('POST', '/checkin/doubao/scan')
          if (r.added.length) { onDone(r.status, scanText(r)); return }
          setMsg(scanText(r) || L('没读到能用的豆包登录', 'No usable Doubao sign-in found'))
        } catch (e) { setMsg(e.message) }
        setBusy(false)
      }
      const save = async () => {
        setBusy(true)
        setMsg(L('正在用这份 Cookie 查签到任务并签到…', 'Checking this cookie and checking in…'))
        try { await api('POST', '/checkin/doubao', { cookie: cookie.trim(), ...(name.trim() ? { name: name.trim() } : {}) }); onDone() } catch (e) { setMsg(e.message); setBusy(false) }
      }
      const step = (n, text) => h('div', { style: { ...S.meta, lineHeight: 1.7 } }, `${n}. `, text)
      const canScan = Boolean(localRead)
      return h(Modal, { title: another ? L('再加一个豆包账号', 'Add another Doubao account') : L('添加豆包签到（实验）', 'Add Doubao check-in (experimental)'), onClose },
        h('p', { style: S.note }, L('豆包「天天领额度」每天送体验额度，只有个人账号能领（飞书企业账号不行）。', 'Doubao gives daily credits to personal accounts (not Feishu enterprise accounts).')),
        canScan ? h('div', { style: { ...S.card, padding: '10px 12px', marginBottom: 10 } },
          h('div', { style: { ...S.meta, marginBottom: 6 } }, found && found.length
            ? L(`这台电脑上 ${found.join('、')} 登录着豆包，直接读它的登录就行：`, `Doubao is signed in here (${found.join(', ')}); just read that sign-in:`)
            : L('在豆包电脑版、Chrome、Edge 或 Brave 里登录过 doubao.com 的话，直接读它的登录：', 'If you are signed in to doubao.com in the Doubao app, Chrome, Edge or Brave, read that sign-in:')),
          h('button', { type: 'button', style: S.btnPrimary, disabled: busy, onClick: () => void scan() }, busy ? L('读取中…', 'Reading…') : L('从本机自动读取', 'Read from this computer')),
          msg && !manual ? h('div', { style: { fontSize: 12, color: busy ? C.sub : C.warn, marginTop: 8, lineHeight: 1.6 } }, msg) : null,
          h('div', { style: { ...S.meta, marginTop: 6, color: C.faint } }, L('只读 doubao.com 的登录，保存在本机；豆包里退出登录或过期后，再点一次就会换成新的。', 'Only the doubao.com sign-in is read, and it stays on this machine; after it expires, click again to replace it.'))) : null,
        canScan && !manual ? h('button', { type: 'button', style: { ...S.btn, padding: '2px 8px', fontSize: 12 }, onClick: () => setManual(true) }, L('▸ 手动粘贴 Cookie', '▸ Paste the cookie by hand')) : null,
        !canScan || manual ? h('div', null,
        h('p', { style: S.note }, L('手动：从浏览器复制一次登录 Cookie：', 'By hand: copy the sign-in cookie from the browser once:')),
        step(1, h('span', null, L('用电脑浏览器打开 ', 'Open '), h('a', { href: 'https://www.doubao.com/', target: '_blank', rel: 'noopener noreferrer', style: { color: C.accent } }, 'doubao.com ↗'), L(' 并登录', ' in a desktop browser and sign in'))),
        step(2, L('按 F12 打开开发者工具，切到「网络 / Network」，刷新一下页面', 'Press F12, open the Network tab, and reload the page')),
        step(3, L('点列表里任意一条 doubao.com 的请求，在「请求标头 / Request Headers」里找到 Cookie 那一行，右键复制它的值', 'Click any doubao.com request, find Cookie under Request Headers, and copy its value')),
        h('div', { style: { fontSize: 12, color: C.warn, margin: '8px 0' } }, L('Cookie 等于你的登录：只粘在这里（保存在本机），不要发给别人。', 'The cookie is your sign-in: paste it only here (it stays on this machine) and never share it.')),
        another ? h('div', { style: { ...S.line, marginBottom: 8 } },
          h('input', { style: { ...S.input, ...S.grow }, maxLength: 20, placeholder: L('给这个账号起个名字，如：小号', 'A name for this account, e.g. Second'), value: name, onChange: (e) => setName(e.target.value), 'aria-label': L('账号名字', 'Account name') })) : null,
        h('div', { style: S.line },
          h('input', { type: 'password', style: { ...S.input, ...S.grow }, placeholder: L('粘贴 Cookie', 'Paste the cookie'), value: cookie, onChange: (e) => setCookie(e.target.value), 'aria-label': 'Cookie' }),
          h('button', { type: 'button', style: S.btnPrimary, disabled: busy || !cookie.trim(), onClick: () => void save() }, L('保存', 'Save'))),
        msg ? h('div', { style: { ...S.meta, marginTop: 8 } }, msg) : null) : null)
    }

    /** 手动填签到凭据（多账号）：灵犀、DuMate、AStudio、CodeArts，以及自定义签到服务（设计 §14.30） */
    function ManualDialog({ kind: initial, relogin = false, onDone, onClose }) {
      const [kinds, setKinds] = useState(null)
      const [kind, setKind] = useState(initial || '')
      const [vals, setVals] = useState({})
      const [name, setName] = useState('')
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      useEffect(() => { api('GET', '/checkin/manual').then((k) => { setKinds(k); if (!initial && k[0]) setKind(k[0].id) }, (e) => setMsg(e.code === 'not_found' ? L('后台服务是旧版，点「关于 → 更新」后可用', 'The background service is older; update it under About') : e.message)) }, [])
      const k = kinds && kinds.find((x) => x.id === kind)
      // 逐账号签到时只更新失败的账号。按服务汇总时仍只替换唯一的账号。
      const replaceId = relogin && k && kind === initial
        ? relogin.accountId || (k.accounts.length === 1 ? k.accounts[0].id : '')
        : ''
      const save = async () => {
        setBusy(true)
        setMsg(L('正在保存并签一次…', 'Saving and checking in once…'))
        try { onDone(await api('POST', `/checkin/manual/${encodeURIComponent(kind)}`, { fields: vals, ...(name.trim() ? { name: name.trim() } : {}), ...(replaceId ? { id: replaceId } : {}) })) } catch (e) { setMsg(e.message); setBusy(false) }
      }
      return h(Modal, { title: L('手动填签到凭据', 'Paste check-in credentials'), onClose },
        h('p', { style: S.note }, L('填了凭据就不依赖本机的 App，VPS 上也能签；同一家可以加几个账号。凭据只存在这台机器上（secrets.json，仅本人可读）。', 'With credentials pasted, the app does not need to be on this machine, so a VPS can check in too; you can add several accounts per service. Credentials stay on this machine (secrets.json, readable only by you).')),
        !kinds ? h('div', { style: S.meta }, msg || L('读取中…', 'Loading…')) : h('div', null,
          h('div', { style: { ...S.line, marginBottom: 8 } },
            h('span', { style: S.meta }, L('服务', 'Service')),
            h('select', { style: { ...S.input, ...S.grow }, value: kind, onChange: (e) => { setKind(e.target.value); setVals({}) }, 'aria-label': L('服务', 'Service') },
              kinds.map((x) => h('option', { key: x.id, value: x.id }, `${x.label}${x.accounts.length ? L(`（已有 ${x.accounts.length} 个）`, ` (${x.accounts.length} added)`) : ''}`)))),
          k ? h('div', null,
            h('div', { style: { ...S.meta, lineHeight: 1.7, marginBottom: 8 } }, k.how),
            k.fields.map((f) => h('div', { key: f.key, style: { ...S.line, marginBottom: 6 } },
              h('span', { style: { ...S.meta, minWidth: 120 } }, f.label, f.optional ? L('（可选）', ' (optional)') : ''),
              f.options ? h('select', { style: { ...S.input, ...S.grow }, value: vals[f.key] || '', onChange: (e) => setVals({ ...vals, [f.key]: e.target.value }), 'aria-label': f.label },
                h('option', { value: '', disabled: true }, L('请选择', 'Select…')),
                f.options.map((opt) => h('option', { key: opt.value, value: opt.value }, opt.label)))
                : h('input', { type: 'password', style: { ...S.input, ...S.grow }, value: vals[f.key] || '', onChange: (e) => setVals({ ...vals, [f.key]: e.target.value }), 'aria-label': f.label }))),
            h('div', { style: { ...S.line, marginBottom: 8 } },
              h('input', { style: { ...S.input, ...S.grow }, maxLength: 24, placeholder: L('给这个账号起个名字（可选），如：小号', 'A name for this account (optional), e.g. Second'), value: name, onChange: (e) => setName(e.target.value), 'aria-label': L('账号名字', 'Account name') }),
              h('button', { type: 'button', style: S.btnPrimary, disabled: busy || k.fields.some((f) => !f.optional && !(vals[f.key] || '').trim()), onClick: () => void save() }, L('保存', 'Save')))) : null,
          msg ? h('div', { style: { ...S.meta, marginTop: 4 } }, msg) : null))
    }

    /** 自定义签到服务：把提示词发给 dsh 的 AI 查接口，粘回它给的 JSON（设计 §14.30） */
    function CustomDialog({ onDone, onClose }) {
      const [data, setData] = useState(null)
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const load = () => api('GET', '/checkin/custom').then(setData, (e) => setMsg(e.code === 'not_found' ? L('后台服务是旧版，点「关于 → 更新」后可用', 'The background service is older; update it under About') : e.message))
      useEffect(() => { void load() }, [])
      // 导入前先在页面上看出它会把凭据发到哪些网站
      let preview = null
      try {
        const j = JSON.parse(text.trim().replace(/^```(?:json)?\s*|```\s*$/g, ''))
        const hosts = [j.checkin && j.checkin.url, j.status && j.status.url].filter(Boolean).map((u) => { try { return new URL(String(u).replace(/\{\{[^}]*\}\}/g, 'x')).host } catch { return '' } }).filter(Boolean)
        preview = { name: j.name || j.id || '', hosts: [...new Set(hosts)] }
      } catch { preview = null }
      const save = async () => {
        setBusy(true)
        setMsg('')
        try { const r = await api('POST', '/checkin/custom', { text }); setData(r); setText(''); onDone(r.id) } catch (e) { setMsg(e.message) } finally { setBusy(false) }
      }
      const remove = async (id, label) => {
        if (!window.confirm(L(`删除「${label}」和它的签到凭据？`, `Remove "${label}" and its check-in credentials?`))) return
        try { setData(await api('DELETE', `/checkin/custom/${encodeURIComponent(id)}`)) } catch (e) { setMsg(e.message) }
      }
      const step = (n, t) => h('div', { style: { ...S.meta, lineHeight: 1.7 } }, `${n}. `, t)
      return h(Modal, { title: L('自定义签到服务', 'Custom check-in services'), onClose },
        h('p', { style: S.note }, L('内置之外能签到的站点，描述一下它的接口就能加进来，不用改代码。', 'Add any site that has a daily check-in by describing its API; no code needed.')),
        step(1, h('span', null, L('复制提示词，粘到 dsh 的对话里，告诉 AI 是哪个网站 / App，它会帮你查好接口、给一段 JSON ', 'Copy the prompt into a dsh chat and name the site or app; the AI looks up the API and gives you a JSON block '), data ? h(CopyButton, { get: data.prompt, label: L('复制提示词', 'Copy prompt'), style: { padding: '1px 8px', fontSize: 12 } }) : null)),
        step(2, L('把那段 JSON 粘到下面，导入', 'Paste the JSON below and import it')),
        h('textarea', { style: { ...S.input, width: '100%', minHeight: 120, fontFamily: 'monospace', fontSize: 12, marginTop: 6 }, placeholder: '{ "id": "…", "name": "…", "checkin": { … } }', value: text, onChange: (e) => setText(e.target.value), 'aria-label': 'JSON' }),
        preview ? h('div', { style: { fontSize: 12, color: C.warn, margin: '6px 0' } }, L(`「${preview.name}」签到时会把你填的凭据发给：${preview.hosts.join('、') || '（没写地址）'}。确认是那家官方的网站再导入。`, `"${preview.name}" will send the credentials you paste to: ${preview.hosts.join(', ') || '(no address)'}. Make sure that is the service's own site before importing.`)) : null,
        h('div', { style: { ...S.line, justifyContent: 'flex-end' } }, h('button', { type: 'button', style: S.btnPrimary, disabled: busy || !preview, onClick: () => void save() }, L('导入', 'Import'))),
        step(3, L('导入后在「手动填签到凭据」里给它填 Cookie / token，就会每天自动签', 'Then paste its Cookie / token under "Paste check-in credentials" and it is checked in daily')),
        msg ? h('div', { style: { fontSize: 12, color: C.err, marginTop: 6 } }, msg) : null,
        data && data.services.length ? h('div', { style: { marginTop: 10, borderTop: `1px solid ${C.border}`, paddingTop: 8 } },
          h('div', { style: { ...S.meta, marginBottom: 4 } }, L('已添加的', 'Added')),
          data.services.map((x) => h('div', { key: x.id, style: { ...S.line, minHeight: 24, fontSize: 12 } },
            h('span', { style: S.grow }, x.label, h('span', { style: { color: C.faint, marginLeft: 6 } }, x.targets.join('、'))),
            h('button', { type: 'button', style: { ...S.btn, padding: '2px 8px' }, onClick: () => void remove(x.id, x.label) }, L('删除', 'Remove'))))) : null)
    }

    /** 把签到账号复制到另一台机器：导出一段加密文本 + 提取码，到那台的页面里导入 */
    function TransferDialog({ mode, onDone, onClose }) {
      const [out, setOut] = useState(null)
      const [text, setText] = useState('')
      const [code, setCode] = useState('')
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      useEffect(() => {
        if (mode !== 'export') return
        api('POST', '/checkin/export').then(setOut, (e) => setMsg(e.message))
      }, [mode])
      const doImport = async () => {
        setBusy(true)
        setMsg(L('正在导入并签到…', 'Importing and checking in…'))
        try {
          const r = await api('POST', '/checkin/import', { text: text.trim(), code: code.trim() })
          onDone(r)
        } catch (e) { setMsg(e.message); setBusy(false) }
      }
      if (mode === 'export') {
        return h(Modal, { title: L('复制签到账号到另一台机器', 'Copy check-in accounts to another machine'), onClose },
          h('p', { style: S.note }, L('比如搬到不关机的 VPS 上签，就不会漏。会复制 Qoder 令牌和豆包 Cookie；WorkBuddy、OfficeAce 请在那台机器上各自登录（复制过去两边会互相顶掉），Trae 要在装了 Trae 的电脑上签。', 'For example move them to an always-on VPS so no day is missed. Qoder tokens and Doubao cookies are copied; sign in to WorkBuddy and OfficeAce on that machine itself (a copied sign-in would knock the other out), and Trae needs a computer with Trae.')),
          out ? h('div', null,
            h('div', { style: { ...S.meta, marginBottom: 4 } }, L(`1. 复制这段文本（${out.counts.qoder} 个 Qoder、${out.counts.doubao} 个豆包）：`, `1. Copy this text (${out.counts.qoder} Qoder, ${out.counts.doubao} Doubao):`)),
            h('div', { style: S.line },
              h('textarea', { readOnly: true, value: out.text, rows: 3, style: { ...S.input, ...S.mono, ...S.grow, resize: 'none' }, 'aria-label': L('导出的文本', 'Exported text') }),
              h(CopyButton, { get: out.text })),
            h('div', { style: { ...S.meta, margin: '10px 0 4px' } }, L('2. 记下提取码（光有文本解不开）：', '2. Note the code (the text alone cannot be opened):')),
            h('div', { style: S.line }, h('span', { style: { ...S.mono, fontSize: 18, letterSpacing: 2 } }, out.code), h(CopyButton, { get: out.code })),
            h('div', { style: { ...S.meta, marginTop: 10 } }, L('3. 打开那台机器的「设置 → dsh-model」，签到卡片「详情」→「导入签到账号」，把两样都粘进去。', '3. On the other machine open Settings → dsh-model, check-in card Details → "Import check-in accounts", and paste both.')),
            h('div', { style: { fontSize: 12, color: C.warn, marginTop: 8 } }, L('这段文本加提取码就等于你的登录，只在自己的两台机器之间用。', 'Text plus code amount to your sign-ins: use them only between your own machines.'))) : null,
          msg ? h('div', { style: { fontSize: 12, color: C.err, marginTop: 8 } }, msg) : null)
      }
      return h(Modal, { title: L('导入签到账号', 'Import check-in accounts'), onClose },
        h('p', { style: S.note }, L('粘贴另一台机器「复制签到账号」给出的文本和提取码。已有的同一个账号不会重复加。', 'Paste the text and code from "Copy check-in accounts" on the other machine. Accounts already here are not added twice.')),
        h('textarea', { rows: 3, placeholder: 'dshm-checkin:v1:…', value: text, onChange: (e) => setText(e.target.value), style: { ...S.input, ...S.mono, width: '100%', boxSizing: 'border-box', resize: 'none', marginBottom: 8 }, 'aria-label': L('导出的文本', 'Exported text') }),
        h('div', { style: S.line },
          h('input', { style: { ...S.input, ...S.mono, width: 160 }, placeholder: L('提取码', 'Code'), value: code, onChange: (e) => setCode(e.target.value), 'aria-label': L('提取码', 'Code') }),
          h('span', { style: S.grow }),
          h('button', { type: 'button', style: S.btnPrimary, disabled: busy || !text.trim() || !code.trim(), onClick: () => void doImport() }, L('导入', 'Import'))),
        msg ? h('div', { style: { ...S.meta, marginTop: 8 } }, msg) : null)
    }

    /** 签到卡片：平时一行"今日已完成签到：…"；没签完的列出来，一键签到；自动签到开关 */
    function CheckinCard() {
      const [st, setSt] = useState(null)
      const [busy, setBusy] = useState(false)
      const [open, setOpen] = useState(false)
      const [qoder, setQoder] = useState(false)
      const [wbLogin, setWbLogin] = useState(null)
      const [oaLogin, setOaLogin] = useState(null)
      const [caLogin, setCaLogin] = useState(null)
      const [lobLogin, setLobLogin] = useState(null)
      const [mmLogin, setMmLogin] = useState(null)
      const [srcLogin, setSrcLogin] = useState(null)
      const [manualRelogin, setManualRelogin] = useState(false)
      const [manual, setManual] = useState('')
      const [customOpen, setCustomOpen] = useState(false)
      const [manualList, setManualList] = useState([])
      const loadManual = useCallback(() => api('GET', '/checkin/manual').then(setManualList, () => {}), [])
      const [doubao, setDoubao] = useState(false)
      const [transfer, setTransfer] = useState('')
      const [err, setErr] = useState('')
      const [note, setNote] = useState('')
      const refresh = useCallback(() => api('GET', '/checkin').then(setSt, () => {}), [])
      const addWorkbuddy = async (region = 'cn') => {
        setErr('')
        try {
          const r = await api('POST', region === 'intl' ? '/checkin/workbuddy-ai' : '/checkin/workbuddy')
          setWbLogin({ ...r.login, region })
        } catch (e) { setErr(e.message) }
      }
      const addCodeArts = async () => {
        setErr('')
        try { setCaLogin((await api('POST', '/checkin/codearts')).login) } catch (e) { setErr(e.message) }
      }
      const addLobsterai = async () => {
        setErr('')
        try { setLobLogin((await api('POST', '/checkin/lobsterai')).login) } catch (e) { setErr(e.message) }
      }
      const addMinimax = async () => {
        setErr('')
        try { setMmLogin((await api('POST', '/checkin/minimax')).login) } catch (e) { setErr(e.message) }
      }
      // 来源里的登录（WorkBuddy 主账号）：和来源卡片点登录一样，重开一次授权
      const addSourceLogin = async (id) => {
        setErr('')
        try {
          const label = id === 'workbuddy-ai' ? 'WorkBuddy AI' : 'WorkBuddy'
          setSrcLogin({ ...(await api('POST', `/sources/${encodeURIComponent(id)}/login`)).login, sourceId: id, label })
        } catch (e) { setErr(e.message) }
      }
      const removeManual = async (kind, id, label) => {
        if (!window.confirm(L(`不再给「${label}」签到？`, `Stop checking in "${label}"?`))) return
        try { setSt(await api('DELETE', `/checkin/manual/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`)); void loadManual() } catch (e) { setErr(e.message) }
      }
      const addOfficeAce = async () => {
        setErr('')
        try { setOaLogin((await api('POST', '/checkin/officeace')).login) } catch (e) { setErr(e.message) }
      }
      const removeAccount = async (kind, id, label) => {
        if (!window.confirm(L(`不再给「${label}」签到？`, `Stop checking in "${label}"?`))) return
        try { setSt(await api('DELETE', `/checkin/${kind}/${encodeURIComponent(id)}`)) } catch (e) { setErr(e.message) }
      }
      useEffect(() => { void refresh(); const t = setInterval(refresh, 5 * 60 * 1000); return () => clearInterval(t) }, [refresh])
      useEffect(() => { if (open) void loadManual() }, [open, loadManual])
      // 有账号登录过期：详情自动展开一次，重新登录的按钮就在失败项旁边（§14.60）
      const needsLogin = Boolean(st && st.results.some((r) => r.state === 'failed' && r.relogin))
      const [autoOpened, setAutoOpened] = useState(false)
      useEffect(() => { if (needsLogin && !autoOpened) { setAutoOpened(true); setOpen(true) } }, [needsLogin, autoOpened])
      if (!st) return null
      const byId = new Map(st.results.map((r) => [r.id, r]))
      const done = st.available.filter((a) => { const r = byId.get(a.id); return r && (r.state === 'signed' || r.state === 'already' || r.state === 'none') })
      // 活动还没开放的（如 Qoder 10:00）：不算失败、也不催「一键签到」，到点自动签
      const waiting = st.available.filter((a) => { const r = byId.get(a.id); return r && r.state === 'waiting' })
      const pending = st.available.filter((a) => !done.includes(a) && !waiting.includes(a))
      const run = async () => {
        setBusy(true)
        setErr('')
        setNote('')
        try { setSt(await api('POST', '/checkin')); setOpen(true) } catch (e) { setErr(e.message) } finally { setBusy(false) }
      }
      const toggleAuto = async (on) => {
        try { setSt(await api('POST', '/checkin/auto', { on })) } catch (e) { setErr(e.message) }
      }
      const ignorable = new Set(st.available.filter((a) => a.ignorable).map((a) => a.id))
      // 不弹确认框：能随时恢复；而且 dsh 里 window.confirm 可能不弹、直接当成「取消」，点了没反应（§14.62）
      const ignore = async (r) => {
        setErr('')
        try {
          setSt(await api('POST', '/checkin/ignore', { id: r.id }))
          setNote(L(`已不再签「${r.label}」。账号和登录都留着，点下面「不再签」那一行的「恢复」就能接着签`, `Stopped "${r.label}". The account and sign-in are kept; click "Restore" in the "Stopped" line below to resume`))
        } catch (e) { setErr(e.message) }
      }
      const unignore = async (x) => {
        setErr('')
        try { setSt(await api('POST', '/checkin/ignore', { key: x.key })); setNote(L(`已恢复「${x.label || x.key}」，下次签到会签它`, `Restored "${x.label || x.key}"; it is checked in next time`)) } catch (e) { setErr(e.message) }
      }
      // 失败项旁边的「重新登录」：按后台给的 relogin 打开对应的登录方式（§14.60）
      const openApp = async (r) => {
        setErr('')
        try { const o = await api('POST', '/checkin/open-app', { id: r.id }); setNote(L(`已打开「${o.opened}」：在里面重新登录，登好了点「重新签到」`, `Opened "${o.opened}": sign in there, then click "Check in again"`)) } catch (e) { setErr(e.message) }
      }
      const reloginButton = (r) => {
        const x = r.relogin
        if (!x) return null
        const small = { ...S.btn, padding: '1px 8px', fontSize: 11 }
        if (x.action === 'app') return x.openable ? h('button', { type: 'button', style: small, onClick: () => void openApp(r) }, L(`打开 ${x.app} 重新登录`, `Open ${x.app} to sign in`)) : null
        if (x.action === 'cli') return h('code', { style: { ...S.mono, fontSize: 11 } }, x.command)
        if (x.action === 'workbuddy') return h('button', { type: 'button', style: small, onClick: () => void addWorkbuddy(x.region === 'intl' ? 'intl' : 'cn') }, L('重新登录', 'Sign in again'))
        if (x.action === 'officeace') return h('button', { type: 'button', style: small, onClick: () => void addOfficeAce() }, L('重新登录', 'Sign in again'))
        if (x.action === 'lobsterai') return h('button', { type: 'button', style: small, onClick: () => void addLobsterai() }, L('重新登录', 'Sign in again'))
        if (x.action === 'minimax') return h('button', { type: 'button', style: small, onClick: () => void addMinimax() }, L('重新登录', 'Sign in again'))
        if (x.action === 'source') return h('button', { type: 'button', style: small, onClick: () => void addSourceLogin(r.id) }, L('重新登录', 'Sign in again'))
        if (x.action === 'codearts') return h('button', { type: 'button', style: small, onClick: () => void addCodeArts() }, L('重新登录', 'Sign in again'))
        if (x.action === 'doubao') return h('button', { type: 'button', style: small, onClick: () => setDoubao(true) }, L('重新读取豆包登录', 'Read the Doubao sign-in again'))
        if (x.action === 'qoder') return h('button', { type: 'button', style: small, onClick: () => setQoder(true) }, L('换一个新令牌', 'Add a new token'))
        if (x.action === 'manual') return h('button', { type: 'button', style: small, onClick: () => { setManualRelogin(x); setManual(x.kind) } }, L('重新登录', 'Sign in again'))
        return null
      }
      if (!st.available.length && st.qoder.configured === false) {
        // 没有能签到的：只留一个很小的入口
        return h('div', { style: { ...S.section, marginBottom: 16 } },
          h('div', { style: { ...S.meta } }, L('每日签到：登录 WorkBuddy 国内版，或', 'Daily check-in: sign in to WorkBuddy (China), or '),
            h('button', { type: 'button', style: { ...S.btn, marginLeft: 6 }, onClick: () => setQoder(true) }, L('添加 Qoder', 'Add Qoder')),
            h('button', { type: 'button', style: { ...S.btn, marginLeft: 6 }, onClick: () => setDoubao(true) }, L('添加豆包', 'Add Doubao')),
            h('button', { type: 'button', style: { ...S.btn, marginLeft: 6 }, onClick: () => void addLobsterai() }, L('登录有道 LobsterAI', 'Sign in to Youdao LobsterAI')),
            h('button', { type: 'button', style: { ...S.btn, marginLeft: 6 }, onClick: () => setTransfer('import') }, L('从另一台机器导入', 'Import from another machine')),
            h('button', { type: 'button', style: { ...S.btn, marginLeft: 6 }, onClick: () => setManual('_') }, L('手动填签到凭据', 'Paste check-in credentials')),
            h('button', { type: 'button', style: { ...S.btn, marginLeft: 6 }, onClick: () => setCustomOpen(true) }, L('自定义签到服务', 'Custom check-in service'))),
          // 全停掉了也要能恢复
          (st.ignored || []).length ? h('div', { style: { ...S.meta, marginTop: 4 } }, L('不再签：', 'Stopped: '),
            st.ignored.map((x) => h('span', { key: x.key, style: { marginRight: 8 } }, x.label || x.key, h('button', { type: 'button', style: { ...S.btn, padding: '1px 6px', fontSize: 11, marginLeft: 4 }, onClick: () => void unignore(x) }, L('恢复', 'Restore'))))) : null,
          manual ? h(ManualDialog, { kind: manual === '_' ? '' : manual, relogin: manualRelogin, onDone: (next) => { setManual(''); setManualRelogin(false); if (next) setSt(next); setOpen(true) }, onClose: () => { setManual(''); setManualRelogin(false) } }) : null,
          customOpen ? h(CustomDialog, { onDone: (id) => { setCustomOpen(false); setManual(id) }, onClose: () => setCustomOpen(false) }) : null,
          transfer ? h(TransferDialog, { mode: transfer, onDone: (r) => { setTransfer(''); setSt(r); setOpen(true) }, onClose: () => setTransfer('') }) : null,
          qoder ? h(QoderDialog, { onDone: () => { setQoder(false); void refresh() }, onClose: () => setQoder(false) }) : null,
          doubao ? h(DoubaoDialog, { localRead: st.localRead, found: ((st.missing || []).find((m) => m.id === 'doubao') || {}).found, onDone: (next) => { setDoubao(false); if (next) setSt(next); else void refresh() }, onClose: () => setDoubao(false) }) : null)
      }
      return h('div', { style: S.section },
        h('div', { style: { ...S.card, padding: '10px 14px' } },
          h('div', { style: S.line },
            h('span', { style: { ...S.grow, fontSize: 13 } },
              done.length ? h('span', { style: { color: C.ok } }, L(`今日已完成签到：${done.map((a) => a.label).join('、')}`, `Checked in today: ${done.map((a) => a.label).join(', ')}`)) : null,
              done.length && pending.length ? h('span', { style: { color: C.sub } }, L('；', '; ')) : null,
              pending.length ? h('span', { style: { color: C.text } }, L(`还没签：${pending.map((a) => a.label).join('、')}`, `Not yet: ${pending.map((a) => a.label).join(', ')}`)) : null,
              (done.length || pending.length) && waiting.length ? h('span', { style: { color: C.sub } }, L('；', '; ')) : null,
              waiting.length ? h('span', { style: { color: C.sub } }, L(`等开放：${waiting.map((a) => `${a.label} ${byId.get(a.id).message || ''}`).join('、')}（到点自动签）`, `Waiting: ${waiting.map((a) => `${a.label} ${byId.get(a.id).message || ''}`).join(', ')} (checked in automatically)`)) : null),
            pending.length ? h('button', { type: 'button', style: S.btnPrimary, disabled: busy, onClick: () => void run() }, busy ? L('签到中…', 'Checking in…') : L('一键签到', 'Check in all')) : null,
            // 详情里还有管理账号的按钮，所以没签过也要能打开
            h('button', { type: 'button', style: S.btn, onClick: () => setOpen(!open) }, open ? L('收起', 'Hide') : L('详情', 'Details')),
            h('label', { style: { ...S.meta, display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', whiteSpace: 'nowrap' } },
              h('input', { type: 'checkbox', checked: st.auto, onChange: (e) => void toggleAuto(e.target.checked) }), L('自动签到', 'Auto'))),
          // 支持、但这台还没设置的：一眼看出还能签哪些，旁边就能加
          (st.missing || []).length ? h('div', { style: { ...S.line, flexWrap: 'wrap', gap: 6, marginTop: 4, fontSize: 12, color: C.sub } },
            h('span', null, L('这台还能签：', 'Also available here:')),
            (st.missing || []).map((m) => h('span', { key: m.id, style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
              m.found && m.found.length ? L(`${m.label}（本机 ${m.found.join('、')} 已登录）`, `${m.label} (signed in: ${m.found.join(', ')})`) : m.label,
              m.hint ? h('span', { style: { color: C.accent } }, `（${m.hint}）`) : null,
              m.action ? h('button', { type: 'button', style: { ...S.btn, padding: '1px 6px', fontSize: 11 }, onClick: () => { if (m.action === 'workbuddy') void addWorkbuddy(); else if (m.action === 'workbuddy-ai') void addWorkbuddy('intl'); else if (m.action === 'officeace') void addOfficeAce(); else if (m.action === 'codearts') void addCodeArts(); else if (m.action === 'lobsterai') void addLobsterai(); else if (m.action === 'minimax') void addMinimax(); else if (m.action === 'manual') setManual(m.id); else if (m.action === 'qoder') setQoder(true); else setDoubao(true) } }, L('+ 添加', '+ Add')) : h('span', { style: { color: C.faint } }, `（${m.reason}）`)))) : null,
          open ? h('div', { style: { marginTop: 8 } },
            // 每个签到项一行（今天还没签的也列出来）；每一行都能「不再签」，不管成功、失败还是没有活动（§14.61）
            st.available.map((a) => byId.get(a.id) || { id: a.id, label: a.label, state: 'pending' }).map((r) => h('div', { key: r.id, style: { fontSize: 12, lineHeight: 1.8, color: r.state === 'failed' ? C.err : r.state === 'waiting' || r.state === 'none' || r.state === 'pending' ? C.sub : C.text } },
              h('div', { style: { ...S.line, gap: 6 } },
                h('span', { style: S.grow }, `${r.label}：${r.state === 'pending' ? L('今天还没签', 'not yet today') : CHECKIN_TEXT(r)}`),
                ignorable.has(r.id) ? h('button', { type: 'button', style: { ...S.btn, padding: '1px 8px', fontSize: 11 }, onClick: () => void ignore(r) }, L('不再签', 'Stop')) : null),
              r.advice ? h('div', { style: { color: C.sub, paddingLeft: 12 } }, r.advice) : null,
              // 登录过期：就在这一行重新登录，登好了点「重新签到」（§14.60）
              r.state === 'failed' ? h('div', { style: { ...S.line, flexWrap: 'wrap', gap: 6, paddingLeft: 12, margin: '2px 0 4px' } },
                reloginButton(r),
                h('button', { type: 'button', style: { ...S.btn, padding: '1px 8px', fontSize: 11 }, disabled: busy, onClick: () => void run() }, busy ? L('签到中…', 'Checking in…') : L('重新签到', 'Check in again'))) : null)),
            (st.ignored || []).length ? h('div', { style: { ...S.line, flexWrap: 'wrap', gap: 6, fontSize: 12, color: C.sub, marginTop: 4 } },
              h('span', null, L('不再签：', 'Stopped:')),
              st.ignored.map((x) => h('span', { key: x.key, style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, x.label || x.key,
                h('button', { type: 'button', style: { ...S.btn, padding: '1px 6px', fontSize: 11 }, onClick: () => void unignore(x) }, L('恢复', 'Restore'))))) : null,
            note ? h('div', { style: { fontSize: 12, color: C.accent, marginTop: 4 } }, note) : null,
            // 多账号：多加的 WorkBuddy 签到账号、每个 Qoder 令牌，都能删；再加一个
            h('div', { style: { marginTop: 8, borderTop: `1px solid ${C.border}`, paddingTop: 8 } },
              h('div', { style: { ...S.meta, marginBottom: 4 } }, L('签到账号（同一家可以加几个账号）', 'Check-in accounts (several per product are fine)')),
              [...((st.accounts && st.accounts.workbuddy) || []).map((a) => ({ kind: 'workbuddy', id: a.uid, label: a.label })), ...((st.accounts && st.accounts['workbuddy-ai']) || []).map((a) => ({ kind: 'workbuddy-ai', id: a.uid, label: a.label })), ...((st.accounts && st.accounts.qoder) || []).map((q) => ({ kind: 'qoder', id: q.id, label: q.label })), ...((st.accounts && st.accounts.doubao) || []).map((d) => ({ kind: 'doubao', id: d.id, label: d.label })), ...((st.accounts && st.accounts.officeace) || []).map((o) => ({ kind: 'officeace', id: o.id, label: o.label })), ...manualList.flatMap((k) => k.accounts.map((a) => ({ kind: 'manual', service: k.id, id: a.id, label: `${k.label}（${a.name || `#${a.id}`} · ${L('手动凭据', 'pasted')}）` })))].map((a) =>
                h('div', { key: `${a.service || a.kind}:${a.id}`, style: { ...S.line, minHeight: 24, fontSize: 12 } },
                  h('span', { style: S.grow }, a.label),
                  h('button', { type: 'button', style: { ...S.btn, padding: '2px 8px' }, onClick: () => void (a.kind === 'manual' ? removeManual(a.service, a.id, a.label) : removeAccount(a.kind, a.id, a.label)) }, L('删除', 'Remove')))),
              h('div', { style: { ...S.line, marginTop: 4, flexWrap: 'wrap' } },
                h('button', { type: 'button', style: S.btn, onClick: () => void addWorkbuddy() }, L('+ 添加 WorkBuddy 国内版账号', '+ Add a WorkBuddy China account')),
                h('button', { type: 'button', style: S.btn, onClick: () => void addWorkbuddy('intl') }, L('+ 添加 WorkBuddy 国际版账号', '+ Add a WorkBuddy International account')),
                h('button', { type: 'button', style: S.btn, onClick: () => setQoder(true) }, st.qoder.configured ? L('+ 再加一个 Qoder 账号', '+ Add another Qoder account') : L('+ 添加 Qoder', '+ Add Qoder')),
                h('button', { type: 'button', style: S.btn, onClick: () => setDoubao(true) }, (st.accounts && st.accounts.doubao && st.accounts.doubao.length) ? L('+ 再加一个豆包账号', '+ Add another Doubao account') : L('+ 添加豆包', '+ Add Doubao')),
                h('button', { type: 'button', style: S.btn, onClick: () => void addOfficeAce() }, (st.accounts && st.accounts.officeace && st.accounts.officeace.length) ? L('+ 再加一个 OfficeAce 账号', '+ Add another OfficeAce account') : L('+ 添加 OfficeAce（华为云）', '+ Add OfficeAce (Huawei Cloud)')),
                h('button', { type: 'button', style: S.btn, onClick: () => void addMinimax() }, L('+ 登录 MiniMax Code', '+ Sign in to MiniMax Code')),
                h('button', { type: 'button', style: S.btn, onClick: () => void addCodeArts() }, L('+ 登录华为 CodeArts', '+ Sign in to Huawei CodeArts')),
                h('button', { type: 'button', style: S.btn, onClick: () => void addLobsterai() }, L('+ 登录有道 LobsterAI', '+ Sign in to Youdao LobsterAI'))),
              h('div', { style: { ...S.line, marginTop: 4, flexWrap: 'wrap' } },
                h('button', { type: 'button', style: S.btn, onClick: () => setManual('_') }, L('+ 手动填签到凭据（灵犀、DuMate、AStudio、CodeArts…，VPS 也能签）', '+ Paste check-in credentials (Lingxi, DuMate, AStudio, CodeArts…; works on a VPS)')),
                h('button', { type: 'button', style: S.btn, onClick: () => setCustomOpen(true) }, L('+ 自定义签到服务', '+ Custom check-in service'))),
              h('div', { style: { ...S.line, marginTop: 4, flexWrap: 'wrap' } },
                h('button', { type: 'button', style: S.btn, onClick: () => setTransfer('export') }, L('复制签到账号到另一台机器', 'Copy check-in accounts to another machine')),
                h('button', { type: 'button', style: S.btn, onClick: () => setTransfer('import') }, L('导入签到账号', 'Import check-in accounts')))),
            // Trae 读本机 Trae 的登录：这台没装（比如 VPS）就不会出现，在装了 Trae 的电脑上签就行（每个账号一天一次）
            !st.available.some((a) => a.id === 'trae') ? h('div', { style: { ...S.meta, marginTop: 6 } }, L('Trae：这台电脑上没装 Trae，所以不签。在装了 Trae 的电脑上会自动签（一个账号一天签一次就够）。', 'Trae: not installed on this machine, so it is skipped. A computer with Trae installed checks it in automatically (once a day per account is enough).')) : null) : null,
          !open && !st.qoder.configured ? h('div', { style: { ...S.meta, marginTop: 4 } }, h('button', { type: 'button', style: { ...S.btn, padding: '2px 8px' }, onClick: () => setQoder(true) }, L('+ 添加 Qoder', '+ Add Qoder'))) : null,
          err ? h('div', { style: { fontSize: 12, color: C.err, marginTop: 6 } }, err) : null),
        qoder ? h(QoderDialog, { another: st.qoder.configured, onDone: () => { setQoder(false); void refresh() }, onClose: () => setQoder(false) }) : null,
        transfer ? h(TransferDialog, { mode: transfer, onDone: (r) => { setTransfer(''); setSt(r); setOpen(true) }, onClose: () => setTransfer('') }) : null,
        doubao ? h(DoubaoDialog, { another: Boolean(st.accounts && st.accounts.doubao && st.accounts.doubao.length), localRead: st.localRead, found: ((st.missing || []).find((m) => m.id === 'doubao') || {}).found, onDone: (next, note) => { setDoubao(false); setOpen(true); if (next) setSt(next); else void refresh(); if (note) setErr(note) }, onClose: () => setDoubao(false) }) : null,
        caLogin ? h(LoginDialog, { source: { id: 'codearts-checkin', label: L('华为 CodeArts 签到（浏览器要在这台电脑上）', 'Huawei CodeArts check-in (the browser must be on this computer)'), login: 'link' }, session: caLogin, onDone: () => { setCaLogin(null); setOpen(true); setTimeout(() => void refresh(), 3000) }, onClose: () => { setCaLogin(null); void refresh() } }) : null,
        lobLogin ? h(LoginDialog, { source: { id: 'lobsterai-checkin', label: L('有道 LobsterAI 签到', 'Youdao LobsterAI check-in'), login: 'link' }, session: lobLogin, onDone: () => { setLobLogin(null); setOpen(true); setTimeout(() => void refresh(), 3000) }, onClose: () => { setLobLogin(null); void refresh() } }) : null,
        mmLogin ? h(LoginDialog, { source: { id: 'minimax-checkin', label: L('MiniMax Code 签到', 'MiniMax Code check-in'), login: 'device' }, session: mmLogin, onDone: () => { setMmLogin(null); setOpen(true); setTimeout(() => void refresh(), 3000) }, onClose: () => { setMmLogin(null); void refresh() } }) : null,
        srcLogin ? h(LoginDialog, { source: { id: srcLogin.sourceId, label: srcLogin.label, login: 'link' }, session: srcLogin, onDone: () => { setSrcLogin(null); setOpen(true); setTimeout(() => { void refresh(); void loadManual() }, 3000) }, onClose: () => { setSrcLogin(null); void refresh() } }) : null,
        manual ? h(ManualDialog, { kind: manual === '_' ? '' : manual, relogin: manualRelogin, onDone: (next) => { setManual(''); setManualRelogin(false); setOpen(true); if (next) setSt(next); void loadManual() }, onClose: () => { setManual(''); setManualRelogin(false) } }) : null,
        customOpen ? h(CustomDialog, { onDone: (id) => { setCustomOpen(false); setManual(id); void refresh() }, onClose: () => { setCustomOpen(false); void refresh() } }) : null,
        oaLogin ? h(LoginDialog, { source: { id: 'officeace-checkin', label: L('OfficeAce（华为云）签到账号', 'OfficeAce (Huawei Cloud) check-in account'), login: 'link' }, session: oaLogin, onDone: () => { setOaLogin(null); setOpen(true); setTimeout(() => void refresh(), 3000) }, onClose: () => { setOaLogin(null); void refresh() } }) : null,
        wbLogin ? h(LoginDialog, { source: { id: wbLogin.region === 'intl' ? 'workbuddy-ai-checkin' : 'workbuddy-checkin', label: wbLogin.region === 'intl' ? L('WorkBuddy 国际版签到账号', 'WorkBuddy International check-in account') : L('WorkBuddy 国内版签到账号', 'WorkBuddy China check-in account'), login: 'link' }, session: wbLogin, onDone: () => { setWbLogin(null); setOpen(true); setTimeout(() => void refresh(), 3000) }, onClose: () => { setWbLogin(null); void refresh() } }) : null)
    }

    /**
     * 签完在 dsh 右下角提示（成功或失败），一天只弹一次（设计 §14.47）：
     * 当天第一次有签到结果时弹出，一弹出就记下日期；之后再打开 dsh、或者当天又有一家签好 / 重试成功，都不再弹。
     * 当天后面的变化在设置页「每日签到」卡片里看。
     */
    const CHECKIN_SEEN = 'dsh-model.checkinSeen'
    function CheckinNotice() {
      const [st, setSt] = useState(null)
      const [seen] = useState(() => { try { return window.localStorage.getItem(CHECKIN_SEEN) || '' } catch { return '' } })
      // 这次打开要弹的那一天（弹出后就固定，不跟着后面的结果变）
      const [showing, setShowing] = useState('')
      const [closed, setClosed] = useState(false)
      const [tip, setTip] = useState('')
      useEffect(() => {
        let stop = false
        const tick = () => api('GET', '/checkin').then((r) => { if (!stop) setSt(r) }, () => {})
        void tick()
        const t = setInterval(tick, 15 * 60 * 1000)
        return () => { stop = true; clearInterval(t) }
      }, [])
      // 等开放的不进提示
      const shown = st ? st.results.filter((r) => r.state !== 'waiting') : []
      const date = st && st.date
      // 旧版本存的是「日期:各家状态」，取冒号前的日期比
      const seenDate = String(seen).split(':')[0]
      const due = Boolean(shown.length && date && seenDate !== date && !showing)
      useEffect(() => {
        if (!due) return
        setShowing(date)
        try { window.localStorage.setItem(CHECKIN_SEEN, date) } catch { /* 无痕模式：只在本次生效 */ }
      }, [due, date])
      if (!showing || closed || !shown.length) return null
      const failed = st.results.filter((r) => r.state === 'failed')
      const hide = () => setClosed(true)
      return h('div', { role: 'status', style: { position: 'fixed', right: 16, bottom: 120, zIndex: 900, maxWidth: 360, background: C.base, color: C.text, border: `1px solid ${failed.length ? C.err : C.ok}`, borderRadius: 10, padding: '10px 12px', boxShadow: 'var(--dsw-elevation-soft, 0 8px 30px rgba(0,0,0,.2))', fontSize: 13 } },
        h('div', { style: { fontWeight: 600, marginBottom: 4, color: failed.length ? C.err : C.ok } }, failed.length ? L('dsh-model：有签到没成功', 'dsh-model: a check-in failed') : L('dsh-model：今日签到完成', 'dsh-model: checked in for today')),
        shown.map((r) => h('div', { key: r.id, style: { lineHeight: 1.6 } }, `${r.label}：${CHECKIN_TEXT(r)}`,
          r.advice ? h('div', { style: { color: C.sub, fontSize: 12 } }, r.advice) : null,
          r.relogin && r.relogin.action === 'app' && r.relogin.openable ? h('button', { type: 'button', style: { ...S.btn, padding: '1px 8px', fontSize: 11, marginTop: 2 }, onClick: () => { api('POST', '/checkin/open-app', { id: r.id }).then(() => setTip(L(`已打开「${r.relogin.app}」：登好了到「设置 → dsh-model → 每日签到」点「重新签到」，不点也会一小时后自动再试`, `Opened "${r.relogin.app}": after signing in, click "Check in again" under Settings → dsh-model → Daily check-in, or it retries within the hour`)), (e) => setTip(e.message)) } }, L(`打开 ${r.relogin.app} 重新登录`, `Open ${r.relogin.app} to sign in`)) : null)),
        failed.some((r) => r.relogin) ? h('div', { style: { ...S.meta, marginTop: 4 } }, tip || L('重新登录的入口在「设置 → dsh-model → 每日签到 → 详情」里，每个失败项旁边都有', 'Sign-in buttons are next to each failed item under Settings → dsh-model → Daily check-in → Details')) : null,
        h('div', { style: { ...S.line, marginTop: 6, justifyContent: 'flex-end' } }, h('button', { type: 'button', style: S.btn, onClick: hide }, L('知道了', 'Got it'))))
    }

    /** 免费池可能花了钱（充值余额变少）：在 dsh 任何页面的右下角提醒，直到在设置页处理（§14.34） */
    const FREE_ALERT_SEEN = 'dsh-model.freeAlertSeen'
    function FreeSpentNotice() {
      const [alerts, setAlerts] = useState([])
      const [seen, setSeen] = useState(() => { try { return window.localStorage.getItem(FREE_ALERT_SEEN) || '' } catch { return '' } })
      const [priced, setPriced] = useState([])
      useEffect(() => {
        let stop = false
        const tick = () => api('GET', '/free').then((r) => { if (!stop) { setAlerts(r.alerts || []); setPriced((r.userAdded || []).filter((u) => u.warning)) } }, () => {})
        void tick()
        const t = setInterval(tick, 10 * 60 * 1000)
        return () => { stop = true; clearInterval(t) }
      }, [])
      const key = [...alerts.map((a) => a.id), ...priced.map((u) => `user:${u.alias}:${u.warning.reason}`)].join(',')
      if ((!alerts.length && !priced.length) || seen === key) return null
      const hide = () => { setSeen(key); try { window.localStorage.setItem(FREE_ALERT_SEEN, key) } catch { /* 无痕 */ } }
      return h('div', { role: 'alert', style: { position: 'fixed', right: 16, bottom: 200, zIndex: 901, maxWidth: 380, background: C.base, color: C.text, border: `1px solid ${C.err}`, borderRadius: 10, padding: '10px 12px', boxShadow: 'var(--dsw-elevation-soft, 0 8px 30px rgba(0,0,0,.2))', fontSize: 13 } },
        alerts.length ? h('div', { style: { fontWeight: 600, marginBottom: 4, color: C.err } }, L('dsh-model：有平台的充值余额变少了', 'dsh-model: a paid balance went down')) : null,
        alerts.map((a) => h('div', { key: a.id, style: { lineHeight: 1.6 } }, L(`${a.label}：¥${a.from} → ¥${a.to}，已移出免费池`, `${a.label}: ¥${a.from} → ¥${a.to}, taken out of the free pool`))),
        priced.length ? h('div', { style: { fontWeight: 600, margin: '4px 0', color: C.warn } }, L('dsh-model：你自己加进免费池的模型查出收费', 'dsh-model: a model you added to the free pool shows a price')) : null,
        priced.map((u) => h('div', { key: u.alias, style: { lineHeight: 1.6 } }, L(`${u.label} · ${u.model}：${u.warning.reason === 'priced' ? '官网价格页显示收费' : '官网价格页上找不到它'}。还在免费池里（是你加的，我们不替你拿掉）`, `${u.label} · ${u.model}: ${u.warning.reason === 'priced' ? 'the pricing page shows a price' : 'not on the pricing page'}. Still in the free pool (you added it; we leave it to you)`))),
        h('div', { style: { ...S.meta, marginTop: 4 } }, L('到「设置 → dsh-model → 免费额度」里决定要不要放回或移出。', 'Decide in Settings → dsh-model → Free quota whether to keep or take them out.')),
        h('div', { style: { ...S.line, marginTop: 6, justifyContent: 'flex-end' } }, h('button', { type: 'button', style: S.btn, onClick: hide }, L('知道了', 'Got it'))))
    }

    // —— 首次使用向导 ——
    const GUIDE_KEY = 'dsh-model.guideDone'
    const readGuideDone = () => {
      try { return window.localStorage.getItem(GUIDE_KEY) === '1' } catch { return false }
    }
    /** 刚装好、接入的来源少于两个时显示：先接一个免费来源 → 模型已经挑好 → 去 dsh 里用 */
    function Guide({ sources, onConnect }) {
      const [done, setDone] = useState(readGuideDone)
      // WorkBuddy 只签到（它拦 dsh 的对话），不算"已接入"
      const connected = sources.filter((s) => s.loggedIn && s.enabled && s.kind !== 'workbuddy')
      if (done || connected.length >= 1) return null
      // 只推两家：国内直连的硅基流动、能上外网的 Gemini
      const PICKS = [
        { id: 'siliconflow', why: () => L('国内直连，不用代理；实名认证后部分模型免费', 'Reachable from China without a proxy; some models are free after identity verification') },
        { id: 'gemini', why: () => L('能上外网就选它：免费模型里质量最好，每天有次数上限', 'If you can reach Google: the best free models, with a daily limit') },
      ]
      const picks = PICKS.map((p) => ({ ...p, s: sources.find((s) => s.id === p.id) })).filter((p) => p.s)
      const hide = () => {
        setDone(true)
        try { window.localStorage.setItem(GUIDE_KEY, '1') } catch { /* 无痕模式：只在本次生效 */ }
      }
      const step = (n, title, body) => h('div', { style: { display: 'flex', gap: 10, marginTop: n > 1 ? 12 : 0 } },
        h('div', { style: { width: 22, height: 22, borderRadius: 11, background: C.accent, color: C.accentFg, fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' } }, String(n)),
        h('div', { style: S.grow }, h('div', { style: { ...S.label, marginBottom: 2 } }, title), body))
      return h('div', { style: { ...S.section } },
        h('div', { style: { ...S.card, padding: 14, borderColor: C.accent } },
          h('div', { style: { ...S.line, marginBottom: 10 } },
            h('div', { style: { ...S.h, ...S.grow, margin: 0 } }, L('开始使用', 'Getting started')),
            h('button', { type: 'button', style: S.btn, onClick: hide }, L('我知道了，不再显示', 'Got it, hide this'))),
          step(1, L('接入一个免费来源', 'Connect a free source'),
            h('div', null,
              h('div', { style: S.meta }, L('接一个就能用：去对方网站领一把免费 key，点下面的按钮粘贴进来。', 'One is enough: get a free key from their website, then click below and paste it.')),
              picks.map((p) => h('div', { key: p.id, style: { ...S.line, marginTop: 6, flexWrap: 'wrap' } },
                h('button', { type: 'button', style: S.btn, onClick: () => onConnect(p.s) }, p.s.label),
                h('span', { style: { ...S.meta, ...S.grow } }, p.why()),
                p.s.subscribeUrl ? h('a', { href: p.s.subscribeUrl, target: '_blank', rel: 'noopener noreferrer', style: { color: C.accent, fontSize: 12 } }, L('去领 key ↗', 'Get a key ↗')) : null)))),
          step(2, L('模型已经替你挑好', 'Models are picked for you'),
            h('div', { style: S.meta }, L('每个来源默认挑 5 个放进 dsh（免费的优先）。想换就在下面「来源」里点「选模型」。', 'Each source puts 5 suggested models into dsh (free ones first). Change them with "Models" under Sources below.'))),
          step(3, L('去用', 'Use it'),
            h('div', { style: S.meta }, L('在 dsh 的模型列表里，选来源分组下的任意模型就能开始对话。其他软件用下面的「访问地址」和 API key。', 'In dsh\'s model list, pick any model under a source group. Other tools use the endpoint and an API key below.')))))
    }

    // —— 点星（设计 §14.44）——
    // 只是打开 GitHub 仓库页：点星要用户自己的 GitHub 登录，插件不碰也不代点。不请求 GitHub 接口、不显示星数。
    const REPO_URL = 'https://github.com/AIcivilization/dsh-model'
    function StarButton() {
      return h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginBottom: 8 } },
        h('button', { type: 'button', style: { ...S.btn, fontSize: 12 }, title: L('打开 GitHub 仓库页，右上角点 Star', 'Opens the GitHub repo; click Star at the top right'),
          onClick: () => window.open(REPO_URL, '_blank', 'noopener,noreferrer') },
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
            // GitHub 的 Star 图标（Octicons star-16，MIT）
            h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true' },
              h('path', { d: 'M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Zm0 2.445L6.615 5.5a.75.75 0 0 1-.564.41l-3.097.45 2.24 2.184a.75.75 0 0 1 .216.664l-.528 3.084 2.769-1.456a.75.75 0 0 1 .698 0l2.77 1.456-.53-3.084a.75.75 0 0 1 .216-.664l2.24-2.183-3.096-.45a.75.75 0 0 1-.564-.41L8 2.694Z' })),
            L('觉得好用？去 GitHub 点个 Star', 'Like it? Star it on GitHub'))))
    }

    function AdvancedSettings() {
      const [session, setSession] = useState(null)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [reveal, setReveal] = useState(false)
      useEffect(() => {
        if (!session) return
        const timer = setTimeout(() => {
          setSession(null)
          setReveal(false)
          setErr(L('临时口令已过期，请重新打开。', 'The code expired. Open a new session.'))
        }, Math.max(0, session.expiresAt - Date.now()))
        return () => clearTimeout(timer)
      }, [session])
      const toggle = async () => {
        setBusy(true)
        setErr('')
        setReveal(false)
        try {
          if (session) {
            await api('POST', '/engine/panel/close', { port: session.port })
            setSession(null)
          } else {
            setSession(await api('POST', '/engine/panel', {}))
          }
        } catch (e) { setErr(e.message) } finally { setBusy(false) }
      }
      const local = ['', 'localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
      const url = session && 'http://127.0.0.1:' + Number(session.port) + '/management.html'
      return h('details', { style: S.section },
        h('summary', { style: { ...S.h, cursor: 'pointer' } }, L('高级设置', 'Advanced settings')),
        h('div', { style: { ...S.card, padding: 14, marginTop: 10 } },
          h('div', { style: S.line },
            h('strong', { style: S.grow }, L('CLIProxyAPI 管理界面', 'CLIProxyAPI Management Center')),
            h('button', { type: 'button', style: session ? S.btn : S.btnPrimary, disabled: busy, onClick: toggle },
              busy ? '…' : session ? L('结束会话', 'End session') : L('打开管理界面', 'Open panel'))),
          h('div', { style: { ...S.note, margin: '6px 0 0' } },
            L('与 dsh 共用同一引擎。保存后自动同步可用模型，仍遵循 dsh 的模型筛选。费用以上游为准。', 'Uses the same engine as dsh. Available models sync automatically with your dsh filters. Provider charges may apply.')),
          session ? h('div', { style: { marginTop: 12 } },
            h('div', { style: S.note }, L('仅限本机，30 分钟内有效。将临时口令粘贴到登录页的「管理密钥」，请勿分享或保存。', 'Local access for 30 minutes. Paste the code into Management Key on the login page. Do not share or save it.')),
            !local ? h('div', { style: S.note }, L('远程访问时，先用 SSH 转发服务器的本机端口，再打开链接。', 'For remote access, forward the server’s loopback port over SSH before opening the link.'),
              h('code', { style: { display: 'block', overflowWrap: 'anywhere' } }, 'ssh -N -L ' + session.port + ':127.0.0.1:' + session.port + ' user@host')) : null,
            h('div', { style: { ...S.line, flexWrap: 'wrap' } },
              h(CopyButton, { get: session.code, label: L('复制临时口令', 'Copy code') }),
              h('button', { type: 'button', style: S.btn, onClick: () => setReveal(!reveal) }, reveal ? L('隐藏口令', 'Hide code') : L('显示口令', 'Show code')),
              h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', style: { ...S.btnPrimary, textDecoration: 'none' } }, L('进入 CLIProxyAPI ↗', 'Go to CLIProxyAPI ↗'))),
            reveal ? h('code', { style: { display: 'block', overflowWrap: 'anywhere', marginTop: 8, userSelect: 'all' } }, session.code) : null) : null,
          err ? h('div', { role: 'alert', style: { ...S.note, color: C.err, margin: '8px 0 0' } }, err) : null))
    }

    // —— 整页 ——
    function SettingsSection() {
      const [data, setData] = useState(null)
      const [err, setErr] = useState('')
      const [errCode, setErrCode] = useState('')
      const [selfJob, setSelfJob] = useState(null)
      const [host, setHost] = useState(null)
      useEffect(() => {
        let stop = false
        const check = () => hostCall({}).then((r) => { if (!stop) setHost(r) }, () => {})
        void check()
        const t = setInterval(check, 60_000)
        return () => { stop = true; clearInterval(t) }
      }, [])
      const banner = h('div', null, h(DaemonBanner, { host }), h(RestartBanner, { host }))
      const [login, setLogin] = useState(null)
      const [keyDialog, setKeyDialog] = useState(false)
      const alive = useRef(true)
      const load = useCallback(async (refresh) => {
        try {
          const [sources, keys, stats, endpoints, failures] = await Promise.all([api('GET', refresh ? '/sources?refresh=1' : '/sources'), api('GET', '/keys'), api('GET', '/stats'), api('GET', '/endpoints').catch(() => null), api('GET', '/failures').catch(() => null)])
          if (alive.current) { setData({ sources, keys, stats, endpoints, failures }); setErr(''); setErrCode('') }
        } catch (e) {
          if (alive.current) { setErr(e.hint ? `${e.message}（${e.hint}）` : e.message); setErrCode(e.code || '') }
        }
      }, [])
      useEffect(() => {
        alive.current = true
        void load(true)
        const t = setInterval(() => void load(false), 15000)
        return () => { alive.current = false; clearInterval(t) }
      }, [load])
      // 更新 / 卸载进行中、服务没装或没在运行：整页换成对应的卡片（不能只显示一行错误）
      if (selfJob) return h(SelfProgress, { job: selfJob, onDone: () => { setSelfJob(null); void load(true) } })
      if (errCode === 'daemon_not_configured' || errCode === 'daemon_unreachable') return h('div', null, banner, h(Onboarding, { code: errCode, onDone: () => void load(true) }))
      if (!data) return h('div', { style: { fontSize: 13, color: err ? C.err : C.sub, padding: '8px 0' } }, err || L('加载中…', 'Loading…'))
      // 向导里的「接入」：和来源开关打开时一样（要 key 的弹 key，要登录的弹登录）
      const connect = async (s) => {
        if ((s.kind === 'opencode' || s.kind === 'apikey') && !s.loggedIn) { setKeyDialog(s); return }
        try {
          let r = await api('POST', `/sources/${s.id}/enable`, {})
          if (r.riskNotice) {
            if (!window.confirm(r.riskNotice)) return
            r = await api('POST', `/sources/${s.id}/enable`, { acceptRisk: true })
          }
          if (r.login) setLogin({ source: s, session: r.login })
          await load(false)
        } catch (e) {
          setErr(`${s.label}：${e.message}${e.hint ? `（${e.hint}）` : ''}`)
        }
      }
      return h('div', { style: { color: C.text, maxWidth: 820 } },
        h(StarButton, null),
        banner,
        h(Guide, { sources: data.sources, onConnect: (s) => void connect(s) }),
        h(CheckinCard, null),
        h(FreeCard, { sources: data.sources, onKey: (s) => setKeyDialog(s), reload: () => load(true) }),
        err ? h('div', { style: { fontSize: 12, color: C.err, marginBottom: 12 } }, err) : null,
        h(EndpointCard, { endpoints: data.endpoints }),
        h(SourcesCard, { sources: data.sources, reload: () => load(false), onLogin: (s, session) => setLogin({ source: s, session }), onKey: (s) => setKeyDialog(s || true) }),
        h(ModelHealthCard, null),
        h(ProductMetricsCard, null),
        h(CombosCard, null),
        h(KeysCard, { keys: data.keys, reload: () => load(false) }),
        h(ModelsCard, { stats: data.stats }),
        h(FailuresCard, { failures: data.failures }),
        h(RequestsCard, { failures: data.failures }),
        h(DataCard, { host }),
        h(AdvancedSettings, null),
        h(AboutCard, { onJob: setSelfJob }),
        h(OurWorks, null),
        login ? h(LoginDialog, { source: login.source, session: login.session, onDone: () => { setLogin(null); void load(true) }, onClose: () => { setLogin(null); void load(false) } }) : null,
        keyDialog ? h(KeyDialog, { source: keyDialog === true ? null : keyDialog, onDone: () => { setKeyDialog(false); void load(true) }, onClose: () => setKeyDialog(false) }) : null)
    }

    const name = 'dsh-model'
    // 用到的服务必须先声明，否则 ctx.slots 读不到（实测：cannot get property "slots" without inject）
    const inject = ['slots']
    function apply(ctx) {
      try {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id: 'dsh-model', order: 25, label: () => 'dsh-model' }, SettingsSection))
      } catch (error) {
        console.warn('[dsh-model] 设置页注册失败', error)
      }
      // 额度提醒挂在整个窗口的浮层上（不只设置页）；注册失败不影响别的
      try {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-model-quota' }, QuotaNotice))
      } catch (error) {
        console.warn('[dsh-model] 额度提醒注册失败', error)
      }
      try {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-model-checkin' }, CheckinNotice))
      } catch (error) {
        console.warn('[dsh-model] 签到提示注册失败', error)
      }
      try {
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({ name: 'conversation.input.right', id: 'dsh-model-composer-spend', order: 5 }, ComposerSpend))
      } catch (error) {
        console.warn('[dsh-model] 输入框读数注册失败', error)
      }
      try {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-model-free-spent' }, FreeSpentNotice))
      } catch (error) {
        console.warn('[dsh-model] 余额提醒注册失败', error)
      }
    }

    module.exports = { name, inject, apply, __test: { until, pct, ms, lowQuota } }
    return module.exports
  },
})
