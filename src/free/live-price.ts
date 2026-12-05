// free/live-price.ts — 免费名单的实时价格兜底（设计 §14.55）
//
// 硅基流动这类平台的接口不给价格，免费名单（目录里 pool=list 的 freeModels）是人工对照官网价格页登记的。
// 平台结束限时免费后，用户有赠金的话请求照样成功，别的兜底（余额、报错、连续失败）都抓不到，
// 要等我们改目录、发版本才停（2026-12-03 硅基流动 GLM-5.3-Flash）。
//
// 所以每个用户的守护进程自己定期看一次价格页的实时价格：名单里的模型输入或输出不是 0，或者在价格表里找不到，
// 就从名单里拿掉（loadCatalog 读目录时应用）。规矩是「宁可少用，不能错用」：
//   - 只往外拿，不往里加：价格页上再多免费模型，也要等我们核实后写进目录；
//   - 价格页打不开、或者看起来改版了（读出来的价格条数太少）：这次不下结论，保留上一次的结果；
//   - 价格又变回 0：上一次拿掉的放回来（回到目录本来的说法，仍然只是目录里登记过的）。

import { join } from 'node:path'
import { readJson, writeJson, type Owner } from '../util/fs.js'
import type { CatalogEntry } from './catalog.js'

export interface LiveVerdict {
  /** 价格（元 / 百万 token）；找不到时没有 */
  input?: number
  output?: number
  /** priced：查到了价格且不是 0；missing：实时价格表里没有这个模型 */
  reason: 'priced' | 'missing'
}

export interface LivePrices {
  /** 来源 → 上一次成功读到价格页的时间，和那次判定要拿掉的模型 */
  sources: Record<string, { at: string; removed: Record<string, LiveVerdict>; userFlagged?: Record<string, LiveVerdict> }>
  /** 来源 → 最近一次没读成（打不开 / 改版），只用来在页面上说明 */
  failed?: Record<string, { at: string; reason: string }>
}

export const livePricesPath = (home: string) => join(home, 'free-live-prices.json')

export async function loadLivePrices(home: string): Promise<LivePrices> {
  const doc = await readJson<LivePrices>(livePricesPath(home)).catch(() => null)
  return doc && typeof doc === 'object' && doc.sources && typeof doc.sources === 'object' ? doc : { sources: {} }
}

/** 实时价格：模型 id → 输入、输出价格（元 / 百万 token）；读不出来的项是 NaN */
type PriceTable = Map<string, { input?: number; output?: number }>

interface LiveSource {
  url: string
  parse: (html: string) => PriceTable
  /** 读出来的模型少于这个数：页面多半改版了，不下结论 */
  minModels: number
}

/**
 * 硅基流动价格页里内嵌的实时价格表（页面表格显示的就是它），一项一行：
 *   {"playgroundName":"<模型>","componentCode":"input-tokens"|"output-tokens"|…,"componentZhCnName":…,"realTimePriceCnyUnit":"<元/千 token>",…}
 * 不读模型对象里的 pricing：那是旧数据，GLM-5.3-Flash 收费后还写着 0（§14.54）。导出给测试
 */
export function parseSiliconflowPrices(html: string): PriceTable {
  const text = html.replaceAll('\\"', '"')
  const out: PriceTable = new Map()
  const re = /\{"playgroundName":"([^"]+)","componentCode":"([^"]+)"[^{}]*?"realTimePriceCnyUnit":"([^"]*)"/g
  for (const m of text.matchAll(re)) {
    const key = m[2] === 'input-tokens' ? 'input' : m[2] === 'output-tokens' ? 'output' : null
    if (!key) continue
    const v = m[3] !== '' ? Number(m[3]) : NaN
    const cur = out.get(m[1]!) ?? {}
    cur[key] = Number.isFinite(v) ? Math.round(v * 1000 * 1e6) / 1e6 : NaN
    out.set(m[1]!, cur)
  }
  return out
}

export const LIVE_SOURCES: Record<string, LiveSource> = {
  siliconflow: { url: 'https://siliconflow.cn/pricing', parse: parseSiliconflowPrices, minModels: 20 },
}

