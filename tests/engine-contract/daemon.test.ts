// 契约测试：真引擎（管理接口打开）+ 守护进程核心
// 来源列表、引擎 device 登录会话（拿链接与码后取消）、key 热生效、用量记录被统计到正确的 key 与来源。

import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createBridge } from '../../src/bridge/server.js'
import { Daemon } from '../../src/daemon/core.js'
import { listModels, waitHealthy } from '../../src/engine/client.js'
import { writeEngineConfig } from '../../src/engine/config.js'
import type { PanelSession } from '../../src/engine/panel.js'
import { activateVersion, currentBinary, installVersion, loadManifest, platformTarget } from '../../src/engine/install.js'
import { addKey, saveKeys, type KeyStore } from '../../src/keys.js'
import { defaultConfig, saveConfig, saveState } from '../../src/state.js'
import { findFreePort } from '../../src/util/port.js'
import { tempCtx } from '../unit/helpers.js'

const CACHE = join(__dirname, '..', '.cache')

describe('daemon core against a real engine', () => {
  let engine: ChildProcess | undefined
  let bridge: ReturnType<typeof createBridge> | undefined
  let daemon: Daemon
  let port = 0
  let dshKey = ''
  const saved = { ...process.env }

  beforeAll(async () => {
    process.env.DSH_MODEL_NO_APP_DISCOVERY = '1'
    const t = await tempCtx()
    process.env.DSH_MODEL_HOME = t.ctx.paths.home
    const manifest = await loadManifest()
    const asset = manifest.assets[platformTarget()]!
    const file = join(CACHE, asset.file)
    if (!existsSync(file)) {
      await mkdir(CACHE, { recursive: true })
      { const tmp = `${file}.${process.pid}.${Date.now()}.part`; await writeFile(tmp, Buffer.from(await (await fetch(asset.url)).arrayBuffer())); await rename(tmp, file) }
    }
    t.ctx.env.DSH_MODEL_ENGINE_ARCHIVE = file
    await installVersion(t.ctx, manifest.version, asset)
    await activateVersion(t.ctx, manifest.version)

    port = await findFreePort(20100 + Math.floor(Math.random() * 300))
    const config = { ...defaultConfig(), port }
    const keys: KeyStore = { keys: [] }
    dshKey = addKey(keys, 'dsh').key
    await saveConfig(t.ctx, config)
    await saveKeys(t.ctx, keys)
    await saveState(t.ctx, { engine: { versions: [manifest.version] } })

    // 一个 fake 的 OpenAI 兼容上游（经 bridge 形式挂上）用来产生用量记录
    const bport = await findFreePort(20500 + Math.floor(Math.random() * 200))
    bridge = createBridge({
      port: bport,
      secret: 'dshb_s',
      onCombo: (id, raw, res, signal) => daemon.runCombo(id, raw, res, signal),
      comboIds: async () => (await daemon.combos()).combos.map((c) => c.id),
      variants: [
        {
          key: 'cn',
          label: 'WorkBuddy',
          store: { resolve: async () => ({}) as never, status: async () => ({ state: 'signed-in' }) as never },
          catalog: { current: () => [{ id: 'm1', name: 'M1' }] as never },
          client: {
            chatStream: async () =>
              ({ ok: true, response: new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 7, total_tokens: 10 } })}\n\ndata: [DONE]\n\n`) }) as never,
          },
        },
      ],
    })
    await bridge.ready
    await writeFile(join(t.ctx.paths.home, 'bridge.json'), JSON.stringify({ port: bport, secret: 'dshb_s' }))
    await mkdir(join(t.ctx.paths.home, 'workbuddy'), { recursive: true })
    await writeFile(join(t.ctx.paths.home, 'workbuddy', 'catalog-cn.json'), JSON.stringify({ variant: 'workbuddy', label: 'WorkBuddy', key: 'cn', prefix: 'workbuddy', signedIn: true, updatedAt: new Date().toISOString(), models: [{ id: 'm1', name: 'M1', contextWindow: 1000, maxTokens: 100, supportsImages: false }] }))

    await mkdir(t.ctx.paths.auth, { recursive: true })
    await writeEngineConfig(t.ctx, config, keys)
    engine = spawn(currentBinary(t.ctx), ['-config', t.ctx.paths.engineYaml], { cwd: t.ctx.paths.home, stdio: 'ignore' })
    expect(await waitHealthy(port, 15_000)).toBe(true)
    daemon = new Daemon(t.ctx)
    await daemon.start()
  }, 120_000)

  afterAll(async () => {
    await daemon?.stop()
    engine?.kill('SIGTERM')
    await bridge?.close()
    process.env = saved
  })

  it('lists every source; engine sources start signed out', async () => {
    const list = await daemon.sources()
    expect(list.map((s) => s.id)).toEqual(['workbuddy', 'workbuddy-ai', 'codex', 'claude', 'kimi', 'xai', 'meta', 'antigravity', 'devin', 'ollama', 'lmstudio', 'gemini', 'groq', 'openrouter', 'siliconflow', 'zhipu', 'spark', 'qianfan', 'ark', 'minimax', 'modelarts', 'modelscope', 'hunyuan', 'dashscope', 'moonshot', 'stepfun', 'mistral', 'nvidia', 'deepseek', 'cloudflare', 'scnet', 'ling', 'tokenhub', 'intern', 'sensenova', 'kilo', 'zenmux', 'orcarouter', 'sambanova', 'huggingface', 'ollama-cloud', 'amd-tokenlab', 'teleai', 'custom', 'opencode'])
    expect(list.find((s) => s.id === 'kimi')).toMatchObject({ loggedIn: false, enabled: false })
    expect(list.find((s) => s.id === 'workbuddy')).toMatchObject({ loggedIn: true, enabled: true, models: 1 })
  })

  it('keeps the bridge control secret out of the native editor', async () => {
    const open = await daemon.handle('POST', '/engine/panel', {}, new URLSearchParams())
    expect(open.status).toBe(200)
    const { port, code } = open.body as PanelSession
    try {
      const api = 'http://127.0.0.1:' + port + '/v8/management/config'
      const headers = { Authorization: 'Bearer ' + code, 'content-type': 'application/json' }
      const yaml = await (await fetch(api + '.yaml', { headers })).text()
      expect(yaml).not.toContain('dshb_s')
      expect(yaml).toContain('dsh-model-internal-bridge-key')
      const config = await (await fetch(api, { headers })).json()
      const providers = config['api-keys']['openai-compatibility']
      expect(JSON.stringify(providers)).not.toContain('dshb_s')
      const moved = { ...providers[0], 'base-url': 'https://example.org' }
      const r = await fetch(api + '/api-keys/openai-compatibility', { method: 'PUT', headers, body: JSON.stringify([moved]) })
      expect(r.status).toBe(409)
    } finally {
      await daemon.handle('POST', '/engine/panel/close', { port }, new URLSearchParams())
    }
  })

  it('enabling a signed-out device source starts a login with a link and code; it can be cancelled', async () => {
    const r = await daemon.enable('kimi')
    expect(r.enabled).toBe(false)
    expect(r.login).toMatchObject({ source: 'kimi', kind: 'device', status: 'pending', needsPaste: false })
    expect(r.login!.url).toMatch(/^https:\/\/www\.kimi\.com\//)
    expect(r.login!.userCode).toBeTruthy()
    expect(daemon.cancelSession(r.login!.id)).toBe(true)
    expect(daemon.session(r.login!.id)?.status).toBe('cancelled')
  }, 30_000)

  it('callback-style sources ask for a paste; risky ones need acknowledgement first', async () => {
    const claude = await daemon.enable('claude')
    expect(claude.riskNotice).toBeTruthy()
    // Codex 走引擎自带的 device code（要连 OpenAI，不在这里测）；Devin 仍是回调式
    const devin = await daemon.enable('devin')
    expect(devin.login).toMatchObject({ source: 'devin', needsPaste: true })
    daemon.cancelSession(devin.login!.id)
  }, 30_000)

  it('a key added through the daemon works immediately (hot reload)', async () => {
    const { key } = await daemon.addKey('laptop')
    let okNow = false
    for (let i = 0; i < 20 && !okNow; i++) {
      okNow = await listModels(port, key).then(() => true, () => false)
      if (!okNow) await new Promise((r) => setTimeout(r, 250))
    }
    expect(okNow).toBe(true)
  }, 30_000)

  it('a custom OpenAI-compatible service: a wrong key is refused; the right one serves its models through the engine', async () => {
    const fport = await findFreePort(20800 + Math.floor(Math.random() * 100))
    const fake = createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer sk-test-12345678') {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"message":"bad key"}}')
        return
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'fake-1', object: 'model' }] }))
        return
      }
      req.resume()
      req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'fake-1', choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })))
    })
    await new Promise<void>((r) => fake.listen(fport, '127.0.0.1', () => r()))
    try {
      await expect(daemon.setSourceKey('custom', 'sk-wrong-12345678', `http://127.0.0.1:${fport}/v1`)).rejects.toMatchObject({ code: 'key_rejected' })
      expect(await daemon.setSourceKey('custom', 'sk-test-12345678', `http://127.0.0.1:${fport}/v1`)).toEqual({ models: 1, free: 0 })
      let served = false
      for (let i = 0; i < 60 && !served; i++) {
        served = (await listModels(port, dshKey).catch(() => [])).some((m) => m.id === 'custom/fake-1')
        if (!served) await new Promise((r) => setTimeout(r, 250))
      }
      expect(served).toBe(true)
      const chat = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${dshKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'custom/fake-1', messages: [{ role: 'user', content: 'ping' }] }) })
      expect(chat.status).toBe(200)
      expect(((await chat.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message.content).toBe('pong')
      expect((await daemon.sources()).find((x) => x.id === 'custom')).toMatchObject({ loggedIn: true, enabled: true, models: 1 })
      await daemon.logout('custom')
      let gone = false
      for (let i = 0; i < 60 && !gone; i++) {
        gone = !(await listModels(port, dshKey).catch(() => [])).some((m) => m.id === 'custom/fake-1')
        if (!gone) await new Promise((r) => setTimeout(r, 250))
      }
      expect(gone).toBe(true)
    } finally {
      fake.close()
    }
  }, 60_000)

  it('test a model: a working one reports the reply and time; an unknown one reports why', async () => {
    const good = await daemon.testModel('workbuddy/m1')
    expect(good.ok).toBe(true)
    expect(good.reply).toBe('hi')
    expect(good.ms).toBeGreaterThanOrEqual(0)
    const bad = await daemon.testModel('nope/missing-model')
    expect(bad.ok).toBe(false)
    expect(bad.advice).toBeTruthy()
  }, 60_000)

  it('collects usage records per key and source', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${dshKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'workbuddy/m1', messages: [{ role: 'user', content: 'x' }] }) })
    expect(res.status).toBe(200)
    let snap = daemon.statsSnapshot()
    for (let i = 0; i < 20 && !snap.bySource.workbuddy; i++) {
      await new Promise((r) => setTimeout(r, 500))
      snap = daemon.statsSnapshot()
    }
    // 前面的测试也用 dsh 的 key 调过：custom/fake-1 一次、「测一下」workbuddy/m1 一次（未知模型被引擎直接拒，不记用量）
    expect(snap.byKey.dsh?.d1.requests).toBeGreaterThanOrEqual(3)
    expect(snap.bySource.workbuddy?.d1.requests).toBeGreaterThanOrEqual(2)
    expect(snap.bySource.custom?.d1.requests).toBe(1)
  }, 30_000)

  it('a combo saved through the daemon reaches dsh models and falls over from a rate-limited model', async () => {
    const fport = await findFreePort(20900 + Math.floor(Math.random() * 90))
    const fake = createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'busy-1', object: 'model' }] }))
        return
      }
      req.resume()
      req.on('end', () => res.writeHead(429, { 'content-type': 'application/json' }).end('{"error":{"message":"rate limit"}}'))
    })
    await new Promise<void>((r) => fake.listen(fport, '127.0.0.1', () => r()))
    const waitFor = async (pred: (ids: string[]) => boolean) => {
      for (let i = 0; i < 60; i++) {
        if (pred((await listModels(port, dshKey).catch(() => [])).map((m) => m.id))) return true
        await new Promise((r) => setTimeout(r, 250))
      }
      return false
    }
    try {
      await daemon.setSourceKey('custom', 'sk-test-12345678', `http://127.0.0.1:${fport}/v1`)
      expect(await waitFor((ids) => ids.includes('custom/busy-1'))).toBe(true)
      await expect(daemon.saveCombo(null, { name: 'x', models: ['custom/busy-1', 'nope/none'] })).rejects.toMatchObject({ code: 'bad_combo' })
      const c = await daemon.saveCombo(null, { name: 'Main', models: ['custom/busy-1', 'workbuddy/m1'] })
      expect(c.id).toBe('main')
      expect(await waitFor((ids) => ids.includes('combo/main'))).toBe(true)
      expect((await daemon.combos()).models.some((m) => m.id === 'combo/main')).toBe(false)
      const chat = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${dshKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'combo/main', messages: [{ role: 'user', content: 'ping' }] }) })
      expect(chat.status).toBe(200)
      expect(((await chat.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message.content).toBe('hi')
      await daemon.deleteCombo('main')
      expect(await waitFor((ids) => !ids.includes('combo/main'))).toBe(true)
      await daemon.logout('custom')
    } finally {
      fake.close()
    }
  }, 90_000)

  it('the free pool routes free/auto past a rate-limited free source, cools it down, and never takes charging models', async () => {
    const mk = (status: number, model: string) => {
      const srv = createServer((req, res) => {
        if (req.url === '/v1/models') {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] }))
          return
        }
        req.resume()
        req.on('end', () => {
          if (status === 429) res.writeHead(429, { 'content-type': 'application/json' }).end('{"error":{"message":"rate limit"}}')
          else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model, choices: [{ index: 0, message: { role: 'assistant', content: 'free-ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
        })
      })
      return srv
    }
    const busy = mk(429, 'busy-70b')
    const good = mk(200, 'good-8b')
    const bp = await findFreePort(21000 + Math.floor(Math.random() * 90))
    const gp = await findFreePort(21100 + Math.floor(Math.random() * 90))
    await new Promise<void>((r) => busy.listen(bp, '127.0.0.1', () => r()))
    await new Promise<void>((r) => good.listen(gp, '127.0.0.1', () => r()))
    const waitFor = async (pred: (ids: string[]) => boolean) => {
      for (let i = 0; i < 60; i++) {
        if (pred((await listModels(port, dshKey).catch(() => [])).map((m) => m.id))) return true
        await new Promise((r) => setTimeout(r, 250))
      }
      return false
    }
    try {
      // 每天重置的排在长期免费的前面：busy 先被试到
      const a = await daemon.addCustomSource({ name: 'Busy', baseUrl: `http://127.0.0.1:${bp}/v1`, key: 'sk-test-busy-1234', free: true, cycle: 'daily' })
      const g = await daemon.addCustomSource({ name: 'Good', baseUrl: `http://127.0.0.1:${gp}/v1`, key: 'sk-test-good-1234', free: true, cycle: 'forever' })
      expect([a.id, g.id]).toEqual(['custom-busy', 'custom-good'])
      expect(await waitFor((ids) => ids.includes('free/auto') && ids.includes('custom-busy/busy-70b'))).toBe(true)
      const before = await daemon.freeOverview()
      const aliases = ['custom-busy/busy-70b', 'custom-good/good-8b']
      expect(before.pool.find((p) => p.tier === 'auto')!.models.map((m) => m.alias)).toEqual(aliases)
      // 两家一起移出后，直连模型仍在，免费池下线。一起放回后仍按原来的顺序尝试。
      const toggle = (on: boolean) => daemon.handle('POST', '/free/model', { aliases, on }, new URLSearchParams())
      expect((await toggle(false)).status).toBe(200)
      expect(await waitFor((ids) => aliases.every((a) => ids.includes(a)) && !ids.includes('free/auto'))).toBe(true)
      expect((await toggle(true)).status).toBe(200)
      expect(await waitFor((ids) => ids.includes('free/auto'))).toBe(true)
      const chat = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${dshKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'free/auto', messages: [{ role: 'user', content: 'ping' }] }) })
      expect(chat.status).toBe(200)
      expect(((await chat.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message.content).toBe('free-ok')
      // 看得见（§14.35）：记下了试过谁、为什么换、最后谁回答的
      await new Promise((r) => setTimeout(r, 100))
      const route = daemon.recentRoutes(1)[0]!
      expect(route).toMatchObject({ route: 'free/auto', answered: 'custom-good/good-8b' })
      expect(route.tried).toEqual([expect.objectContaining({ model: 'custom-busy/busy-70b', status: 429, reason: 'rate limit' })])
      expect(route.firstByteMs).toBeGreaterThanOrEqual(0)
      // 手动加的、勾了免费的：模型名写「免费」
      expect((await daemon.spend('custom-good/good-8b')).model).toMatchObject({ cost: 'free' })
      // busy 回了 429：冷却到北京时间次日 0 点，之后不再先试它
      const after = await daemon.freeOverview()
      expect(after.pool.find((p) => p.tier === 'auto')!.models.map((m) => m.alias)).toEqual(['custom-good/good-8b'])
      // 手动加的、没勾免费的来源不进池
      expect(after.pool.flatMap((p) => p.models).some((m) => m.alias.startsWith('custom/'))).toBe(false)
      expect((await daemon.sources()).some((s) => s.id === 'custom-good' && s.label === 'Good')).toBe(true)
      await daemon.logout('custom-busy')
      await daemon.logout('custom-good')
      expect(await waitFor((ids) => !ids.includes('free/auto'))).toBe(true)
    } finally {
      busy.close()
      good.close()
    }
  }, 90_000)

  it('"Test" catches a model dsh cannot use (no tool calls) and takes it out of the dsh list (§14.42)', async () => {
    const port2 = await findFreePort(21300 + Math.floor(Math.random() * 90))
    const srv = createServer((req, res) => {
      if (req.url === '/v1/models') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'notool-8b', object: 'model' }, { id: 'good-8b', object: 'model' }] }))
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const b = JSON.parse(raw || '{}') as { model?: string; tools?: unknown[] }
        if (b.model === 'dsh-model-key-check-no-such-model') return void res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"message":"model not found"}}')
        if (b.model === 'notool-8b' && b.tools?.length) return void res.writeHead(400, { 'content-type': 'application/json' }).end('{"code":20037,"message":"该模型不支持函数调用。","data":null}')
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: b.model, choices: [{ index: 0, message: { role: 'assistant', content: '好' }, finish_reason: 'stop' }] }))
      })
    })
    await new Promise<void>((r) => srv.listen(port2, '127.0.0.1', () => r()))
    const waitFor = async (pred: (ids: string[]) => boolean) => {
      for (let i = 0; i < 60; i++) {
        if (pred((await listModels(port, dshKey).catch(() => [])).map((m) => m.id))) return true
        await new Promise((r) => setTimeout(r, 250))
      }
      return false
    }
    try {
      const a = await daemon.addCustomSource({ name: 'Tools', baseUrl: `http://127.0.0.1:${port2}/v1`, key: 'sk-test-tools-1234', free: true, cycle: 'daily' })
      expect(await waitFor((ids) => ids.includes(`${a.id}/notool-8b`))).toBe(true)
      const t = await daemon.testModel(`${a.id}/notool-8b`)
      expect(t.ok).toBe(false)
      expect(t.advice).toMatch(/工具|tool/)
      expect(await waitFor((ids) => !ids.includes(`${a.id}/notool-8b`) && ids.includes(`${a.id}/good-8b`))).toBe(true)
      expect((await daemon.modelHealthView()).broken.map((b) => b.model)).toContain(`${a.id}/notool-8b`)
      await daemon.restoreModel(`${a.id}/notool-8b`)
      expect(await waitFor((ids) => ids.includes(`${a.id}/notool-8b`))).toBe(true)
      expect((await daemon.testModel(`${a.id}/good-8b`)).ok).toBe(true)
      await daemon.logout(a.id)
    } finally {
      srv.close()
    }
  }, 90_000)

  it('the full check tests free models like dsh does, takes out what cannot work, and never tests paid ones (§14.43)', async () => {
    const port3 = await findFreePort(21400 + Math.floor(Math.random() * 90))
    const seen: string[] = []
    const srv = createServer((req, res) => {
      if (req.url === '/v1/models') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'nt-8b', object: 'model' }, { id: 'ok-8b', object: 'model' }] }))
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const b = JSON.parse(raw || '{}') as { model?: string; tools?: unknown[] }
        if (b.model === 'dsh-model-key-check-no-such-model') return void res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"message":"model not found"}}')
        seen.push(String(b.model))
        if (b.model === 'nt-8b' && b.tools?.length) return void res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"tool use is not supported for this model"}}')
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: b.model, choices: [{ index: 0, message: { role: 'assistant', content: '好' }, finish_reason: 'stop' }] }))
      })
    })
    await new Promise<void>((r) => srv.listen(port3, '127.0.0.1', () => r()))
    try {
      // 免费（勾了「免费额度」）的来源：自动测
      const a = await daemon.addCustomSource({ name: 'Sweep', baseUrl: `http://127.0.0.1:${port3}/v1`, key: 'sk-test-sweep-1234', free: true, cycle: 'daily' })
      await daemon.sweepModels(a.id)
      const v = await daemon.modelHealthView()
      expect(v.broken.map((b) => b.model)).toContain(`${a.id}/nt-8b`)
      expect(v.lastSweep).toMatchObject({ checked: 2, ok: 1, broken: 1 })
      // 收费的来源：一个都不自动测
      const before = seen.length
      const p = await daemon.addCustomSource({ name: 'Paid', baseUrl: `http://127.0.0.1:${port3}/v1`, key: 'sk-test-paid-1234' })
      await daemon.sweepModels(p.id)
      expect(seen.length).toBe(before)
      expect((await daemon.modelHealthView()).lastSweep).toMatchObject({ checked: 0, paidSkipped: 2 })
      await daemon.logout(a.id)
      await daemon.logout(p.id)
    } finally {
      srv.close()
    }
  }, 120_000)
})
