import { mkdir, readFile, writeFile } from 'node:fs/promises'
import YAML from 'yaml'
import { describe, expect, it } from 'vitest'
import { renderEngineConfig, writeEngineConfig } from '../../src/engine/config.js'
import { effectiveAliases, managedPath, mergeEngineConfig } from '../../src/engine/merge.js'
import { acceptsPanelChange } from '../../src/engine/panel.js'
import { addKey, rotateKey, type KeyStore } from '../../src/keys.js'
import { defaultConfig } from '../../src/state.js'
import { tempCtx } from './helpers.js'

describe('shared CLIProxyAPI settings', () => {
  const model = (id: string) => ({ name: id, alias: 'opencode/' + id })
  const provider = (name: string, ...ids: string[]) => ({
    name, label: name, baseUrl: 'https://example.org/v1', apiKey: 'upstream-secret', models: ids.map(model),
  })

  it('keeps native settings, newly added providers, manual edits and deletions during sync', async () => {
    const { ctx } = await tempCtx()
    const config = defaultConfig()
    const keys: KeyStore = { keys: [] }
    const oldKey = addKey(keys, 'dsh').key
    const generated = renderEngineConfig(ctx, config, keys, config.port, [provider('primary', 'a', 'b'), provider('removed', 'z')], 'secret')
    const first = mergeEngineConfig(null, generated, null, [])
    const panel = YAML.parse(first.text)
    panel.management['secret-key'] = '$2a$stored-hash'
    panel.access['api-keys'].push('native-key')
    panel.routing.strategy = 'round-robin'
    panel.requests = { 'proxy-url': 'http://localhost:2345', retry: 4 }
    panel.observability.logs['request-log'] = true
    const p = panel['api-keys']['openai-compatibility'][0]
    p.models.pop()
    p.models[0]['display-name'] = 'panel'
    p.models.push(model('native'))
    p['base-url'] = 'https://panel.example.org'
    const extra = { name: 'panel-provider', models: [model('external')] }
    panel['api-keys']['openai-compatibility'] = [p, extra]
    const changed = '# 保留注释\n' + YAML.stringify(panel)
    const rotated = rotateKey(keys, 'dsh').key
    const next = renderEngineConfig(ctx, { ...config, proxy: 'http://localhost:1234' }, keys, config.port, [
      { ...provider('primary', 'a', 'b', 'c'), apiKey: 'refreshed' }, provider('removed', 'z'), provider('new', 'd'),
    ], 'secret')
    const result = mergeEngineConfig(changed, next, first.managed, [oldKey])
    const actual = YAML.parse(result.text)
    expect(result.text).toContain('# 保留注释')
    expect(actual.management).toEqual(panel.management)
    expect(actual.routing).toEqual(panel.routing)
    expect(actual.observability).toEqual(panel.observability)
    expect(actual.requests).toEqual(panel.requests)
    expect(actual.access['api-keys']).toEqual(['native-key', rotated])
    const providers = actual['api-keys']['openai-compatibility']
    expect(providers.map((x: { name: string }) => x.name)).toEqual(['primary', 'panel-provider', 'new'])
    expect(providers[0]['base-url']).toEqual(p['base-url'])
    expect(providers[0].keys[0]['api-key']).toBe('refreshed')
    expect(providers[0].models[0]['display-name']).toBe('panel')
    expect(providers[1]).toEqual(extra)
    expect(effectiveAliases(result.text)).toEqual(['opencode/a', 'opencode/native', 'opencode/c', 'opencode/external', 'opencode/d'])
    expect(mergeEngineConfig(result.text, next, result.managed, [oldKey]).text).toBe(result.text)
    expect(JSON.stringify(result.managed)).not.toContain('refreshed')
  })

  it('updates untouched generated fields and removes a disabled source even after YAML reordering', async () => {
    const { ctx } = await tempCtx()
    const keys: KeyStore = { keys: [] }
    addKey(keys, 'dsh')
    const start = renderEngineConfig(ctx, { ...defaultConfig(), proxy: 'http://localhost:2233' }, keys, 8317, [provider('primary', 'a')])
    const first = mergeEngineConfig(null, start, null, [])
    const current = YAML.parse(start)
    const list = current['api-keys']['openai-compatibility']
    list[0] = Object.fromEntries(Object.entries(list[0]).reverse())
    const next = renderEngineConfig(ctx, defaultConfig(), keys, 9876)
    const result = YAML.parse(mergeEngineConfig(YAML.stringify(current), next, first.managed, []).text)
    expect(result.server.port).toBe(9876)
    expect(result.requests?.['proxy-url']).toBeUndefined()
    expect(result['api-keys']?.['openai-compatibility']).toBeUndefined()
  })

  it('leaves existing native fields on upgrade and refuses to replace malformed YAML', async () => {
    const { ctx } = await tempCtx()
    const keys: KeyStore = { keys: [] }
    const client = addKey(keys, 'dsh').key
    const config = defaultConfig()
    const old = YAML.parse(renderEngineConfig(ctx, config, keys))
    old.routing.strategy = 'round-robin'
    old.access['api-keys'].push('native')
    await mkdir(ctx.paths.home, { recursive: true })
    await writeFile(ctx.paths.engineYaml, YAML.stringify(old))
    await writeEngineConfig(ctx, config, keys)
    const raw = await readFile(ctx.paths.engineYaml, 'utf8')
    expect(YAML.parse(raw).routing).toEqual(old.routing)
    expect(YAML.parse(raw).access).toEqual(old.access)
    expect(await readFile(managedPath(ctx), 'utf8')).not.toContain(client)
    const broken = 'access: [not closed'
    await writeFile(ctx.paths.engineYaml, broken)
    await expect(writeEngineConfig(ctx, config, keys)).rejects.toMatchObject({ code: 'engine_config_invalid' })
    expect(await readFile(ctx.paths.engineYaml, 'utf8')).toBe(broken)
  })

  it('blocks changes to the dsh connection in partial, nested and full config saves', () => {
    const current = { server: { host: '127.0.0.1', port: 8317 }, management: { 'allow-remote': false }, access: { 'api-keys': ['dsh'] } }
    const check = (path: string, method: string, data: unknown) =>
      acceptsPanelChange(current, path, method, path === '/config.yaml' ? YAML.stringify(data) : JSON.stringify(data), ['dsh'])
    expect(check('/config', 'PATCH', { routing: { strategy: 'round-robin' } })).toBe(true)
    expect(check('/config/management', 'PATCH', { 'allow-remote': true })).toBe(false)
    expect(check('/config/server/port', 'PUT', 8888)).toBe(false)
    expect(check('/config/server', 'DELETE', null)).toBe(false)
    expect(check('/config/access/api-keys', 'PUT', ['dsh', 'native'])).toBe(true)
    expect(check('/config/access/api-keys', 'PUT', ['native'])).toBe(false)
    expect(check('/config.yaml', 'PUT', current)).toBe(true)
    expect(check('/config.yaml', 'PUT', { ...current, management: {} })).toBe(false)
  })
})
