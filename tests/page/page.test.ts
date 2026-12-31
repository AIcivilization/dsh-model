// @vitest-environment jsdom
// 页面测试：在浏览器环境（jsdom）里渲染真实的 plugin/client.js，后台用假数据。
// 0.14.1–0.18.0 的"没装服务只显示一行红字"就是因为从没渲染过页面才漏掉的。

import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as React from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

type Handler = (call: { method: string; path: string; body?: unknown }) => [number, unknown]
let handler: Handler = () => [404, {}]
let hostInfo: unknown = { running: '1.0.0', installed: '1.0.0', restart: 'desktop' }
let setupReplies: unknown[] = []
let setupBodies: { poll?: boolean; action?: string }[] = []
let backupBodies: { action?: string; password?: string; data?: string }[] = []
let backupReply: unknown = {}
let Section: React.ComponentType
let Overlay: React.ComponentType
let CheckinOverlay: React.ComponentType
let root: Root | undefined
let container: HTMLElement
let SpentOverlay: React.ComponentType
let ComposerSpend: React.ComponentType<Record<string, unknown>>

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  document.documentElement.lang = 'zh-CN'
  const w = window as unknown as Record<string, unknown>
  w.__DSH_MODEL_TOKEN__ = 't'
  w.fetch = async (url: string, opts: { body: string }) => {
    if (url === '/api-dsh-model/token') return reply(200, { token: 't' })
    if (url === '/api-dsh-model/host') return reply(200, hostInfo)
    if (url === '/api-dsh-model/backup') return backupBodies.push(JSON.parse(opts.body)), reply(200, backupReply)
    if (url === '/api-dsh-model/setup') return setupBodies.push(JSON.parse(opts.body)), reply(200, setupReplies.length > 1 ? setupReplies.shift() : setupReplies[0])
    const [status, body] = handler(JSON.parse(opts.body))
    return reply(status, body)
  }
  globalThis.fetch = w.fetch as typeof fetch
  w.__ModuleLoader__ = {
    load({ factory }: { factory: (req: (n: string) => unknown) => { apply: (ctx: unknown) => void } }) {
      const mod = factory((n) => (n === 'react' ? React : null))
      mod.apply({ slots: { inject: (_n: string, fn: () => void) => fn(), register: (d: { name: string; id: string }, C: React.ComponentType) => (d.id === 'dsh-model-checkin' ? (CheckinOverlay = C) : d.id === 'dsh-model-free-spent' ? (SpentOverlay = C) : d.id === 'dsh-model-composer-spend' ? (ComposerSpend = C) : d.name === 'shell.overlay' ? (Overlay = C) : (Section = C)) } })
    },
  }
  await import('../../plugin/client.js')
  expect(Section).toBeTruthy()
})

afterEach(async () => {
  hostInfo = { running: '1.0.0', installed: '1.0.0', restart: 'desktop' }
  window.sessionStorage.clear()
  setupBodies = []
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
})

async function render(C: React.ComponentType = Section): Promise<void> {
  container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(C))
  })
}

async function waitText(text: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (!container.textContent?.includes(text)) {
    if (Date.now() > deadline) throw new Error(`没等到「${text}」；页面是：${container.textContent?.slice(0, 300)}`)
    await act(async () => new Promise((r) => setTimeout(r, 20)))
  }
}

async function click(text: string): Promise<void> {
  const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
  if (!btn) throw new Error(`没有按钮「${text}」`)
  await act(async () => btn.dispatchEvent(new MouseEvent('click', { bubbles: true })))
}

const workbuddy = { id: 'workbuddy', label: 'WorkBuddy', kind: 'workbuddy', login: 'link', riskAck: false, risky: false, pricing: { tier: 'free', zh: '免费', en: 'free' }, loggedIn: true, enabled: true, account: 'me', models: 2 }

function normal(extra: Handler = () => [404, {}]): Handler {
  return (c) => {
    const p = c.path
    if (p.startsWith('/sources/workbuddy/models')) return [200, { custom: false, models: [{ id: 'workbuddy/a', name: 'A · x0.00', selected: true, recommended: true }, { id: 'workbuddy/b', name: 'B · x0.5', selected: false, recommended: false }] }]
    if (p.startsWith('/sources')) return [200, [workbuddy]]
    if (p === '/keys') return [200, [{ name: 'dsh', key: 'dshm_…abcd', createdAt: '2026-10-01' }]]
    if (p === '/stats') return [200, { byKey: {}, byModel: {} }]
    if (p === '/endpoints') return [200, { local: 'http://127.0.0.1:8317/v1' }]
    if (p === '/self') return [200, { version: '1.0.0', latest: '1.0.0', canManage: true, commands: { update: 'dsh-model update', uninstall: 'dsh-model uninstall' } }]
    return extra(c)
  }
}

const gemini = { id: 'gemini', label: 'Gemini（Google AI Studio）', kind: 'apikey', login: 'key', riskAck: false, risky: false, subscribeUrl: 'https://aistudio.google.com/apikey', pricing: { tier: 'limited', zh: '免费 key，每天有次数上限', en: 'free key with daily limits' }, loggedIn: false, enabled: false, models: 0 }

