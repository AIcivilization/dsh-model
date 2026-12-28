// Real CLIProxyAPI, isolated DSH profile and local OpenAI-compatible upstream.
// No user secrets, running services, paid endpoints or real chat data are used.
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import YAML from 'yaml'
import { expect, it, vi } from 'vitest'
import { Daemon } from '../../src/daemon/core.js'
import { repair } from '../../src/commands/service.js'
import { readRef } from '../../src/dsh/credentials.js'
import { readProvider, type ProviderSpec } from '../../src/dsh/patch.js'
import { waitHealthy } from '../../src/engine/client.js'
import { writeEngineConfig } from '../../src/engine/config.js'
import { installVersion, loadManifest, platformTarget, versionBinary } from '../../src/engine/install.js'
import { loadMgmt } from '../../src/engine/mgmt.js'
import { panelMarker } from '../../src/engine/merge.js'
import type { PanelSession } from '../../src/engine/panel.js'
import { addKey, saveKeys, type KeyStore } from '../../src/keys.js'
import { defaultConfig, saveConfig } from '../../src/state.js'
import { exists, readText } from '../../src/util/fs.js'
import { findFreePort } from '../../src/util/port.js'
import { tempCtx } from '../unit/helpers.js'

it('native panel → engine → dsh profile → chat, including restart and removal', async () => {
  const { ctx, root, profileDir } = await tempCtx({ DSH_MODEL_NO_APP_DISCOVERY: '1' })
  const config = { ...defaultConfig(), port: await findFreePort(22400 + Math.floor(Math.random() * 300)) }
  const keys: KeyStore = { keys: [] }
  const client = addKey(keys, 'dsh').key
  const daemon = new Daemon(ctx)
  let child: ChildProcess | undefined
  const stopEngine = async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
  }
  let received: unknown
  const upstream = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    received = { path: req.url, key: req.headers.authorization, model: JSON.parse(Buffer.concat(chunks).toString()).model }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'test', object: 'chat.completion', model: 'orig-9', choices: [{ index: 0, message: { role: 'assistant', content: 'panel-ok' }, finish_reason: 'stop' }] }))
  })
  try {
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const upstreamPort = (upstream.address() as { port: number }).port
    const manifest = await loadManifest()
    const asset = manifest.assets[platformTarget()]!
    const file = join(__dirname, '..', '.cache', asset.file)
    if (await exists(file)) ctx.env.DSH_MODEL_ENGINE_ARCHIVE = file
    await installVersion(ctx, manifest.version, asset)
    await mkdir(ctx.paths.auth, { recursive: true })
    await saveConfig(ctx, config)
    await saveKeys(ctx, keys)
    await writeEngineConfig(ctx, config, keys)
    const startEngine = async () => {
      child = spawn(versionBinary(ctx, manifest.version), ['-config', ctx.paths.engineYaml], { cwd: ctx.paths.home, stdio: 'ignore' })
      expect(await waitHealthy(config.port, 15_000)).toBe(true)
    }
    await startEngine()
    const handle = (path: string) => daemon.handle('POST', path, {}, new URLSearchParams())
    const opened = await handle('/engine/panel')
    expect(opened.status).toBe(200)
    const session = opened.body as PanelSession
    const origin = 'http://127.0.0.1:' + session.port
    const api = origin + '/v8/management'
    const headers = { Authorization: 'Bearer ' + session.code, 'content-type': 'application/json' }
    const patch = (value: unknown) => fetch(api + '/config', { method: 'PATCH', headers, body: JSON.stringify(value) })
    const page = await fetch(origin + '/management.html')
    expect(page.status).toBe(200)
    expect((await page.text()).toLowerCase()).toContain('<html')
    expect((await fetch(api + '/config')).status).toBe(401)
    expect((await fetch(api + '/config', { headers: { ...headers, Origin: 'https://example.org' } })).status).toBe(403)
    expect((await fetch(origin + '/control/keys', { headers })).status).toBe(404)
    expect((await fetch(origin + '/v1/models', { headers: { Authorization: 'Bearer ' + client } })).status).toBe(200)
    const raw = await (await fetch(api + '/config.yaml', { headers })).text()
    expect(raw).not.toContain((await loadMgmt(ctx))!.secret)
    const revision = async () => {
      const r = await fetch(api + '/config', { headers })
      await r.body?.cancel()
      const etag = r.headers.get('etag')
      expect(etag).toBeTruthy()
      return etag!
    }
    const old = await revision()
    expect(await exists(panelMarker(ctx))).toBe(false)
    // A device flow polls the local state endpoint, with no config write.
    await fetch(api + '/oauth/status?state=local-test', { headers })
    expect(await exists(panelMarker(ctx))).toBe(true)
    expect((await patch({ server: { host: '0.0.0.0' } })).status).toBe(409)
    expect((await patch({ access: { 'api-keys': [] } })).status).toBe(409)
    const native = { name: 'demo', 'base-url': 'http://127.0.0.1:' + upstreamPort + '/v1',
      keys: [{ 'api-key': 'test-upstream' }], models: Array.from({ length: 10 }, (_, i) => ({ name: 'orig-' + i, alias: 'native/test-' + i })) }
    expect((await patch({ access: { 'api-keys': [client, 'test-native-access'] }, routing: { strategy: 'round-robin' } })).ok).toBe(true)
    // Same conditional request as the official provider editor.
    const save = (etag: string) => fetch(api + '/config/api-keys/openai-compatibility', {
      method: 'PUT', headers: { ...headers, 'If-Match': etag }, body: JSON.stringify([native]),
    })
    expect([409, 412]).toContain((await save(old)).status)
    expect((await save(await revision())).ok).toBe(true)
    const provider = async () => readProvider(await readText(join(profileDir, 'cordis.patch.yml')), 'dsh-model') as ProviderSpec | null
    await vi.waitFor(async () => expect((await provider())?.models.length).toBe(10), { timeout: 8000 })
    const spec = (await provider())!
    const key = readRef(await readText(join(ctx.dshHome, '.credentials.yaml')), spec.apiKeyEnv)
    expect(key).toBe(client)
    expect(spec.models.map(m => m.id)).toContain('native/test-9')
    const chat = async () => {
      const response = await fetch(spec.baseURL + '/chat/completions', {
        method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: 'native/test-9', messages: [{ role: 'user', content: 'test' }] }),
      })
      expect(await response.text()).toContain('panel-ok')
      expect(received).toEqual({ path: '/v1/chat/completions', key: 'Bearer test-upstream', model: 'orig-9' })
    }
    await chat()
    await stopEngine()
    const newKey = addKey(keys, 'extra').key
    await saveKeys(ctx, keys)
    await writeEngineConfig(ctx, config, keys)
    const saved = YAML.parse(await readFile(ctx.paths.engineYaml, 'utf8'))
    expect(saved.access['api-keys']).toEqual([client, 'test-native-access', newKey])
    expect(saved.routing.strategy).toBe('round-robin')
    expect(saved['api-keys']['openai-compatibility'][0]).toMatchObject(native)
    await startEngine()
    expect(await repair(ctx)).toBe(0)
    await chat()
    await daemon.setFreeOnly(true)
    expect(await provider()).toBeNull()
    await daemon.setFreeOnly(false)
    expect((await provider())?.models.length).toBe(10)
    expect((await patch({ 'api-keys': { 'openai-compatibility': [] } })).ok).toBe(true)
    await vi.waitFor(async () => expect(await provider()).toBeNull(), { timeout: 8000 })
    await handle('/engine/panel/close')
    await expect(fetch(api + '/config', { headers })).rejects.toThrow()
  } finally {
    await daemon.stop()
    await stopEngine()
    upstream.close()
    upstream.closeAllConnections()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 120_000)
