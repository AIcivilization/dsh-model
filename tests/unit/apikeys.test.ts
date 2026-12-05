import { createServer, type Server } from 'node:http'
import { afterAll, describe, expect, it } from 'vitest'
import { fetchKeyModels, keyProvider, normalizeBase, parseModelList, withUnlisted } from '../../src/integrations/apikeys.js'
import { freeProof } from '../../src/free/pool.js'
import { activeEntries, loadCatalog } from '../../src/free/catalog.js'
import { findFreePort } from '../../src/util/port.js'

describe('api-key sources', () => {
  it('strips the Gemini "models/" prefix', () => {
    expect(parseModelList('gemini', { data: [{ id: 'models/gemini-2.5-flash' }] })).toEqual([{ id: 'gemini-2.5-flash' }])
  })
  it('Zhipu: adds the free models /models leaves out; free comes from the catalog, never from names (§14.53, §14.57)', async () => {
    const zhipu = keyProvider('zhipu')!
    // 2026-12-03 实测 /models 返回的：全是收费的，免费的两款不在里面
    const listed = parseModelList('zhipu', { data: ['glm-5.3-flash', 'glm-5.3-flashx', 'glm-5.3-flashx-legal', 'glm-4.6', 'glm-5.3'].map((id) => ({ id })) })
    expect(listed.filter((m) => m.free)).toEqual([])
    const all = withUnlisted(zhipu, listed)
    expect(all.filter((m) => m.free)).toEqual([]) // 不按名字猜
    expect(all.map((m) => m.id)).toEqual(expect.arrayContaining(['glm-4.6v-flash', 'glm-4.7-flash', 'glm-5.3-flash']))
    expect(withUnlisted(zhipu, all)).toEqual(all)
    // 目录里登记了这两款：能证明免费、进池；5.3-Flash 证明不了
    const entries = activeEntries(await loadCatalog('/nonexistent-home'))
    expect(freeProof('zhipu', { id: 'glm-4.7-flash' }, entries, {})?.id).toBe('zhipu-flash')
    expect(freeProof('zhipu', { id: 'glm-4.6v-flash' }, entries, {})?.id).toBe('zhipu-flash')
    expect(freeProof('zhipu', { id: 'glm-5.3-flash' }, entries, {})).toBeNull()
    // 硅基流动上的 GLM-5.3-Flash 限时免费结束（§14.54）：不再算免费
    expect(freeProof('siliconflow', { id: 'zai-org/GLM-5.3-Flash' }, entries, {})).toBeNull()
    expect(freeProof('siliconflow', { id: 'Qwen/Qwen3-8B' }, entries, {})?.id).toBe('siliconflow-free')
  })

  it('marks only models the platform prices at 0 as free, never by a ":free" name (§14.57)', () => {
    const list = parseModelList('openrouter', {
      data: [
        { id: 'a/paid', pricing: { prompt: '0.000001', completion: '0.000002' } },
        { id: 'b/zero', pricing: { prompt: '0', completion: '0' } },
        { id: 'c/x:free' },
      ],
    })
    expect(list.map((m) => [m.id, Boolean(m.free)])).toEqual([['b/zero', true], ['a/paid', false], ['c/x:free', false]])
  })
  it('normalizes a pasted base URL', () => {
    expect(normalizeBase('https://api.example.com/v1/')).toBe('https://api.example.com/v1')
    expect(normalizeBase('https://api.example.com/v1/chat/completions')).toBe('https://api.example.com/v1')
    expect(() => normalizeBase('api.example.com')).toThrow()
  })

  it('does not guess free models of the domestic platforms by name', () => {
    expect(parseModelList('zhipu', { data: [{ id: 'glm-4.6' }, { id: 'glm-4.7-flash' }] }).every((m) => !m.free)).toBe(true)
    // 官方价格页核实不了的，不再按名字猜「可能免费」（§14.56）
    expect(parseModelList('spark', { data: [{ id: 'lite' }, { id: 'generalv3' }] }).every((m) => !m.free)).toBe(true)
    expect(parseModelList('qianfan', { data: [{ id: 'ernie-speed-128k' }] })[0]).toEqual({ id: 'ernie-speed-128k' })
    expect(parseModelList('hunyuan', { data: [{ id: 'hunyuan-lite' }] })[0]).toEqual({ id: 'hunyuan-lite' })
  })

  describe('platforms without a model list', () => {
    const servers: Server[] = []
    afterAll(() => servers.forEach((x) => x.close()))
    const fake = async (models: number, chat: number) => {
      const port = await findFreePort(25000 + Math.floor(Math.random() * 500))
      const seen: string[] = []
      const srv = createServer((req, res) => {
        seen.push(`${req.method} ${req.url} ${req.headers.authorization}`)
        req.resume()
        req.on('end', () => {
          if (req.url === '/v1/models') return res.writeHead(models, { 'content-type': 'application/json' }).end('{"error":"x"}')
          res.writeHead(chat, { 'content-type': 'application/json' }).end(chat === 200 ? '{"choices":[{"message":{"content":"o"}}]}' : chat === 429 ? '{"error":{"message":"rate limit exceeded"}}' : '{"error":{"message":"invalid api key"}}')
        })
      })
      await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()))
      servers.push(srv)
      return { base: `http://127.0.0.1:${port}/v1`, seen }
    }

    it('checks the key with a one-token chat and uses the built-in list', async () => {
      const { base, seen } = await fake(404, 200)
      const models = await fetchKeyModels(keyProvider('spark')!, 'key-12345678', base, null)
      expect(models.map((m) => m.id)).toContain('lite')
      expect(models.find((m) => m.id === 'lite')).toEqual({ id: 'lite' })
      expect(seen).toEqual(['GET /v1/models Bearer key-12345678', 'POST /v1/chat/completions Bearer key-12345678'])
    })

    it('a list route that needs extra permission still accepts a working key (rate limited counts as working)', async () => {
      const { base } = await fake(403, 429)
      expect((await fetchKeyModels(keyProvider('qianfan')!, 'key-12345678', base, null)).length).toBeGreaterThan(0)
    })

    it('a wrong key is refused by the chat check', async () => {
      const { base } = await fake(404, 401)
      await expect(fetchKeyModels(keyProvider('zhipu')!, 'key-12345678', base, null)).rejects.toMatchObject({ code: 'key_rejected' })
    })
  })
})