describe('settings page', () => {
  it('only starts a local CLIProxyAPI session on demand and keeps the code out of the URL', async () => {
    const calls: string[] = []
    handler = normal(c => {
      if (!c.path.startsWith('/engine/panel')) return [404, {}]
      calls.push(c.method + ' ' + c.path)
      return [200, { port: 42500, code: 'temporary-test-key', expiresAt: Date.now() + 1800000 }]
    })
    await render()
    await waitText('高级设置')
    const panel = [...container.querySelectorAll('details')].find(d => d.textContent?.includes('CLIProxyAPI 管理界面'))!
    expect(panel.open).toBe(false)
    panel.open = true
    expect(calls).toEqual([])
    await click('打开管理界面')
    await waitText('复制临时口令')
    const link = panel.querySelector('a')!
    expect(link.href).toBe('http://127.0.0.1:42500/management.html')
    expect(link.rel).toContain('noopener')
    expect(panel.innerHTML).not.toContain('temporary-test-key')
    await click('显示口令')
    expect(panel.textContent).toContain('temporary-test-key')
    await click('结束会话')
    expect(panel.querySelector('a')).toBeNull()
    expect(panel.textContent).not.toContain('temporary-test-key')
    expect(calls).toEqual(['POST /engine/panel', 'POST /engine/panel/close'])
  })

  it('service not set up: shows the set-up card, not a bare error line', async () => {
    handler = () => [503, { error: { code: 'daemon_not_configured', message: 'dsh-model daemon not configured (run dsh-model setup)' } }]
    await render()
    await waitText('一键安装')
    expect(container.textContent).toContain('npm install -g dsh-model')
  })

  it('service not running: offers repair', async () => {
    handler = () => [503, { error: { code: 'daemon_unreachable', message: 'dsh-model daemon is not running (run dsh-model repair)' } }]
    await render()
    await waitText('修复')
    expect(container.textContent).toContain('dsh-model repair')
  })

  it('normal: lists sources, keys and about; the model picker opens', async () => {
    handler = normal()
    await render()
    await waitText('WorkBuddy')
    await waitText('dsh-model 1.0.0')
    expect(container.textContent).toContain('dsh')
    await click('选模型')
    await waitText('恢复推荐')
    expect(container.textContent).toContain('已选 1 / 2')
  })

  it('data card shows where the data lives; export asks for a password twice and downloads the file (§14.58)', async () => {
    handler = normal()
    hostInfo = { running: '1.0.0', installed: '1.0.0', restart: 'desktop', home: '/u/.dsh-model', homeTarget: '/u/.dsh/dsh-model' }
    backupBodies = []
    backupReply = { name: 'dsh-model-backup-20261206.dshm-backup', data: 'AAEC' }
    const created: string[] = []
    ;(URL as unknown as { createObjectURL: () => string }).createObjectURL = () => (created.push('blob'), 'blob:x')
    ;(URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {}
    await render()
    await waitText('数据与备份')
    expect(container.textContent).toContain('/u/.dsh-model')
    expect(container.textContent).toContain('后台会自动搬到 /u/.dsh/dsh-model')
    await click('导出配置')
    const [a, b] = [...document.querySelectorAll('input[type=password]')] as HTMLInputElement[]
    const type = async (el: HTMLInputElement, v: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await type(a!, 'secret1')
    await type(b!, 'secret2')
    await click('导出并下载')
    await waitText('两次输入的密码不一样')
    await type(b!, 'secret1')
    await click('导出并下载')
    await waitText('已导出 dsh-model-backup-20261206.dshm-backup')
    expect(backupBodies[0]).toMatchObject({ action: 'export', password: 'secret1' })
    expect(created.length).toBe(1)
  })

  it('more plugins by the author: one line, opens to cards with dsh-pick and without dsh-model', async () => {
    handler = normal()
    await render()
    await waitText('本插件作者的其他作品')
    expect(container.textContent).not.toContain('dsh-checkin-all')
    await click('✦ 本插件作者的其他作品8 个▾')
    await waitText('dsh-checkin-all')
    expect(container.textContent).toContain('dsh-pick')
    const links = [...container.querySelectorAll('a')].map((x) => x.getAttribute('href'))
    expect(links).toContain('https://github.com/AIcivilization/dsh-pick')
    expect(links).not.toContain('https://github.com/AIcivilization/dsh-model')
  })

  it('turning on an API-key source without a key opens the key dialog; saving posts the key', async () => {
    const posted: unknown[] = []
    handler = (c) => {
      if (c.path === '/apikey/gemini') {
        posted.push(c.body)
        return [200, { models: 3, free: 3 }]
      }
      if (c.path.startsWith('/sources') && !c.path.includes('/models')) return [200, [workbuddy, gemini]]
      return normal()(c)
    }
    window.localStorage.clear()
    await render()
    await waitText('没在用的来源（1 个：未登录或已关闭）')
    await click('▸ 没在用的来源（1 个：未登录或已关闭）')
    const sw = container.querySelector('button[role="switch"][aria-label="Gemini（Google AI Studio）"]')!
    await act(async () => sw.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await waitText('去创建 key')
    const input = container.querySelector('input[type="password"]') as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, 'AIza-test-key-123456')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('保存')
    await act(async () => new Promise((r) => setTimeout(r, 50)))
    expect(posted).toEqual([{ key: 'AIza-test-key-123456' }])
  })

  it('updated but not restarted: shows the restart banner (button only on dsh-vps)', async () => {
    handler = normal()
    hostInfo = { running: '1.0.0', installed: '1.1.0', restart: 'desktop' }
    await render()
    await waitText('dsh-model 已更新到 1.1.0')
    expect(container.textContent).toContain('完全退出 dsh')
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === '重启 dsh')).toBe(false)
    await act(async () => root?.unmount())
    hostInfo = { running: '1.0.0', installed: '1.1.0', restart: 'vps' }
    await render()
    await waitText('重启 dsh')
  })

  it('background service older than the plugin: says it is updating, or gives the command when stuck', async () => {
    handler = normal()
    hostInfo = { running: '0.31.0', installed: '0.31.0', restart: 'vps', daemon: '0.29.0', daemonUpgrade: 'upgrading', upgradeCommand: 'sudo npm install -g dsh-model@latest && sudo dsh-model setup' }
    await render()
    await waitText('后台服务是 0.29.0，比插件（0.31.0）旧，正在自动更新')
    expect(container.textContent).not.toContain('sudo npm install')
    await act(async () => root?.unmount())
    hostInfo = { ...(hostInfo as object), daemonUpgrade: 'stuck' }
    await render()
    await waitText('自动更新没成功')
    expect(container.textContent).toContain('sudo npm install -g dsh-model@latest && sudo dsh-model setup')
  })

  it('no banner when the running code is the installed one', async () => {
    handler = normal()
    await render()
    await waitText('WorkBuddy')
    expect(container.textContent).not.toContain('已更新到')
  })

  it('recent failures: one line by default, details on click; "Got it" hides them until a newer failure', async () => {
    window.localStorage.clear()
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const fail = (at: string, kind: string, advice: string) => ({ at, model: 'workbuddy-ai/deepseek-v4.1-flash', source: 'workbuddy-ai', status: 429, code: 'model_cooldown', message: '请求过于频繁，请稍后重试。', kind, advice })
    let list = [fail('2026-10-14T01:00:00Z', 'rate', '被限流：请求太频繁'), fail('2026-10-14T01:05:00Z', 'rate', '被限流：请求太频繁'), fail('2026-10-14T01:06:00Z', 'quota', '额度用完')]
    handler = normal((c) => (c.path === '/failures' ? [200, list] : [404, {}]))
    await render()
    await waitText('▸ 最近 24 小时失败 3 次（多是限流）')
    expect(container.textContent).not.toContain('被限流：请求太频繁')
    await click('▸ 最近 24 小时失败 3 次（多是限流）')
    await waitText('被限流：请求太频繁')
    await click('知道了')
    expect(container.textContent).not.toContain('最近 24 小时失败')
    await act(async () => root?.unmount())
    list = [...list, fail('2026-10-14T02:00:00Z', 'auth', '登录过期')]
    await render()
    await waitText('▸ 最近 24 小时失败 1 次（多是登录或 key 失效）')
  })

  it('model picker: "Test" shows whether the model works', async () => {
    handler = normal((c) => (c.path === '/models/test' ? [200, { ok: true, ms: 1234, reply: '好' }] : [404, {}]))
    await render()
    await waitText('WorkBuddy')
    await click('选模型')
    await waitText('恢复推荐')
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent === '测一下')!
    await act(async () => btn.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await waitText('可用 · 1.2 秒 · 好')
  })

  it('model picker: "Test all" tests every model one by one; paid ones only after a yes (GitHub #7)', async () => {
    const tested: { model?: string; batch?: boolean }[] = []
    let synced = 0
    handler = (c) => {
      if (c.path.startsWith('/sources/workbuddy/models')) return [200, { custom: false, models: [{ id: 'workbuddy/a', name: 'A', selected: true }, { id: 'workbuddy/b', name: 'B', selected: false }, { id: 'workbuddy/c', name: 'C', selected: false, paid: true }] }]
      if (c.path === '/models/test') {
        const b = c.body as { model: string; batch?: boolean }
        tested.push(b)
        return [200, b.model === 'workbuddy/b' ? { ok: false, advice: '模型不存在', learned: true } : { ok: true, ms: 800, reply: '好' }]
      }
      if (c.path === '/models/test-done') return synced++, [200, {}]
      return normal()(c)
    }
    await render()
    await waitText('WorkBuddy')
    await click('选模型')
    await waitText('全部测一下')
    // 不同意测收费的：只测不花钱的两个
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await click('全部测一下')
    await waitText('测了 2 个，1 个可用，1 个没通', 8000)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(tested.map((t) => t.model)).toEqual(['workbuddy/a', 'workbuddy/b'])
    expect(tested.every((t) => t.batch === true)).toBe(true)
    expect(synced).toBe(1) // 测出用不了的：测完同步一次
    // 同意：收费的也测
    confirm.mockReturnValue(true)
    tested.length = 0
    await click('全部测一下')
    await waitText('测了 3 个', 10000)
    expect(tested.map((t) => t.model)).toEqual(['workbuddy/a', 'workbuddy/b', 'workbuddy/c'])
    confirm.mockRestore()
  }, 30000)

  it('first open starts the set-up by itself and shows progress (once per session)', async () => {
    handler = () => [503, { error: { code: 'daemon_not_configured', message: 'not configured' } }]
    setupReplies = [
      { running: true, output: '统一端点（引擎）\n下载引擎…', code: null },
      { running: true, output: '统一端点（引擎）\n下载引擎…\n✓ 引擎已在 127.0.0.1:8317 运行', code: null },
      { running: false, output: '统一端点（引擎）\n下载引擎…\n✓ 引擎已在 127.0.0.1:8317 运行\n✓ 完成', code: 1 },
    ]
    await render()
    // 不点按钮就开始装
    await waitText('下载引擎…')
    expect(container.textContent).toContain('进行中…')
    await waitText('没有完成（退出码 1）', 5000)
    expect(container.textContent).toContain('✓ 完成')
    // 同一会话再打开不再自动装（失败了不会循环），按钮还在
    await act(async () => root?.unmount())
    setupReplies = [{ running: false, output: 'SHOULD-NOT-RUN', code: 0 }]
    await render()
    await waitText('一键安装')
    await act(async () => new Promise((r) => setTimeout(r, 100)))
    expect(container.textContent).not.toContain('SHOULD-NOT-RUN')
  })

  it('follows a set-up already running in the background (started when dsh loaded the plugin)', async () => {
    handler = () => [503, { error: { code: 'daemon_not_configured', message: 'not configured' } }]
    setupReplies = [
      { local: true, running: true, output: '后台：下载引擎…', code: null, action: 'setup' },
      { local: true, running: true, output: '后台：下载引擎…', code: null, action: 'setup' },
      { local: true, running: false, output: '后台：下载引擎…\n✓ 完成', code: 1, action: 'setup' },
    ]
    await render()
    await waitText('后台：下载引擎…')
    await waitText('没有完成（退出码 1）', 5000)
  })

  it('shows why a background set-up failed instead of starting another one', async () => {
    handler = () => [503, { error: { code: 'daemon_not_configured', message: 'not configured' } }]
    setupReplies = [{ local: true, running: false, output: 'BG-FAILED: Bootstrap failed', code: 1, action: 'setup' }]
    await render()
    await waitText('BG-FAILED')
    expect(container.textContent).toContain('没有完成（退出码 1）')
    expect(setupBodies.every((b) => b.poll)).toBe(true)
  })

  it('does not set itself up again after the user uninstalled', async () => {
    handler = () => [503, { error: { code: 'daemon_not_configured', message: 'not configured' } }]
    setupReplies = [{ local: true, uninstalled: true, running: false, output: '', code: null }]
    await render()
    await waitText('一键安装')
    await act(async () => new Promise((r) => setTimeout(r, 100)))
    expect(setupBodies.every((b) => b.poll)).toBe(true)
  })

  it('shows 24-hour token totals and a request log whose failed rows say why', async () => {
    const now = Date.now()
    const at = (ago: number) => new Date(now - ago).toISOString()
    const d1 = { requests: 3, failures: 1, successRate: 2 / 3, avgLatencyMs: 1200, tokensPerSec: 40, lastUsedAt: at(0), lastFailureAt: at(0), inputTokens: 2000, outputTokens: 100, cachedTokens: 800, cacheHitRate: 0.4 }
    handler = normal((c) => {
      if (c.path === '/failures') return [200, [{ at: at(1000), model: 'codex/gpt-5', status: 429, kind: 'rate', advice: '限流了：稍后再试', message: 'rate limited' }]]
      if (c.path === '/requests') return [200, [
        { at: at(0), key: 'dsh', source: 'codex', model: 'codex/gpt-5', latencyMs: 300, inputTokens: 0, outputTokens: 0, cachedTokens: 0, failed: true },
        { at: at(5000), key: 'dsh', source: 'workbuddy', model: 'workbuddy/a', latencyMs: 1500, inputTokens: 1200, outputTokens: 50, cachedTokens: 600, failed: false },
      ]]
      return [404, {}]
    })
    const base = handler
    handler = (c) => (c.path === '/stats' ? [200, { total: { h1: d1, d1 }, byKey: {}, bySource: {}, byModel: { 'workbuddy/a': { source: 'workbuddy', h1: d1, d1 } } }] : base(c))
    await render()
    await waitText('请求 3 次')
    expect(container.textContent).toContain('输入 2.0k / 输出 100 tokens')
    expect(container.textContent).toContain('缓存命中 40%')
    await click('▸ 最近请求')
    await waitText('workbuddy/a')
    expect(container.textContent).toContain('失败：限流了：稍后再试')
    expect(container.textContent).toContain('1.2k / 50')
  })

  it('low quota: a notice in the shell overlay, dismissed for a day with "Got it"', async () => {
    window.localStorage.clear()
    handler = (c) => (c.path === '/usage' ? [200, [{ source: 'workbuddy-ai', label: 'WorkBuddy AI', windows: [], credits: { remaining: 50, total: 670 }, fetchedAt: new Date().toISOString() }, { source: 'workbuddy', label: 'WorkBuddy', windows: [], credits: { remaining: 3000, total: 4000 }, fetchedAt: new Date().toISOString() }]] : [404, {}])
    await render(Overlay)
    await waitText('WorkBuddy AI 积分只剩 7%（50 / 670）')
    expect(container.textContent).not.toContain('3,000')
    await click('知道了')
    expect(container.textContent).toBe('')
    await act(async () => root?.unmount())
    await render(Overlay)
    await act(async () => new Promise((r) => setTimeout(r, 50)))
    expect(container.textContent).toBe('')
  })

  it('first-use guide: offers free sources, opens the key dialog, can be hidden', async () => {
    window.localStorage.clear()
    const silicon = { ...gemini, id: 'siliconflow', label: '硅基流动', subscribeUrl: 'https://cloud.siliconflow.cn/account/ak' }
    const groq = { ...gemini, id: 'groq', label: 'Groq' }
    handler = (c) => (c.path.startsWith('/sources') && !c.path.includes('/models') ? [200, [workbuddy, gemini, silicon, groq]] : normal()(c))
    await render()
    await waitText('开始使用')
    // 只推硅基流动和 Gemini；WorkBuddy 只签到，接着也不算"已接入"
    const guide = container.textContent!.slice(container.textContent!.indexOf('开始使用'), container.textContent!.indexOf('模型已经替你挑好'))
    expect(guide).toContain('硅基流动')
    expect(guide).toContain('国内直连')
    expect(guide).not.toContain('Groq')
    expect(guide).not.toContain('WorkBuddy')
    await click('Gemini（Google AI Studio）')
    await waitText('去创建 key')
    await act(async () => root?.unmount())
    await render()
    await waitText('开始使用')
    await click('我知道了，不再显示')
    expect(container.textContent).not.toContain('开始使用')
    await act(async () => root?.unmount())
    await render()
    await waitText('WorkBuddy')
    expect(container.textContent).not.toContain('开始使用')
  })

  it('sources in use are listed; signed-out and turned-off ones are folded away (and the choice is remembered)', async () => {
    window.localStorage.clear()
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const off = { ...workbuddy, id: 'workbuddy-ai', label: 'WorkBuddy AI', enabled: false }
    handler = (c) => (c.path.startsWith('/sources') && !c.path.includes('/models') ? [200, [workbuddy, off, gemini]] : normal()(c))
    await render()
    await waitText('WorkBuddy')
    expect(container.querySelector('button[role="switch"][aria-label="WorkBuddy"]')).toBeTruthy()
    expect(container.querySelector('button[role="switch"][aria-label="WorkBuddy AI"]')).toBeNull()
    expect(container.querySelector('button[role="switch"][aria-label="Gemini（Google AI Studio）"]')).toBeNull()
    await click('▸ 没在用的来源（2 个：未登录或已关闭）')
    expect(container.querySelector('button[role="switch"][aria-label="WorkBuddy AI"]')).toBeTruthy()
    expect(container.querySelector('button[role="switch"][aria-label="Gemini（Google AI Studio）"]')).toBeTruthy()
    await act(async () => root?.unmount())
    await render()
    await waitText('收起没在用的来源（2 个：未登录或已关闭）')
  })

  it('nothing signed in yet: the signed-out list starts open', async () => {
    window.localStorage.clear()
    handler = (c) => (c.path.startsWith('/sources') && !c.path.includes('/models') ? [200, [{ ...workbuddy, loggedIn: false, enabled: false }, gemini]] : normal()(c))
    await render()
    await waitText('还没有接入任何来源')
    expect(container.querySelector('button[role="switch"][aria-label="Gemini（Google AI Studio）"]')).toBeTruthy()
  })

  it('check-in card: lists what is left, "Check in all" shows the results; auto switch is on', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const status = (results: unknown[]) => ({ auto: true, date: '2026-10-14', results, available: [{ id: 'workbuddy', label: 'WorkBuddy' }, { id: 'qoder', label: 'Qoder（国内版）' }], qoder: { configured: true, region: 'cn' } })
    handler = normal((c) => {
      if (c.path === '/checkin' && c.method === 'GET') return [200, status([])]
      if (c.path === '/checkin' && c.method === 'POST') return [200, status([{ id: 'workbuddy', label: 'WorkBuddy', state: 'signed', credit: 30, at: 'x' }, { id: 'qoder', label: 'Qoder（国内版）', state: 'already', at: 'x' }])]
      return [404, {}]
    })
    await render()
    await waitText('还没签：WorkBuddy、Qoder（国内版）')
    expect((container.querySelector('input[type="checkbox"]') as HTMLInputElement | null)?.checked).toBe(true)
    await click('一键签到')
    await waitText('今日已完成签到：WorkBuddy、Qoder（国内版）')
    expect(container.textContent).toContain('WorkBuddy：成功 +30 积分')
    expect(container.textContent).toContain('Qoder（国内版）：今天已签过')
  })

  it('check-in card: an expired Trae sign-in gets "Open <app>" and "Check in again" right on the failed row (§14.60)', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const calls: { path: string; body?: unknown }[] = []
    const failed = { id: 'trae:1056', label: 'Trae（…1056）', state: 'failed', message: 'Trae 查询签到状态失败（code 1001）', advice: 'Trae 登录过期：这个账号是从本机「TRAE SOLO CN」读到的', relogin: { action: 'app', app: 'TRAE SOLO CN', openable: true }, at: 'x' }
    const status = { auto: true, date: '2026-12-08', results: [{ id: 'trae', label: 'Trae（…4041）', state: 'signed', credit: 200, at: 'x' }, failed], available: [{ id: 'trae', label: 'Trae（…4041）', ignorable: true }, { id: 'trae:1056', label: 'Trae（…1056）', ignorable: true }], qoder: { configured: true } }
    const stopped = { ...status, results: status.results.slice(0, 1), available: status.available.slice(0, 1), ignored: [{ key: 'trae:1056', label: 'Trae（…1056）' }] }
    handler = normal((c) => {
      if (c.path.startsWith('/checkin')) calls.push({ path: `${c.method} ${c.path}`, body: c.body })
      if (c.path === '/checkin/ignore') return [200, (c.body as { key?: string }).key ? status : stopped]
      if (c.path === '/checkin/open-app') return [200, { opened: 'TRAE SOLO CN' }]
      if (c.path === '/checkin/manual') return [200, []]
      if (c.path === '/checkin') return [200, status]
      return [404, {}]
    })
    await render()
    // 详情自动展开，按钮就在失败那一行
    await waitText('打开 TRAE SOLO CN 重新登录')
    await click('打开 TRAE SOLO CN 重新登录')
    await waitText('已打开「TRAE SOLO CN」')
    expect(calls.find((x) => x.path === 'POST /checkin/open-app')?.body).toEqual({ id: 'trae:1056' })
    await click('重新签到')
    await new Promise((r) => setTimeout(r, 50))
    expect(calls.some((x) => x.path === 'POST /checkin')).toBe(true)
    // 不再签这个账号：不弹确认框（dsh 里 confirm 可能直接当成取消），点了就发 id，详情里出现「恢复」
    window.confirm = () => false
    const row = [...container.querySelectorAll('div')].find((d) => d.textContent?.startsWith('Trae（…1056）：失败') && d.querySelector('button'))!
    await act(async () => [...row.querySelectorAll('button')].find((b) => b.textContent === '不再签')!.click())
    await waitText('不再签：')
    expect(calls.find((x) => x.path === 'POST /checkin/ignore')?.body).toEqual({ id: 'trae:1056' })
    await click('恢复')
    await new Promise((r) => setTimeout(r, 50))
    expect(calls.filter((x) => x.path === 'POST /checkin/ignore').at(-1)?.body).toEqual({ key: 'trae:1056' })
  })

  it('check-in card: expired MiniMax and Raccoon sign-ins offer "Sign in again" (§14.60)', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const calls: { path: string; body?: unknown }[] = []
    const session = { id: 'mm-1', source: 'minimax-checkin', kind: 'device', status: 'pending', url: 'https://account.minimax.io/oauth-authorize?user_code=ABCD-1234', userCode: 'ABCD-1234', needsPaste: false, startedAt: 'x' }
    const status = {
      auto: true, date: '2026-12-19',
      results: [
        { id: 'minimax', label: 'MiniMax Code', state: 'failed', message: 'refresh token 已经失效，需要重新登录 MiniMax Code', advice: 'MiniMax Code 登录过期：点「重新登录」', relogin: { action: 'minimax' }, at: 'x' },
        { id: 'xiaohuanxiong', label: '商汤小浣熊', state: 'failed', message: '小浣熊的 xhx_token 已到期（签发起 30 天有效）', advice: '商汤小浣熊的登录失效：点「重新登录」', relogin: { action: 'manual', kind: 'xiaohuanxiong' }, at: 'x' },
      ],
      available: [{ id: 'minimax', label: 'MiniMax Code', ignorable: true }, { id: 'xiaohuanxiong', label: '商汤小浣熊', ignorable: true }],
      qoder: { configured: true },
    }
    handler = normal((c) => {
      if (c.path.startsWith('/checkin') || c.path.startsWith('/login')) calls.push({ path: `${c.method} ${c.path}`, body: c.body })
      if (c.path === '/checkin/minimax') return [200, { login: session }]
      if (c.path === '/login/mm-1') return [200, session]
      if (c.path === '/checkin/manual' && c.method === 'GET') return [200, [{ id: 'xiaohuanxiong', label: '商汤小浣熊', how: '复制 xhx_token', custom: false, fields: [{ key: 'xhx_token', label: 'xhx_token' }], accounts: [{ id: '1', name: '' }] }]]
      if (c.path === '/checkin/manual/xiaohuanxiong') return [200, status]
      if (c.path === '/checkin') return [200, status]
      return [404, {}]
    })
    await render()
    // 两条失败项都自动展开了，各自带「重新登录」
    await waitText('MiniMax Code 登录过期')
    const again = [...container.querySelectorAll('button')].filter((b) => b.textContent?.trim() === '重新登录')
    expect(again).toHaveLength(2)
    // MiniMax：点重新登录 → 设备码登录弹窗
    await act(async () => again[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await waitText('ABCD-1234')
    expect(calls.some((x) => x.path === 'POST /checkin/minimax')).toBe(true)
    await click('关闭')
    // 小浣熊：点重新登录 → 直接打开填 xhx_token 的弹窗，只有一个账号时替换它
    const again2 = [...container.querySelectorAll('button')].filter((b) => b.textContent?.trim() === '重新登录')
    await act(async () => again2.at(-1)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await waitText('手动填签到凭据')
    const input = container.querySelector('input[aria-label="xhx_token"]') as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, 'new-xhx-token')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('保存')
    await new Promise((r) => setTimeout(r, 50))
    expect(calls.find((x) => x.path === 'POST /checkin/manual/xiaohuanxiong')?.body).toEqual({ fields: { xhx_token: 'new-xhx-token' }, id: '1' })
  })

  it('Tripo re-login requires an explicit Studio site and replaces only the failed account', async () => {
    const posted: unknown[] = []
    const accounts = [{ id: '1', name: '主号' }, { id: '2', name: '小号' }]
    const fields = [
      { key: 'region', label: 'Tripo Studio', options: [{ value: 'cn', label: 'studio.tripo3d.com' }, { value: 'global', label: 'studio.tripo3d.ai' }] },
      { key: 'session', label: 'ory_kratos_session' },
    ]
    const item = { id: 'tripo:2', label: 'Tripo AI（小号）' }
    const status = {
      auto: true, date: '2026-12-31', qoder: { configured: false }, available: [item],
      results: [{ ...item, state: 'failed', message: '登录已过期', relogin: { action: 'manual', kind: 'tripo', accountId: '2' } }],
    }
    handler = normal((c) => {
      if (c.path === '/checkin') return [200, status]
      if (c.path === '/checkin/manual') return [200, [{ id: 'tripo', label: 'Tripo AI', fields, accounts }]]
      if (c.path === '/checkin/manual/tripo') {
        posted.push(c.body)
        return [200, { ...status, results: [{ ...item, state: 'signed', credit: 150 }] }]
      }
      return [404, {}]
    })
    await render()
    await waitText('登录已过期')
    await click('重新登录')
    await waitText('studio.tripo3d.ai')
    const input = container.querySelector('input[aria-label="ory_kratos_session"]') as HTMLInputElement
    expect(input.type).toBe('password')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'new-session')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const site = container.querySelector('select[aria-label="Tripo Studio"]') as HTMLSelectElement
    expect(site.value).toBe('')
    expect([...container.querySelectorAll('button')].find((b) => b.textContent === '保存')?.disabled).toBe(true)
    await act(async () => {
      site.value = 'global'
      site.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click('保存')
    await waitText('Tripo AI（小号）：成功 +150 积分')
    expect(posted).toEqual([{ fields: { region: 'global', session: 'new-session' }, id: '2' }])
  })

  it('check-in card: WorkBuddy source and CodeArts expired sign-ins also offer "Sign in again"', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const calls: string[] = []
    const wbSession = { id: 'wb-1', source: 'workbuddy', kind: 'link', status: 'pending', url: 'https://copilot.tencent.com/login?x=1', needsPaste: false, startedAt: 'x' }
    const caSession = { id: 'ca-1', source: 'codearts-checkin', kind: 'link', status: 'pending', url: 'https://auth.huaweicloud.com/oauth?x=1', needsPaste: false, startedAt: 'x' }
    const status = {
      auto: true, date: '2026-12-19',
      results: [
        { id: 'workbuddy', label: 'WorkBuddy', state: 'failed', message: 'HTTP 401', advice: 'WorkBuddy 登录过期：点「重新登录」', relogin: { action: 'source' }, at: 'x' },
        { id: 'codearts', label: '华为 CodeArts', state: 'failed', message: '华为云临时凭据已失效', advice: '华为 CodeArts 登录过期：点「重新登录」', relogin: { action: 'codearts' }, at: 'x' },
      ],
      available: [{ id: 'workbuddy', label: 'WorkBuddy', ignorable: true }, { id: 'codearts', label: '华为 CodeArts', ignorable: true }],
      qoder: { configured: true },
    }
    const base = normal((c) => {
      if (c.path === '/checkin/codearts') return [200, { login: caSession }]
      if (c.path === '/checkin') return [200, status]
      return [404, {}]
    })
    handler = (c) => {
      if (c.path.startsWith('/checkin') || c.path.startsWith('/sources') || c.path.startsWith('/login')) calls.push(`${c.method} ${c.path}`)
      if (c.path === '/sources/workbuddy/login') return [200, { login: wbSession }]
      if (c.path === '/login/wb-1') return [200, wbSession]
      if (c.path === '/login/ca-1') return [200, caSession]
      return base(c)
    }
    await render()
    await waitText('华为 CodeArts 登录过期')
    const again = [...container.querySelectorAll('button')].filter((b) => b.textContent?.trim() === '重新登录')
    expect(again).toHaveLength(2)
    await act(async () => again[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await waitText('打开授权页')
    expect(calls).toContain('POST /sources/workbuddy/login')
    await click('关闭')
    const again2 = [...container.querySelectorAll('button')].filter((b) => b.textContent?.trim() === '重新登录')
    await act(async () => again2.at(-1)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await waitText('打开授权页')
    expect(calls).toContain('POST /checkin/codearts')
  })

  it('check-in card: every item can be stopped, including "no check-in today" and not-yet ones (§14.61)', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const calls: { path: string; body?: unknown }[] = []
    const status = { auto: true, date: '2026-12-08', results: [{ id: 'doubao', label: '豆包', state: 'none', message: '没有每日签到', at: 'x' }], available: [{ id: 'doubao', label: '豆包', ignorable: true }, { id: 'qoder', label: 'Qoder', ignorable: true }], qoder: { configured: true } }
    handler = normal((c) => {
      if (c.path.startsWith('/checkin')) calls.push({ path: `${c.method} ${c.path}`, body: c.body })
      if (c.path === '/checkin/manual') return [200, []]
      if (c.path === '/checkin/ignore') return [200, { ...status, results: [], available: [], qoder: { configured: false }, ignored: [{ key: 'doubao:1', label: '豆包' }] }]
      if (c.path === '/checkin') return [200, status]
      return [404, {}]
    })
    await render()
    await click('详情')
    await waitText('豆包：今天没有签到活动')
    expect(container.textContent).toContain('Qoder：今天还没签')
    window.confirm = () => false
    const stops = [...container.querySelectorAll('button')].filter((b) => b.textContent === '不再签')
    expect(stops.length).toBe(2)
    await act(async () => stops[0]!.click())
    await waitText('不再签：')
    expect(calls.find((x) => x.path === 'POST /checkin/ignore')?.body).toEqual({ id: 'doubao' })
    // 全停掉了，小入口里也能恢复
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === '恢复')).toBe(true)
  })

  it('check-in notice: shows today once, with failures called out', async () => {
    window.localStorage.clear()
    handler = (c) => (c.path === '/checkin' ? [200, { auto: true, date: '2026-10-14', results: [{ id: 'workbuddy', label: 'WorkBuddy', state: 'signed', credit: 30, at: 'x' }, { id: 'qoder', label: 'Qoder', state: 'failed', message: '令牌过期', at: 'x' }], available: [], qoder: { configured: true } }] : [404, {}])
    await render(CheckinOverlay)
    await waitText('dsh-model：有签到没成功')
    expect(container.textContent).toContain('Qoder：失败：令牌过期')
    await click('知道了')
    expect(container.textContent).toBe('')
  })

  it('check-in notice: once a day, even when the results change later that day (§14.47)', async () => {
    window.localStorage.clear()
    const today = (results: unknown[]) => ({ auto: true, date: '2026-11-21', results, available: [], qoder: { configured: true } })
    handler = (c) => (c.path === '/checkin' ? [200, today([{ id: 'workbuddy', label: 'WorkBuddy', state: 'signed', at: 'x' }])] : [404, {}])
    await render(CheckinOverlay)
    await waitText('dsh-model：今日签到完成')
    // 一弹出就记下了：没点「知道了」也算
    expect(window.localStorage.getItem('dsh-model.checkinSeen')).toBe('2026-11-21')
    await act(async () => root?.unmount())
    // 当天再打开、又有一家签好：不再弹
    handler = (c) => (c.path === '/checkin' ? [200, today([{ id: 'workbuddy', label: 'WorkBuddy', state: 'signed', at: 'x' }, { id: 'qoder', label: 'Qoder', state: 'signed', at: 'x' }])] : [404, {}])
    await render(CheckinOverlay)
    await new Promise((r) => setTimeout(r, 50))
    expect(container.textContent).toBe('')
    await act(async () => root?.unmount())
    // 旧版本存的「日期:各家状态」也按日期认
    window.localStorage.setItem('dsh-model.checkinSeen', '2026-11-21:workbuddy=signed')
    await render(CheckinOverlay)
    await new Promise((r) => setTimeout(r, 50))
    expect(container.textContent).toBe('')
  })

  it('Qoder dialog links to the token page of the chosen edition', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    handler = normal((c) => (c.path === '/checkin' ? [200, { auto: true, date: '2026-10-14', results: [], available: [{ id: 'workbuddy', label: 'WorkBuddy' }], qoder: { configured: false } }] : [404, {}]))
    await render()
    await waitText('+ 添加 Qoder')
    await click('+ 添加 Qoder')
    await waitText('去 Qoder 国内版创建 ↗')
    const link = () => [...container.querySelectorAll('a')].find((a) => a.textContent?.startsWith('去 Qoder'))!
    expect(link().getAttribute('href')).toBe('https://qoder.com.cn/account/integrations')
    const intl = [...container.querySelectorAll('input[type="radio"]')][1] as HTMLInputElement
    await act(async () => intl.click())
    expect(link().getAttribute('href')).toBe('https://qoder.com/account/integrations')
  })

  it('combos: lists the chain; a new combo is built from the dropdown and saved in order', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const posted: unknown[] = []
    const models = [
      { id: 'gpt-5', name: 'gpt-5 · 订阅', group: 'codex', groupLabel: 'Codex' },
      { id: 'workbuddy/a', name: 'A · x0.00', group: 'workbuddy', groupLabel: 'WorkBuddy' },
    ]
    let combos = [{ id: 'main', name: '主力', models: ['gpt-5', 'workbuddy/a', 'gone/x'] }]
    handler = normal((c) => {
      if (c.path === '/combos' && c.method === 'GET') return [200, { combos, models }]
      if (c.path === '/combos' && c.method === 'POST') {
        posted.push(c.body)
        combos = [...combos, { id: 'c1', name: '备用', models: (c.body as { models: string[] }).models }]
        return [200, combos[1]]
      }
      return [404, {}]
    })
    await render()
    await waitText('combo/main')
    expect(container.textContent).toContain('Codex · gpt-5 → WorkBuddy · A → gone/x')
    await click('新建组合')
    await waitText('加一个模型…')
    const setValue = async (el: HTMLInputElement | HTMLSelectElement, v: string) => {
      const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v)
      await act(async () => el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })))
    }
    await setValue(container.querySelector('input[aria-label="组合名字"]') as HTMLInputElement, '备用')
    await setValue(container.querySelector('select[aria-label="加一个模型"]') as HTMLSelectElement, 'workbuddy/a')
    await setValue(container.querySelector('select[aria-label="加一个模型"]') as HTMLSelectElement, 'gpt-5')
    expect(container.textContent).toContain('1.WorkBuddy · A · x0.00')
    await click('保存')
    await waitText('combo/c1')
    expect(posted).toEqual([{ name: '备用', models: ['workbuddy/a', 'gpt-5'] }])
  })

  it('free quota: shows the pool and quotas, opts a charging quota in with a cap, accepts a discovery, adds a custom source', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const posts: { path: string; body: unknown }[] = []
    const overview = {
      catalogUpdatedAt: '2026-11-13',
      summary: { connected: 2, missing: 1, checkinConnected: 1, checkinMissing: 0, poolModels: { auto: 2, smart: 1, fast: 1 } },
      entries: [
        { id: 'ms', kind: 'api', name: '魔搭每天免费调用', amount: '每天约 2000 次', cycle: 'daily', charges: false, gates: [], url: 'https://modelscope.cn/', source: 'modelscope', status: 'connected' },
        { id: 'ds', kind: 'api', name: '百炼新人额度', amount: '每个模型 100 万', cycle: 'once', charges: true, gates: ['用完自动转付费'], url: 'https://bailian.test/', source: 'dashscope', status: 'optin' },
        { id: 'sc', kind: 'api', name: '超算互联网 1 亿 Token', amount: '1 亿', cycle: 'once', charges: true, gates: [], until: '2026-12-31', url: 'https://www.scnet.cn/', source: 'scnet', status: 'missing' },
        { id: 'ck', kind: 'checkin', name: 'Trae 每天签到', amount: '每天 100', cycle: 'daily', charges: false, gates: [], url: 'https://www.trae.cn/', checkin: 'trae', status: 'connected' },
      ],
      pool: [{ tier: 'auto', models: [{ alias: 'modelscope/Qwen3-235B', source: 'modelscope', cycle: 'daily', charges: false }, { alias: 'ollama/llama', source: 'ollama', cycle: 'local', charges: false }] }, { tier: 'smart', models: [] }, { tier: 'fast', models: [] }],
      custom: [],
      discoveries: [{ id: 'model:siliconflow/new-free', kind: 'model', source: 'siliconflow', model: 'new-free', at: 'x', title: 'siliconflow 上新了免费模型 new-free' }],
      config: {},
    }
    handler = normal((c) => {
      if (c.path === '/free' && c.method === 'GET') return [200, overview]
      if (c.method === 'POST' && (c.path.startsWith('/free/') || c.path === '/custom-sources')) {
        posts.push({ path: c.path, body: c.body })
        return [200, c.path === '/custom-sources' ? { id: 'custom-mine', models: 3, free: 0 } : { ...overview, discoveries: c.path === '/free/discovery' ? [] : overview.discoveries }]
      }
      return [404, {}]
    })
    await render()
    await waitText('现有 2 个模型')
    // 免费池里已有模型：卡片默认收起，只留醒目的「🆓 免费池」一行和新发现的提示
    expect(container.textContent).toContain('🆓 免费池')
    expect(container.textContent).toContain('1 条新发现')
    expect(container.textContent).not.toContain('百炼新人额度')
    // 点「🆓 免费池」直接展开并显示顺序
    await click('🆓 免费池')
    await waitText('free/auto')
    // 免费池清单说人话：来源 · 模型 · 为什么算免费
    expect(container.textContent).toContain('1.modelscope · modelscope/Qwen3-235B')
    expect(container.textContent).toContain('free/auto（全部，强的在前）')
    // 收起再展开（点标题）
    await click('▾ 免费额度')
    expect(container.textContent).not.toContain('百炼新人额度')
    expect(container.textContent).toContain('▸ 免费额度1 条新发现')
    const header = [...container.querySelectorAll('button')].find((x) => x.textContent?.startsWith('▸ 免费额度'))!
    await act(async () => header.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    // 额度列表默认收起：点「各家免费额度」展开，并记住
    expect(container.textContent).toContain('共 3 份 · 1 份还没领')
    expect(container.textContent).not.toContain('百炼新人额度')
    const listBtn = [...container.querySelectorAll('button')].find((x) => x.textContent?.startsWith('▸ 各家免费额度'))!
    await act(async () => listBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await waitText('百炼新人额度')
    expect(window.localStorage.getItem('dsh-model.freeListOpen')).toBe('1')
    expect(window.localStorage.getItem('dsh-model.freeOpen')).toBe('1')
    expect(container.textContent).toContain('还有 1 份可领')
    // 不换算成钱（§14.39）
    expect(container.textContent).not.toContain('¥60')
    expect(container.textContent).toContain('1 亿')
    expect(container.textContent).toContain('会扣钱，没放进池')
    // 已在签的签到条目默认收起
    expect(container.textContent).not.toContain('Trae 每天签到')
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('2,000,000')
    await click('放进免费池…')
    expect(prompt).toHaveBeenCalled()
    expect(posts.at(-1)).toEqual({ path: '/free/optin', body: { source: 'dashscope', capTokens: 2000000 } })
    await click('加进免费池')
    expect(posts.at(-1)).toEqual({ path: '/free/discovery', body: { id: 'model:siliconflow/new-free', accept: true } })
    await click('+ 手动添加来源')
    await waitText('任何 OpenAI 兼容的服务都行')
    const setValue = async (el: HTMLInputElement, v: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v)
      await act(async () => el.dispatchEvent(new Event('input', { bubbles: true })))
    }
    const inputs = [...container.querySelectorAll('input')].filter((i) => /名字，如：某某平台|api\.example\.com|API key/.test(i.placeholder))
    await setValue(inputs.find((i) => i.placeholder.startsWith('名字'))!, '我的平台')
    await setValue(inputs.find((i) => i.placeholder.includes('example'))!, 'https://api.mine.test/v1')
    await setValue(inputs.find((i) => i.placeholder === 'API key')!, 'sk-abcdefgh')
    const saveBtns = [...container.querySelectorAll('button')].filter((b) => b.textContent === '保存')
    await act(async () => saveBtns.at(-1)!.click())
    await new Promise((r) => setTimeout(r, 20))
    expect(posts.at(-1)).toEqual({ path: '/custom-sources', body: { name: '我的平台', baseUrl: 'https://api.mine.test/v1', key: 'sk-abcdefgh', free: true, cycle: 'daily' } })
    prompt.mockRestore()
  })

  it('free pool: filters by source and name, reviews the exact batch, and retries without losing the selection (#9)', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    window.localStorage.removeItem('dsh-model.freeOpen')
    const model = (source: string, model: string) => ({ source, model, alias: `${source}/${model}`, label: source === 'sf' ? '硅基流动' : '魔搭' })
    const a = model('sf', 'org/Qwen1')
    const b = model('sf', 'org/Qwen2')
    const c = model('ms', 'org/Qwen1')
    const more = Array.from({ length: 51 }, (_, i) => model('ms', `other-${i}`))
    const overview = {
      catalogUpdatedAt: '2026-12-17', entries: [], discoveries: [], config: {},
      summary: { connected: 2, missing: 0, checkinConnected: 0, checkinMissing: 0, poolModels: { auto: 0 } },
      pool: [], members: [], addable: [...more, a, c, b],
    }
    const posts: unknown[] = []
    handler = normal((call) => {
      if (call.path === '/free') return [200, overview]
      if (call.path === '/free/model' && call.method === 'POST') {
        posts.push(call.body)
        if (posts.length === 1) return [400, { error: { message: '暂时无法保存' } }]
        if (posts.length === 2) return [200, { ...overview, members: [a, b], userAdded: [a, b], addable: [...more, c] }]
        return [200, { ...overview, config: { exclude: [a.alias, b.alias] } }]
      }
      return [404, {}]
    })
    await render()
    await waitText('按来源管理免费池')
    const setFilter = async (el: HTMLInputElement | HTMLSelectElement, value: string) => {
      const select = el instanceof HTMLSelectElement
      Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, value)
      await act(async () => el.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true })))
    }
    const search = container.querySelector<HTMLInputElement>('input[aria-label="搜索来源或模型"]')!
    const filter = container.querySelector<HTMLSelectElement>('select[aria-label="筛选来源"]')!
    const box = (alias: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${alias}"]`)
    expect(box(a.alias)).toBeNull()
    await click('全选筛选结果')
    expect(container.textContent).toContain('已选 54 / 54')
    await click('取消全选')
    await click('显示更多（还有 4 个）')
    expect(box(a.alias)).toBeTruthy()
    await setFilter(search, ' QWEN ')
    await click('全选筛选结果')
    expect(container.textContent).toContain('已选 3 / 3')
    await setFilter(filter, 'sf')
    expect(box(c.alias)).toBeNull()
    expect(container.textContent).toContain('已选 0 / 2')
    await act(async () => box(a.alias)!.click())
    await act(async () => box(b.alias)!.click())
    await click('批量加入免费池')
    const dialog = container.querySelector('[role=dialog]')!
    expect(dialog.textContent).toContain('没有核实')
    expect(dialog.textContent).toContain(a.alias)
    expect(dialog.textContent).toContain(b.alias)
    expect(dialog.textContent).not.toContain(c.alias)
    await click('取消')
    expect(posts).toEqual([])
    await click('批量加入免费池')
    await click('已核对价格，确认加入')
    await waitText('暂时无法保存')
    expect(container.textContent).toContain('已选 2 / 2')
    await click('批量加入免费池')
    await click('已核对价格，确认加入')
    const aliases = [a.alias, b.alias]
    expect(posts).toEqual([{ aliases, on: true }, { aliases, on: true }])
    expect(container.textContent).toContain('已添加 2 个模型')
    expect(filter.value).toBe('')
    expect(box(c.alias)).toBeTruthy()
    await click('池内模型（2）')
    expect(container.textContent).toContain('已选 0 / 2')
    await click('全选筛选结果')
    await click('批量移出免费池')
    await click('确认移出')
    expect(posts).toHaveLength(3)
    expect(posts[2]).toEqual({ aliases, on: false })
    expect(container.textContent).toContain('已移出 2 个模型')
    await click('自己加模型进免费池（54）')
    await setFilter(container.querySelector<HTMLInputElement>('input[aria-label="搜索来源或模型"]')!, 'sf/org/Qwen2')
    await click('放回')
    await click('已核对价格，确认加入')
    expect(posts[3]).toEqual({ alias: b.alias, on: true })
  })

  it('free pool: deduplicates tiers on older daemons, and includes inactive manual models and removed local models', async () => {
    window.localStorage.setItem('dsh-model.freeOpen', '1')
    const local = { source: 'ollama', model: 'same', label: 'Ollama', alias: 'ollama/same' }
    const manual = { source: 'sf', model: 'same', label: '硅基流动', alias: 'sf/same', warning: { reason: 'priced', input: 1, output: 2, at: new Date().toISOString() } }
    const overview = {
      catalogUpdatedAt: '2026-12-17', entries: [], discoveries: [], config: { exclude: ['ollama/other'] },
      summary: { connected: 1, missing: 0, checkinConnected: 0, checkinMissing: 0, poolModels: { auto: 1 } },
      pool: [{ tier: 'auto', models: [local] }, { tier: 'fast', models: [local] }], userAdded: [manual],
    }
    handler = normal((c) => c.path === '/free' ? [200, overview] : [404, {}])
    await render()
    await waitText('池内模型（2）')
    expect(container.textContent).toContain('暂不可用')
    const search = container.querySelector<HTMLInputElement>('input[aria-label="搜索来源或模型"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '硅基')
    await act(async () => search.dispatchEvent(new Event('input', { bubbles: true })))
    expect(container.textContent).toContain('已选 0 / 1')
    expect(container.querySelector('input[aria-label="ollama/same"]')).toBeNull()
    await click('自己加模型进免费池（1）')
    expect(container.textContent).toContain('官网价格页显示收费')
    expect(container.querySelector('input[aria-label="ollama/other"]')).toBeTruthy()
  })

  it('free pool money guard: a paid-balance drop shows up in the card and in the shell; confirm-first quotas ask before joining', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    window.localStorage.setItem('dsh-model.freeOpen', '1')
    window.localStorage.setItem('dsh-model.freeListOpen', '1')
    const posts: { path: string; body: unknown }[] = []
    const overview = {
      catalogUpdatedAt: '2026-11-17',
      summary: { connected: 2, missing: 0, checkinConnected: 0, checkinMissing: 0, poolModels: { auto: 1, smart: 1, fast: 0 } },
      entries: [
        { id: 'sf', kind: 'api', name: '硅基流动免费模型', amount: '长期', cycle: 'forever', charges: false, gates: [], url: 'https://x/', source: 'siliconflow', status: 'spent' },
        { id: 'gq', kind: 'api', name: 'Groq 免费 key', amount: '每天', cycle: 'daily', charges: false, gates: [], url: 'https://x/', source: 'groq', status: 'confirm', confirm: '我的 Groq 账户是免费档' },
        { id: 'ms', kind: 'api', name: '魔搭每天免费调用', amount: '每天', cycle: 'daily', charges: false, gates: [], url: 'https://x/', source: 'modelscope', status: 'suspect', suspectReason: '连续 3 天只有失败、没有一次成功', verifiedDays: 65, fresh: 'warn', health: { ok: 0, fail: 9 } },
        { id: 'sn', kind: 'api', name: '日日新公测积分', amount: '公测', cycle: 'daily', charges: false, gates: [], url: 'https://x/', source: 'sensenova', status: 'checkin', brand: 'sensetime', related: [{ id: 'ck', kind: 'checkin', name: '小浣熊每天签到', status: 'connected' }] },
      ],
      pool: [{ tier: 'auto', models: [{ alias: 'modelscope/q', source: 'modelscope', cycle: 'daily', charges: false }] }, { tier: 'smart', models: [] }, { tier: 'fast', models: [] }],
      custom: [], discoveries: [], config: {},
      alerts: [{ id: 'spent:siliconflow:t', source: 'siliconflow', label: '硅基流动', from: 50, to: 49.2, at: 't' }],
    }
    handler = normal((c) => {
      if (c.path === '/free' && c.method === 'GET') return [200, overview]
      if (c.method === 'POST' && c.path.startsWith('/free/')) { posts.push({ path: c.path, body: c.body }); return [200, { ...overview, alerts: [] }] }
      return [404, {}]
    })
    await render()
    await waitText('硅基流动 的充值余额从 ¥50 变成了 ¥49.2')
    expect(container.textContent).toContain('充值余额变少了，已移出')
    expect(container.textContent).toContain('今天还没签到，签上才进池')
    expect(container.textContent).toContain('同一家还有：小浣熊每天签到（在签）')
    await click('▸ 免费池规则（公开透明）')
    expect(container.textContent).toContain('收费模型永远不会自己进池')
    expect(container.textContent).toContain('可能失效了，已移出免费池')
    expect(container.textContent).toContain('核实于 65 天前，待重新核实')
    expect(container.textContent).toContain('最近 7 天：成功 0 次 · 失败 9 次')
    expect(container.textContent).toContain('原因：连续 3 天只有失败、没有一次成功')
    await click('这家不再放进免费池')
    expect(posts.at(-1)).toEqual({ path: '/free/spent', body: { source: 'siliconflow', action: 'exclude' } })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    await click('确认后放进池…')
    expect(confirm.mock.calls[0]![0]).toContain('我的 Groq 账户是免费档')
    expect(posts.at(-1)).toEqual({ path: '/free/confirm', body: { source: 'groq', on: true } })
    confirm.mockRestore()
    await click('再试一次')
    expect(posts.at(-1)).toEqual({ path: '/free/retry', body: { source: 'modelscope' } })
    await act(async () => root?.unmount())
    await render(SpentOverlay)
    await waitText('硅基流动：¥50 → ¥49.2，已移出免费池')
    await click('知道了')
    expect(container.textContent).not.toContain('已移出免费池')
  })

  it('see the spending: composer readout for dsh-model models, 24-hour bill, who answered in the free pool', async () => {
    const spend = (model?: string) => ({
      window: '24h',
      classes: { free: { requests: 12, tokens: 30000 }, credits: { requests: 0, tokens: 0 }, paid: { requests: 2, tokens: 5000 }, local: { requests: 0, tokens: 0 }, mixed: { requests: 0, tokens: 0 }, subscription: { requests: 3, tokens: 9000 } },
      paid: [{ model: 'deepseek/deepseek-chat', requests: 2, tokens: 5000 }],
      ...(model === 'free/auto' ? { model: { id: 'free/auto', cost: 'free', name: '🆓 免费池 · 自动（推荐）', requests: 5, tokens: 1000, last: { answered: 'modelscope/Qwen/Qwen3-235B', at: new Date().toISOString(), tried: 1 } } } : {}),
      ...(model === 'deepseek/deepseek-chat' ? { model: { id: 'deepseek/deepseek-chat', cost: 'paid', name: 'deepseek-chat · 计费', requests: 2, tokens: 5000 } } : {}),
    })
    const routes = [{ at: new Date().toISOString(), route: 'free/auto', tried: [{ model: 'siliconflow/Qwen/Qwen3-8B', status: 429, reason: 'rate limit' }], answered: 'modelscope/Qwen/Qwen3-235B', firstByteMs: 820, totalMs: 4000 }]
    handler = normal((c) => {
      if (c.path.startsWith('/spend')) return [200, spend(decodeURIComponent((c.path.split('model=')[1] || '')))]
      if (c.path === '/routes') return [200, routes]
      return [404, {}]
    })
    // 选的不是 dsh-model 的模型：什么都不显示
    const proj = (provider: string, model: string) => ({ useProjection: () => ({ lastUsed: { provider, model } }) })
    container = document.createElement('div')
    document.body.appendChild(container)
    await act(async () => { root = createRoot(container); root.render(createElement(ComposerSpend, proj('deepseek', 'deepseek-v4'))) })
    await act(async () => new Promise((r) => setTimeout(r, 30)))
    expect(container.textContent).toBe('')
    await act(async () => root?.render(createElement(ComposerSpend, proj('dsh-model-free', 'free/auto'))))
    await waitText('🆓 上次：modelscope · Qwen/Qwen3-235B')
    await click('🆓 上次：modelscope · Qwen/Qwen3-235B')
    await waitText('换过 1 次')
    expect(container.textContent).toContain('首字 820ms')
    expect(container.textContent).toContain('花钱的：deepseek · deepseek-chat 2 次')
    await act(async () => root?.render(createElement(ComposerSpend, proj('dsh-model-deepseek', 'deepseek/deepseek-chat'))))
    await waitText('计费 · 24 小时 2 次')
  })

  it('gift-credit-first paid models explain themselves; the panel switches the dsh list to free models only', async () => {
    const posted: unknown[] = []
    let freeOnly = false
    const info = () => ({
      window: '24h', freeOnly,
      classes: { free: { requests: 2, tokens: 30000 }, credits: { requests: 0, tokens: 0 }, paid: { requests: 17, tokens: 580000 }, local: { requests: 0, tokens: 0 }, mixed: { requests: 0, tokens: 0 }, subscription: { requests: 0, tokens: 0 } },
      paid: [{ model: 'siliconflow/deepseek-ai/DeepSeek-V4.1-Flash', requests: 17, tokens: 580000 }],
      model: { id: 'siliconflow/deepseek-ai/DeepSeek-V4.1-Flash', cost: 'paid', giftFirst: true, name: 'deepseek-ai/DeepSeek-V4.1-Flash · 计费 · 先扣赠送额度', requests: 17, tokens: 580000, inputTokens: 575715, cachedTokens: 542208, outputTokens: 4162 },
    })
    handler = normal((c) => {
      if (c.path.startsWith('/spend')) return [200, info()]
      if (c.path === '/routes') return [200, []]
      if (c.path === '/dsh/free-only') { posted.push(c.body); freeOnly = (c.body as { on: boolean }).on; return [200, info()] }
      return [404, {}]
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    await act(async () => { root = createRoot(container); root.render(createElement(ComposerSpend, { useProjection: () => ({ lastUsed: { provider: 'dsh-model-siliconflow', model: 'siliconflow/deepseek-ai/DeepSeek-V4.1-Flash' } }) })) })
    await waitText('计费 · 24 小时 17 次')
    await click('计费 · 24 小时 17 次')
    await waitText('先扣赠送额度')
    expect(container.textContent).toContain('其中缓存 54 万')
    const box = [...container.querySelectorAll('input[type=checkbox]')][0] as HTMLInputElement
    await act(async () => box.click())
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    expect(posted).toEqual([{ on: true, model: 'siliconflow/deepseek-ai/DeepSeek-V4.1-Flash' }])
  })

  it('models dsh cannot use: listed with the reason, restorable, rejected keys called out', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const posts: { path: string; body: unknown }[] = []
    const view = { showBroken: false, broken: [{ model: 'siliconflow/deepseek-ai/DeepSeek-R1-0528-Qwen3-8B', reason: 'no_tools', message: '该模型不支持函数调用', at: 'x' }], badKeys: [{ source: 'openrouter', label: 'OpenRouter', message: 'Missing Authentication header', at: 'x' }], maxTokens: 1 }
    handler = normal((c) => {
      if (c.path === '/models/health' && c.method === 'GET') return [200, view]
      if (c.method === 'POST' && c.path.startsWith('/models/')) { posts.push({ path: c.path, body: c.body }); return [200, { ...view, broken: [] }] }
      return [404, {}]
    })
    await render()
    await waitText('在 dsh 里用不了的：1 个模型、1 家 key 不对')
    const head = [...container.querySelectorAll('button')].find((x) => x.textContent?.startsWith('▸ 在 dsh 里用不了的'))!
    await act(async () => head.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.textContent).toContain('不支持工具调用（dsh 每次都要用工具）')
    expect(container.textContent).toContain('OpenRouter：key 不对（请求被拒）')
    await click('恢复')
    expect(posts.at(-1)).toEqual({ path: '/models/health/restore', body: { model: 'siliconflow/deepseek-ai/DeepSeek-R1-0528-Qwen3-8B' } })
  })

  it('usage: expiring credits are called out; a used-up plan gets a badge with the time back', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const soon = new Date(Date.now() + (5 * 60 + 2) * 60000).toISOString()
    const later = new Date(Date.now() + (2 * 60 + 30) * 60000).toISOString()
    const wb = { ...workbuddy, usage: { source: 'workbuddy', windows: [], credits: { remaining: 3643, total: 3643, label: 'credits', next: { amount: 200, at: soon, renews: false } }, fetchedAt: 'x' } }
    const codex = { ...workbuddy, id: 'codex', label: 'Codex', kind: 'engine', pricing: { tier: 'paid', zh: '需付费', en: 'paid' }, usage: { source: 'codex', windows: [{ id: '5h', label: '5h', usedPercent: 100, resetAt: later }], fetchedAt: 'x' } }
    handler = (c) => (c.path.startsWith('/sources') ? [200, [wb, codex]] : normal()(c))
    await render()
    await waitText('200 积分 5 小时 2 分后到期，先用这些')
    expect(container.textContent).toMatch(/已用完 · 2 小时 (29|30) 分后恢复/)
  })

  it('check-in accounts: lists extra accounts, removes one, adds a WorkBuddy account through a login link', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const calls: string[] = []
    let accounts = { workbuddy: [{ uid: '42', label: 'WorkBuddy 国内版（小号）' }], qoder: [{ id: '1', label: 'Qoder（国内版）', region: 'cn' }, { id: '2', label: 'Qoder（工作 · 国内版）', region: 'cn' }] }
    const status = () => ({ auto: true, date: '2026-10-29', results: [{ id: 'workbuddy:42', label: 'WorkBuddy（小号）', state: 'signed', credit: 100, at: 'x' }], available: [{ id: 'workbuddy:42', label: 'WorkBuddy（小号）' }, { id: 'qoder', label: 'Qoder（国内版）' }, { id: 'qoder:2', label: 'Qoder（工作 · 国内版）' }], qoder: { configured: true, region: 'cn' }, accounts })
    handler = normal((c) => {
      calls.push(`${c.method} ${c.path}`)
      if (c.path === '/checkin' && c.method === 'GET') return [200, status()]
      if (c.path === '/checkin/qoder/2' && c.method === 'DELETE') {
        accounts = { ...accounts, qoder: accounts.qoder.slice(0, 1) }
        return [200, status()]
      }
      if (c.path === '/checkin/workbuddy' && c.method === 'POST') return [200, { login: { id: 'wbc-1', source: 'workbuddy-checkin', kind: 'link', status: 'pending', url: 'https://www.workbuddy.cn/auth?x=1', needsPaste: false, startedAt: 'x' } }]
      if (c.path.startsWith('/login/')) return [200, { id: 'wbc-1', status: 'pending', url: 'https://www.workbuddy.cn/auth?x=1', needsPaste: false }]
      return [404, {}]
    })
    window.confirm = () => true
    await render()
    await waitText('还没签')
    await click('详情')
    await waitText('签到账号（同一家可以加几个账号）')
    expect(container.textContent).toContain('Qoder（工作 · 国内版）')
    const row = [...container.querySelectorAll('div')].find((d) => d.textContent === 'Qoder（工作 · 国内版）删除')!
    await act(async () => row.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await waitText('+ 再加一个 Qoder 账号')
    expect(calls).toContain('DELETE /checkin/qoder/2')
    await click('+ 添加 WorkBuddy 国内版账号')
    await waitText('WorkBuddy 国内版签到账号')
    expect(calls).toContain('POST /checkin/workbuddy')
    expect(container.innerHTML).toContain('https://www.workbuddy.cn/auth?x=1')
  })

  it('Doubao: the dialog explains how to copy the cookie and posts it', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const posted: unknown[] = []
    const status = { auto: true, date: '2026-10-29', results: [], available: [{ id: 'qoder', label: 'Qoder（国内版）' }], qoder: { configured: true, region: 'cn' }, accounts: { workbuddy: [], qoder: [{ id: '1', label: 'Qoder（国内版）', region: 'cn' }], doubao: [] } }
    handler = normal((c) => {
      if (c.path === '/checkin' && c.method === 'GET') return [200, status]
      if (c.path === '/checkin/doubao') { posted.push(c.body); return [200, status] }
      return [404, {}]
    })
    await render()
    await waitText('还没签')
    await click('详情')
    await click('+ 添加豆包')
    await waitText('添加豆包签到（实验）')
    expect(container.textContent).toContain('飞书企业账号不行')
    expect(container.textContent).toContain('Request Headers')
    const input = container.querySelector('input[aria-label="Cookie"]') as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Cookie: sessionid=abc; sid_tt=def')
    await act(async () => input.dispatchEvent(new Event('input', { bubbles: true })))
    await click('保存')
    expect(posted).toEqual([{ cookie: 'Cookie: sessionid=abc; sid_tt=def' }])
  })

  it('check-in card lists what can still be set up here, and exports accounts with a code', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const status = { auto: true, date: '2026-10-29', results: [], available: [{ id: 'workbuddy', label: 'WorkBuddy' }], qoder: { configured: false }, accounts: { workbuddy: [], qoder: [], doubao: [] }, missing: [{ id: 'qoder', label: 'Qoder', action: 'qoder' }, { id: 'doubao', label: '豆包', action: 'doubao' }, { id: 'trae', label: 'Trae', reason: '这台没装 Trae：要在装了 Trae 的电脑上签' }] }
    handler = normal((c) => {
      if (c.path === '/checkin' && c.method === 'GET') return [200, status]
      if (c.path === '/checkin/export') return [200, { text: 'dshm-checkin:v1:abc', code: 'K7P2-QX9M', counts: { qoder: 1, doubao: 0 } }]
      return [404, {}]
    })
    await render()
    await waitText('这台还能签：')
    expect(container.textContent).toContain('Trae（这台没装 Trae：要在装了 Trae 的电脑上签）')
    expect([...container.querySelectorAll('button')].filter((b) => b.textContent === '+ 添加')).toHaveLength(2)
    await click('详情')
    await click('复制签到账号到另一台机器')
    await waitText('K7P2-QX9M')
    expect(container.textContent).toContain('1 个 Qoder、0 个豆包')
    expect((container.querySelector('textarea[aria-label="导出的文本"]') as HTMLTextAreaElement).value).toBe('dshm-checkin:v1:abc')
  })

  it('custom check-in service: copies the AI prompt, shows where credentials will go before import, then asks for its credentials', async () => {
    window.localStorage.setItem('dsh-model.guideDone', '1')
    const status = { auto: true, date: '2026-11-13', results: [], available: [{ id: 'workbuddy', label: 'WorkBuddy' }], qoder: { configured: false }, accounts: { workbuddy: [], qoder: [], doubao: [] }, missing: [] }
    const posted: unknown[] = []
    handler = normal((c) => {
      if (c.path === '/checkin' && c.method === 'GET') return [200, status]
      if (c.path === '/checkin/manual') return [200, [{ id: 'kuake', label: '夸克', how: '填 Cookie', custom: true, fields: [{ key: 'cookie', label: 'cookie' }], accounts: [] }]]
      if (c.path === '/checkin/custom' && c.method === 'GET') return [200, { services: [], prompt: '我想给 dsh-model 加一个新的签到服务。' }]
      if (c.path === '/checkin/custom' && c.method === 'POST') return posted.push(c.body), [200, { id: 'kuake', targets: ['pan.quark.cn'], services: [{ id: 'kuake', label: '夸克', targets: ['pan.quark.cn'] }], prompt: 'p' }]
      return [404, {}]
    })
    await render()
    await click('详情')
    await click('+ 自定义签到服务')
    await waitText('复制提示词')
    const ta = container.querySelector('textarea[aria-label="JSON"]') as HTMLTextAreaElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      set.call(ta, JSON.stringify({ id: 'kuake', name: '夸克', checkin: { method: 'POST', url: 'https://pan.quark.cn/api/sign', headers: { cookie: '{{cookie}}' } } }))
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await waitText('会把你填的凭据发给：pan.quark.cn')
    await click('导入')
    // 导入后直接打开「手动填签到凭据」，选好这个服务
    await waitText('手动填签到凭据')
    expect(posted).toHaveLength(1)
    expect((container.querySelector('select[aria-label="服务"]') as HTMLSelectElement).value).toBe('kuake')
  })
})