/** 名单里的模型这次该不该拿掉；不该拿掉返回 null。导出给测试 */
export function verdictOf(table: PriceTable, model: string): LiveVerdict | null {
  const p = [...table.entries()].find(([id]) => id.toLowerCase() === model.toLowerCase())?.[1]
  if (!p) return { reason: 'missing' }
  // 输入、输出都要读得出来、而且都是 0 才算免费；有一项读不出来也拿掉（宁可少用）
  if (p.input === 0 && p.output === 0) return null
  return { reason: 'priced', ...(p.input !== undefined && Number.isFinite(p.input) ? { input: p.input } : {}), ...(p.output !== undefined && Number.isFinite(p.output) ? { output: p.output } : {}) }
}

/**
 * 看一遍有实时价格的来源。返回这次结果变了的来源（要重新同步）。
 * entries：目录里的条目（拿 pool=list 的 freeModels 来对）。
 * userModels：用户自己加进免费池的模型（别名 来源/模型，§14.56）：顺便查价，查出收费只记下来提醒，不拿掉（是用户自己的选择）。
 */
export async function checkLivePrices(home: string, entries: CatalogEntry[], opts: { owner?: Owner; fetchImpl?: typeof fetch; now?: Date; log?: (m: string) => void; userModels?: string[] } = {}): Promise<string[]> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const now = (opts.now ?? new Date()).toISOString()
  const live = await loadLivePrices(home)
  const changed: string[] = []
  for (const [source, src] of Object.entries(LIVE_SOURCES)) {
    const listed = [...new Set(entries.filter((e) => e.kind === 'api' && e.source === source && !e.charges && (e.pool ?? 'list') === 'list').flatMap((e) => e.freeModels ?? []))]
    const mine = [...new Set((opts.userModels ?? []).filter((a) => a.startsWith(`${source}/`)).map((a) => a.slice(source.length + 1)))]
    if (!listed.length && !mine.length) continue
    let table: PriceTable
    try {
      const r = await fetchImpl(src.url, { signal: AbortSignal.timeout(20_000), redirect: 'follow' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      table = src.parse(await r.text())
    } catch (error) {
      live.failed = { ...live.failed, [source]: { at: now, reason: String((error as Error).message ?? error).slice(0, 120) } }
      opts.log?.(`free pool: ${source} live prices unreadable (${live.failed[source]!.reason}); keeping the last result`)
      continue
    }
    if (table.size < src.minModels) {
      live.failed = { ...live.failed, [source]: { at: now, reason: `only ${table.size} prices read; the page may have changed` } }
      opts.log?.(`free pool: ${source} live prices look wrong (${table.size} models); keeping the last result`)
      continue
    }
    const removed: Record<string, LiveVerdict> = {}
    for (const model of listed) {
      const v = verdictOf(table, model)
      if (v) removed[model] = v
    }
    const userFlagged: Record<string, LiveVerdict> = {}
    for (const model of mine) {
      const v = verdictOf(table, model)
      if (v) userFlagged[model] = v
    }
    const before = JSON.stringify([Object.keys(live.sources[source]?.removed ?? {}).sort(), Object.keys(live.sources[source]?.userFlagged ?? {}).sort()])
    if (before !== JSON.stringify([Object.keys(removed).sort(), Object.keys(userFlagged).sort()])) {
      changed.push(source)
      const names = Object.keys(removed)
      opts.log?.(`free pool: ${source} live prices: ${names.length ? `not free now: ${names.join(', ')}` : 'every listed model is free'}${Object.keys(userFlagged).length ? `; user-added and priced: ${Object.keys(userFlagged).join(', ')}` : ''}`)
    }
    live.sources[source] = { at: now, removed, ...(Object.keys(userFlagged).length ? { userFlagged } : {}) }
    if (live.failed?.[source]) delete live.failed[source]
  }
  await writeJson(livePricesPath(home), live, { owner: opts.owner })
  return changed
}

/** 把实时价格判定要拿掉的模型从目录名单里去掉（只减不加）。导出给测试 */
export function applyLivePrices(entries: CatalogEntry[], live: LivePrices): CatalogEntry[] {
  return entries.map((e) => {
    const removed = e.kind === 'api' && e.source ? live.sources[e.source]?.removed : undefined
    if (!removed || !e.freeModels?.length || (e.pool ?? 'list') !== 'list') return e
    const gone = new Set(Object.keys(removed).map((m) => m.toLowerCase()))
    const keep = e.freeModels.filter((m) => !gone.has(m.toLowerCase()))
    return keep.length === e.freeModels.length ? e : { ...e, freeModels: keep }
  })
}
