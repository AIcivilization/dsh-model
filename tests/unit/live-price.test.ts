// 免费名单的实时价格兜底（设计 §14.55）：只减不加，读不懂就不下结论
import { describe, expect, it } from 'vitest'
import { activeEntries, loadCatalog, loadRawCatalog } from '../../src/free/catalog.js'
import { checkLivePrices, loadLivePrices, parseSiliconflowPrices, verdictOf } from '../../src/free/live-price.js'
import { freeProof } from '../../src/free/pool.js'
import { tempCtx } from './helpers.js'

/** 按硅基流动价格页的样子造实时价格表（页面里是转义过的 JSON） */
function page(prices: Record<string, [string, string]>, filler = 25): string {
  const rows: string[] = []
  const row = (name: string, code: string, v: string) => `{\\"playgroundName\\":\\"${name}\\",\\"componentCode\\":\\"${code}\\",\\"componentZhCnName\\":\\"x\\",\\"coordinateDesc\\":\\"\\",\\"realTimePriceCnyUnit\\":\\"${v}\\",\\"unitZhCnName\\":\\"K tokens\\"}`
  for (const [name, [i, o]] of Object.entries(prices)) rows.push(row(name, 'input-tokens', i), row(name, 'output-tokens', o))
  for (let n = 0; n < filler; n++) rows.push(row(`other/m${n}`, 'input-tokens', '0.001000'), row(`other/m${n}`, 'output-tokens', '0.002000'))
  return `<script>self.__next_f.push([1,"[${rows.join(',')}]"])</script>`
}

const FREE = ['Qwen/Qwen3-8B', 'Qwen/Qwen3.5-4B', 'Qwen/Qwen2.5-7B-Instruct', 'THUDM/GLM-4-9B-0414', 'THUDM/GLM-Z1-9B-0414', 'deepseek-ai/DeepSeek-R1-0528-Qwen3-8B', 'XingChenAGI/Xing4.0-29B', 'tencent/Hunyuan-MT-7B']
const allFree = (extra: Record<string, [string, string]> = {}) => page({ ...Object.fromEntries(FREE.map((m) => [m, ['0.000000', '0.000000'] as [string, string]])), ...extra })
const fetchOf = (body: string | Error, status = 200): typeof fetch =>
  (async () => {
    if (body instanceof Error) throw body
    return new Response(body, { status })
  }) as typeof fetch

describe('live price safety net (§14.55)', () => {
  it('reads the real-time table in yuan per million tokens', () => {
    const t = parseSiliconflowPrices(page({ 'zai-org/GLM-5.3-Flash': ['0.000800', '0.002800'] }, 0))
    expect(t.get('zai-org/GLM-5.3-Flash')).toEqual({ input: 0.8, output: 2.8 })
    expect(verdictOf(t, 'zai-org/glm-5.3-flash')).toEqual({ reason: 'priced', input: 0.8, output: 2.8 })
    expect(verdictOf(t, 'Qwen/Qwen3-8B')).toEqual({ reason: 'missing' })
    expect(verdictOf(parseSiliconflowPrices(page({ a: ['0.000000', '0.000000'] }, 0)), 'a')).toBeNull()
  })

  it('takes a listed model out when it is priced or missing, and only those', async () => {
    const { ctx } = await tempCtx()
    const home = ctx.paths.home
    const entries = activeEntries(await loadRawCatalog(home))
    // Qwen3-8B 涨价了，Hunyuan-MT-7B 从价格页上没了
    const prices = Object.fromEntries(FREE.filter((m) => m !== 'tencent/Hunyuan-MT-7B').map((m) => [m, ['0.000000', '0.000000'] as [string, string]]))
    prices['Qwen/Qwen3-8B'] = ['0.000500', '0.000000']
    expect(await checkLivePrices(home, entries, { fetchImpl: fetchOf(page(prices)) })).toEqual(['siliconflow'])
    expect(Object.keys((await loadLivePrices(home)).sources.siliconflow!.removed).sort()).toEqual(['Qwen/Qwen3-8B', 'tencent/Hunyuan-MT-7B'])
    // 读目录时已经拿掉：免费池证明不了它们免费
    const applied = activeEntries(await loadCatalog(home))
    expect(freeProof('siliconflow', { id: 'Qwen/Qwen3-8B' }, applied, {})).toBeNull()
    expect(freeProof('siliconflow', { id: 'tencent/Hunyuan-MT-7B' }, applied, {})).toBeNull()
    expect(freeProof('siliconflow', { id: 'Qwen/Qwen3.5-4B' }, applied, {})?.id).toBe('siliconflow-free')
    // 价格页上多出来的免费模型不会被加进来（只减不加）
    expect(freeProof('siliconflow', { id: 'other/m1' }, applied, {})).toBeNull()

    // 价格页打不开、或者看起来改版了：不下结论，保留上次的
    expect(await checkLivePrices(home, entries, { fetchImpl: fetchOf(new Error('ECONNRESET')) })).toEqual([])
    expect(await checkLivePrices(home, entries, { fetchImpl: fetchOf('<html>new design</html>') })).toEqual([])
    expect(await checkLivePrices(home, entries, { fetchImpl: fetchOf('busy', 503) })).toEqual([])
    const kept = await loadLivePrices(home)
    expect(Object.keys(kept.sources.siliconflow!.removed)).toHaveLength(2)
    expect(kept.failed?.siliconflow?.reason).toMatch(/HTTP 503/)

    // 价格变回 0、又回到价格页：放回去（回到目录本来的说法）
    expect(await checkLivePrices(home, entries, { fetchImpl: fetchOf(allFree()) })).toEqual(['siliconflow'])
    expect(freeProof('siliconflow', { id: 'Qwen/Qwen3-8B' }, activeEntries(await loadCatalog(home)), {})?.id).toBe('siliconflow-free')
    expect((await loadLivePrices(home)).failed?.siliconflow).toBeUndefined()
  })

  it('checks models the user added too, but only flags them (§14.56)', async () => {
    const { ctx } = await tempCtx()
    const home = ctx.paths.home
    const entries = activeEntries(await loadRawCatalog(home))
    // 用户自己把 other/m1（收费）、other/free1（免费）加进了免费池
    const body = page({ ...Object.fromEntries(FREE.map((m) => [m, ['0.000000', '0.000000'] as [string, string]])), 'other/free1': ['0.000000', '0.000000'] })
    expect(await checkLivePrices(home, entries, { fetchImpl: fetchOf(body), userModels: ['siliconflow/other/m1', 'siliconflow/other/free1', 'zhipu/glm-x'] })).toEqual(['siliconflow'])
    const src = (await loadLivePrices(home)).sources.siliconflow!
    expect(Object.keys(src.removed)).toEqual([]) // 目录名单不受影响
    expect(src.userFlagged).toEqual({ 'other/m1': { reason: 'priced', input: 1, output: 2 } })
    // 同样的结果再查一次：没有变化
    expect(await checkLivePrices(home, entries, { fetchImpl: fetchOf(body), userModels: ['siliconflow/other/m1', 'siliconflow/other/free1'] })).toEqual([])
  })
})
