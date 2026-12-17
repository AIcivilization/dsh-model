// free/service.ts — 免费池接到守护进程和引擎上（设计 §14.25–14.27）
//
// - poolSourcesFrom：从将要写进引擎的上游里挑出 key 来源和本机模型，交给 pool.ts 算成员。
// - freeUpstream：在引擎里登记 free/auto、free/smart、free/fast（指到守护进程的 /combo/v1，模型名 free:<档>）。
// - FreePool：请求时现算顺序并逐个试、失败的冷却来源、记 charges 来源的 token、探测新额度、给管理页的总览。

import { NO_QUOTA } from '../daemon/model-health.js'
import type { ServerResponse } from 'node:http'
import type { Ctx } from '../context.js'
import { errorReason, runCombo, type RouteResult } from '../combo.js'
import { DshModelError } from '../errors.js'
import { L, lang } from '../i18n.js'
import type { Secrets } from '../secrets.js'
import { KEY_PROVIDERS, isCustomId, type KeyCatalog } from '../integrations/apikeys.js'
import { LOCAL_SERVERS } from '../integrations/local.js'
import type { CompatUpstream } from '../engine/compat.js'
import { activeEntries, beijingToday, loadCatalog, refreshCatalog, type Catalog, type CatalogEntry } from './catalog.js'
import { BALANCE_SOURCES, balanceDropped, fetchPaidBalance } from './balance.js'
import { loadLivePrices } from './live-price.js'
import { FREE_PREFIX, NON_CHAT, RateLimiter, SUSPECT_DAYS, TIERS, VERIFY_MAX_DAYS, VERIFY_WARN_DAYS, limitsOf, rateCooldown, freeProof, isGoneFailure, onlyFailures, verifiedDaysAgo, isQuotaFailure, loadPoolState, needsConfirm, poolCandidates, poolOrder, savePoolState, type Discovery, type Member, type PoolConfig, type PoolSource, type PoolState, type Tier } from './pool.js'

const KEY_IDS = new Set(KEY_PROVIDERS.map((p) => p.id))
const LOCAL_IDS = new Set<string>(LOCAL_SERVERS.map((s) => s.id))

/** 上游里能进免费池的：key 来源（含手动加的）和本机模型；别名带 auto/ 的是同名切换，不算 */
export function poolSourcesFrom(upstreams: CompatUpstream[], secrets: Secrets): PoolSource[] {
  const out: PoolSource[] = []
  for (const u of upstreams) {
    const isKey = KEY_IDS.has(u.name) || isCustomId(u.name)
    const isLocal = LOCAL_IDS.has(u.name)
    if (!isKey && !isLocal) continue
    const models = u.models.filter((m) => m.alias === `${u.name}/${m.name}` && !m.broken).map((m) => ({ id: m.name, ...(m.rate === 0 ? { free: true } : {}), ...(m.priced ? { priced: true } : {}) }))
    const s = secrets.apikeys?.[u.name]
    out.push({
      id: u.name,
      label: u.label,
      models,
      ...(isLocal ? { local: true } : {}),
      ...(isCustomId(u.name) && s?.free ? { custom: { cycle: s.cycle ?? 'forever', ...(s.until ? { until: s.until } : {}) } } : {}),
    })
  }
  return out
}

const TIER_LABEL: Record<Tier, [string, string]> = {
  auto: ['🆓 免费池 · 自动（推荐）', '🆓 Free pool · auto (recommended)'],
  smart: ['🆓 免费池 · 大模型', '🆓 Free pool · smart'],
  fast: ['🆓 免费池 · 快', '🆓 Free pool · fast'],
}

/** dsh 模型列表里的分组名：要醒目，一看就知道点进去能用免费额度 */
export const FREE_GROUP_LABEL: [string, string] = ['🆓 免费池（各家免费额度，自动切换）', '🆓 Free pool (free quotas, auto-switching)']

/** 引擎里的 free/<档>：有成员的档才登记 */
export function freeUpstream(candidates: Member[], bridge: { port: number; secret: string }): CompatUpstream | null {
  const models = TIERS.filter((t) => poolOrder(candidates, t, { cooldown: {} }).length > 0).map((t) => ({
    name: `${FREE_PREFIX}:${t}`,
    alias: `${FREE_PREFIX}/${t}`,
    displayName: L(...TIER_LABEL[t]),
    dshName: L(...TIER_LABEL[t]),
    rate: 0,
    cost: 'free' as const,
    group: FREE_PREFIX,
    groupLabel: L(...FREE_GROUP_LABEL),
  }))
  if (!models.length) return null
  return { name: FREE_PREFIX, label: L('免费池', 'Free pool'), baseUrl: `http://127.0.0.1:${bridge.port}/combo/v1`, apiKey: bridge.secret, direct: true, models }
}

export interface FreeEntryView {
  id: string
  kind: CatalogEntry['kind']
  name: string
  amount: string
  cycle: CatalogEntry['cycle']
  charges: boolean
  /** 免费池判断依据；priced 使用实时模型目录价格，其余依赖有时效的目录核验 */
  proof?: 'account' | 'priced' | 'list' | 'pattern'
  /** pool=list 时目录中逐个登记的免费模型数量 */
  proofModelCount?: number
  gates: string[]
  until?: string
  url: string
  note?: string
  source?: string
  checkin?: string
  /**
   * connected 在池里；missing 还没领；optin 会扣钱、用户没打开；capped 到上限；cooling 冷却中；
   * confirm 要用户先确认一句（比如没开结算）才进池；spent 充值余额变少了，已移出等用户确认
   */
  status: 'connected' | 'missing' | 'optin' | 'capped' | 'cooling' | 'confirm' | 'spent' | 'checkin' | 'stale' | 'suspect'
  /** 核实于几天前；fresh：ok / warn（60 天起，待重新核实）/ stale（90 天起，已移出免费池）（§14.40） */
  verifiedDays?: number
  fresh?: 'ok' | 'warn' | 'stale'
  /** 最近 7 天这家的请求：成功、失败次数（§14.40，用真实请求判断额度还在不在） */
  health?: { ok: number; fail: number }
  /** status=suspect：为什么怀疑这份额度没了 */
  suspectReason?: string
  /** 哪家公司（§14.38） */
  brand?: string
  /** 同一家的其他条目：签到 ↔ API 额度（§14.38） */
  related?: { id: string; kind: CatalogEntry['kind']; name: string; status: FreeEntryView['status'] }[]
  /** 实时价格兜底（§14.55）：名单里这次查到已经不免费、拿掉了的模型，和上次查价格页的时间 */
  liveRemoved?: { model: string; reason: 'priced' | 'missing'; input?: number; output?: number }[]
  liveCheckedAt?: string
  /** status=confirm：要用户确认的那句话 */
  confirm?: string
  coolingUntil?: string
  used?: number
  capTokens?: number
}

interface PoolModelView {
  alias: string
  source: string
  label: string
  model: string
  why: string
  cycle: string
  charges: boolean
}

export interface FreeOverview {
  catalogUpdatedAt: string
  summary: { connected: number; missing: number; checkinConnected: number; checkinMissing: number; poolModels: Record<Tier, number> }
  entries: FreeEntryView[]
  /** 免费池里每个档的实际尝试顺序：来源名、模型、为什么算免费（哪份额度 / 你确认的 / 本机） */
  pool: { tier: Tier; models: PoolModelView[] }[]
  /** 按来源管理用的完整成员列表，不受冷却和每档每家数量上限影响 */
  members: PoolModelView[]
  custom: { id: string; label: string; cycle?: string; until?: string }[]
  discoveries: (Discovery & { title: string; url?: string })[]
  /**
   * 已接入来源里、还不在免费池的模型（§14.57）：用户自己核对后可以加进来。我们不判断它免不免费，也不按名字猜
   */
  addable: { source: string; label: string; model: string; alias: string; url?: string }[]
  /**
   * 用户自己加进免费池的模型（§14.56）：我们不担保、也不替用户拿掉。查到收费时带上 warning 提醒，由用户决定留不留
   */
  userAdded: { alias: string; source: string; label: string; model: string; warning?: { reason: 'priced' | 'missing'; input?: number; output?: number; at: string } }[]
  /** 必须让用户知道的事：充值余额变少了（§14.34） */
  alerts: { id: string; source: string; label: string; from: number; to: number; at: string }[]
  config: PoolConfig
}

export interface PoolInputs {
  config: PoolConfig
  upstreams: CompatUpstream[]
  secrets: Secrets
  disabled: Set<string>
  keyCat: KeyCatalog
  checkinKinds: Set<string>
}

const localized = (e: CatalogEntry) => (lang() === 'en' ? { name: e.nameEn ?? e.name, amount: e.amountEn ?? e.amount } : { name: e.name, amount: e.amount })

export class FreePool {
  private state?: PoolState
  private readonly limiter = new RateLimiter()
  private saving = Promise.resolve()

  constructor(private readonly ctx: Ctx) {}

  async loadState(): Promise<PoolState> {
    this.state ??= await loadPoolState(this.ctx.paths.home)
    return this.state
  }

  private async persist(): Promise<void> {
    const s = await this.loadState()
    this.saving = this.saving.then(() => savePoolState(this.ctx.paths.home, s, this.ctx.owner)).catch(() => {})
    await this.saving
  }

  async catalog(): Promise<Catalog> {
    return loadCatalog(this.ctx.paths.home)
  }

  async candidates(inp: Pick<PoolInputs, 'config' | 'upstreams' | 'secrets'>): Promise<Member[]> {
    const cat = await this.catalog()
    return poolCandidates(poolSourcesFrom(inp.upstreams, inp.secrets), activeEntries(cat), inp.config, await this.loadState())
  }

  /** 引擎转来的 free:<档> 请求 */
  async run(tier: Tier, inp: Pick<PoolInputs, 'config' | 'upstreams' | 'secrets'>, req: { port: number; key: string; raw: string; res: ServerResponse; signal: AbortSignal; log?: (m: string) => void; onDone?: (r: RouteResult) => void }): Promise<void> {
    const state = await this.loadState()
    const entries = activeEntries(await this.catalog())
    const full = poolOrder(await this.candidates(inp), tier, state)
    // 按每家的限速，先跳过这一分钟发满了、或同时进行数满了的（§14.41）；全被跳过就照原顺序，让上游自己说
    const paced = full.filter((m) => this.limiter.allow(m.source, limitsOf(m.source, entries)))
    const order = paced.length ? paced : full
    if (!order.length) {
      const body = JSON.stringify({ error: { message: L('免费池现在没有可用的模型：可能都在冷却（额度用完会等到重置时间），或还没接入免费来源。在 dsh-model 设置页的「免费额度」里看详情', 'The free pool has no model available now: they may all be cooling down (until their quota resets), or no free source is connected yet. See "Free quota" in the dsh-model settings page'), type: 'free_pool_empty', code: 'free_pool_empty' } })
      req.res.writeHead(503, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
      req.res.end(body)
      return
    }
    const byAlias = new Map(order.map((m) => [m.alias, m]))
    const maxOf = new Map(inp.upstreams.flatMap((u) => u.models.filter((m) => m.maxTokens).map((m) => [m.alias, m.maxTokens!] as const)))
    await runCombo({
      port: req.port,
      key: req.key,
      combo: { id: `${FREE_PREFIX}:${tier}`, name: L(...TIER_LABEL[tier]), models: order.map((m) => m.alias) },
      raw: req.raw,
      res: req.res,
      signal: req.signal,
      ...(req.log ? { log: req.log } : {}),
      maxTokensOf: (alias) => maxOf.get(alias),
      onStart: (alias) => {
        const m = byAlias.get(alias)
        if (m) this.limiter.start(m.source)
      },
      // 客户端中途取消：这一家的同时进行数要还回去，不然越积越多，这家会一直被当成「满了」跳过（§14.49）
      onAbort: (alias) => {
        const m = byAlias.get(alias)
        if (m) this.limiter.end(m.source)
      },
      onDone: (r) => {
        const m = r.answered ? byAlias.get(r.answered) : undefined
        if (m) this.limiter.end(m.source)
        req.onDone?.(r)
      },
      failHint: () => {
        const now = Date.now()
        const next = Object.values(state.cooldown).filter((t) => Date.parse(t) > now).sort()[0]
        return next
          ? L(`免费池里的来源都在冷却，最早 ${new Date(next).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}（北京时间）恢复。现在要用，可以换一个计费或订阅的模型；也可以在 dsh-model 设置页「免费额度」里再领一份`, `Every source in the free pool is cooling down; the first is back at ${new Date(next).toISOString()}. To continue now, pick a paid or subscription model, or claim another quota under "Free quota" in the dsh-model settings`)
          : L('在 dsh-model 设置页「免费额度」里能看到每一家的状态和失败原因', 'See each source and why it failed under "Free quota" in the dsh-model settings')
      },
      onFailure: (alias, status, text, retryAfter) => {
        const m = byAlias.get(alias)
        if (!m) return
        this.limiter.end(m.source)
        // key 失效、要付费、余额不足：免费额度可能没了，整家先移出，等用户「再试一次」（§14.40）
        if (isGoneFailure(status, text)) {
          state.suspect = { ...state.suspect, [m.source]: { reason: `HTTP ${status}：${errorReason(text).slice(0, 120)}`, at: new Date().toISOString() } }
          req.log?.(`free pool: ${m.source} looks gone (HTTP ${status}); out of the pool until the user retries`)
          void this.persist()
          return
        }
        if (!isQuotaFailure(status, text)) return
        // 免费档根本不给这个模型额度（limit: 0）：是这一个模型的事，不冷却整家；模型健康会学到、把它拿掉（§14.56）
        if (NO_QUOTA.test(text)) return
        // 每分钟的限速只冷却一会儿，今天 / 本月的额度用完才冷却到重置时间
        state.cooldown[m.source] = rateCooldown(status, text, retryAfter, m.cycle).toISOString()
        req.log?.(`free pool: ${m.source} cooling until ${state.cooldown[m.source]} (HTTP ${status})`)
        void this.persist()
      },
    })
  }

  /** 引擎用量记录：给用户打开了的 charges 来源记 token */
  async recordUsage(batch: { alias?: string; model?: string; tokens?: Record<string, unknown>; failed?: boolean; timestamp?: string }[], optIn: PoolConfig['optIn']): Promise<void> {
    const state = await this.loadState()
    let changed = false
    // 每家每天的成功 / 失败（§14.40）：免费池、组合的外壳不算，里面真正调用的模型各记一笔
    const health = (state.health ??= {})
    for (const r of batch) {
      const name = r.alias || r.model || ''
      const source = name.split('/')[0] ?? ''
      if (!source || !name.includes('/') || source === 'free' || source === 'combo' || source === 'auto') continue
      const day = beijingToday(r.timestamp ? new Date(r.timestamp) : new Date())
      const h = ((health[source] ??= {})[day] ??= { ok: 0, fail: 0 })
      if (r.failed) h.fail++
      else h.ok++
      changed = true
    }
    // 只留最近 8 天
    const keep = new Set(Array.from({ length: 8 }, (_, i) => beijingToday(new Date(Date.now() - i * 86_400_000))))
    for (const days of Object.values(health)) for (const d of Object.keys(days)) if (!keep.has(d)) delete days[d]
    for (const r of batch) {
      if (!optIn || !Object.keys(optIn).length) break
      const name = r.alias || r.model || ''
      const source = name.split('/')[0] ?? ''
      if (!optIn[source]) continue
      const t = r.tokens ?? {}
      const n = (Number(t.input_tokens) || 0) + (Number(t.output_tokens) || 0) + (Number(t.reasoning_tokens) || 0)
      if (n <= 0) continue
      state.used[source] = (state.used[source] ?? 0) + n
      changed = true
    }
    if (changed) await this.persist()
  }

  /**
   * 探测（设计 §14.27）：拉一次远程目录，记下没见过的条目；对比每个来源的免费模型，记下新出现的。
   * 第一次见到某个来源 / 第一次跑时只记底，不报。返回新发现的条数。
   */
  async discover(inp: Pick<PoolInputs, 'keyCat'>, opts: { remote?: boolean } = {}): Promise<number> {
    const state = await this.loadState()
    if (opts.remote !== false) {
      await refreshCatalog(this.ctx.paths.home, this.ctx.owner).catch(() => null)
      state.catalogCheckedAt = new Date().toISOString()
    }
    const cat = await this.catalog()
    const list = state.discoveries ?? []
    const dismissed = new Set(state.dismissed ?? [])
    const has = (id: string) => list.some((d) => d.id === id) || dismissed.has(id)
    let found = 0
    const ids = activeEntries(cat).map((e) => e.id)
    if (!state.seenEntries) state.seenEntries = ids
    else {
      for (const e of activeEntries(cat)) {
        if (state.seenEntries.includes(e.id)) continue
        state.seenEntries.push(e.id)
        const id = `offer:${e.id}`
        if (has(id)) continue
        list.push({ id, kind: 'offer', entryId: e.id, at: new Date().toISOString() })
        found++
      }
    }
    const known = (state.knownFree ??= {})
    for (const [source, c] of Object.entries(inp.keyCat)) {
      const free = c.models.filter((m) => m.free).map((m) => m.id)
      const before = known[source]
      known[source] = [...new Set([...(before ?? []), ...free])]
      if (!before) continue
      for (const model of free.filter((m) => !before.includes(m))) {
        const id = `model:${source}/${model}`
        if (has(id)) continue
        list.push({ id, kind: 'model', source, model, at: new Date().toISOString() })
        found++
      }
    }
    state.discoveries = list.slice(-50)
    await this.persist()
    return found
  }

  async dismiss(id: string): Promise<void> {
    const state = await this.loadState()
    state.discoveries = (state.discoveries ?? []).filter((d) => d.id !== id)
    state.dismissed = [...new Set([...(state.dismissed ?? []), id])].slice(-200)
    await this.persist()
  }

  /** 解除某个来源的冷却（用户点「再试」） */
  async clearCooldown(source: string): Promise<void> {
    const state = await this.loadState()
    delete state.cooldown[source]
    await this.persist()
  }

  /**
   * 余额兜底（§14.34）：能查充值余额的来源每 30 分钟看一次。充值余额变少了、而这家在免费池里，
   * 就记下 spent，这家整个移出免费池，页面和 dsh 右下角都提醒，等用户确认。返回新出现的条数。
   */
  async checkBalances(inp: Pick<PoolInputs, 'config' | 'upstreams' | 'secrets' | 'disabled'>, fetchImpl: typeof fetch = fetch): Promise<number> {
    const state = await this.loadState()
    const inPool = new Set((await this.candidates(inp)).map((m) => m.source))
    const paid = (state.paid ??= {})
    let found = 0
    let changed = false
    for (const source of Object.keys(BALANCE_SOURCES)) {
      const key = inp.secrets.apikeys?.[source]?.key
      if (!key || inp.disabled.has(source)) continue
      const now = await fetchPaidBalance(source, key, fetchImpl)
      if (now === null) continue
      const prev = paid[source]
      if (prev && balanceDropped(prev.balance, now) && inPool.has(source) && !state.spent?.[source]) {
        state.spent = { ...state.spent, [source]: { from: prev.balance, to: now, at: new Date().toISOString() } }
        found++
      }
      if (!prev || prev.balance !== now) {
        paid[source] = { balance: now, at: new Date().toISOString() }
        changed = true
      }
    }
    if (changed || found) await this.persist()
    return found
  }

  /**
   * 连续 3 天只有失败、没有一次成功的来源（§14.40）：怀疑免费额度没了，移出免费池。返回新标记的条数。
   */
  async checkHealth(inp: Pick<PoolInputs, 'config' | 'upstreams' | 'secrets'>, now = new Date()): Promise<number> {
    const state = await this.loadState()
    const pooled = new Set((await this.candidates(inp)).map((m) => m.source))
    let n = 0
    for (const source of pooled) {
      if (state.suspect?.[source] || !onlyFailures(state.health?.[source], SUSPECT_DAYS, now)) continue
      state.suspect = { ...state.suspect, [source]: { reason: L(`连续 ${SUSPECT_DAYS} 天只有失败、没有一次成功`, `Only failures for ${SUSPECT_DAYS} days in a row`), at: now.toISOString() } }
      n++
    }
    if (n) await this.persist()
    return n
  }

  /** 用户点「再试一次」：放回免费池，之前几天的失败不再算（重新开始看） */
  async retrySuspect(source: string): Promise<void> {
    const state = await this.loadState()
    if (state.suspect?.[source]) {
      const { [source]: _gone, ...rest } = state.suspect
      state.suspect = rest
    }
    if (state.health?.[source]) state.health[source] = {}
    await this.persist()
  }

  /** 用户看过余额提醒：keep = 知道了、继续放在池里（以现在的余额为准重新开始看） */
  async ackSpent(source: string): Promise<void> {
    const state = await this.loadState()
    if (state.spent?.[source]) {
      const { [source]: done, ...rest } = state.spent
      state.spent = rest
      if (state.paid?.[source]) state.paid[source] = { balance: done!.to, at: new Date().toISOString() }
    }
    await this.persist()
  }

  /** 重新打开 charges 来源时清零累计 */
  async resetUsed(source: string): Promise<void> {
    const state = await this.loadState()
    delete state.used[source]
    await this.persist()
  }

  async overview(inp: PoolInputs): Promise<FreeOverview> {
    const cat = await this.catalog()
    const live = await loadLivePrices(this.ctx.paths.home)
    const state = await this.loadState()
    const entries = activeEntries(cat)
    const connected = new Set(Object.keys(inp.secrets.apikeys ?? {}).filter((id) => !inp.disabled.has(id)))
    const cands = await this.candidates(inp)
    const now = Date.now()
    const views: FreeEntryView[] = entries.map((e) => {
      const base = {
        id: e.id,
        kind: e.kind,
        ...localized(e),
        cycle: e.cycle,
        charges: e.charges,
        ...(e.kind === 'api' ? { proof: e.pool ?? 'list', ...((e.pool ?? 'list') === 'list' ? { proofModelCount: e.freeModels?.length ?? 0 } : {}) } : {}),
        gates: e.gates ?? [],
        ...(e.until ? { until: e.until } : {}),
        url: e.url,
        ...(e.note ? { note: e.note } : {}),
        ...(e.source ? { source: e.source } : {}),
        ...(e.checkin ? { checkin: e.checkin } : {}),
        ...(e.brand ? { brand: e.brand } : {}),
        ...(e.kind === 'api' && e.source && live.sources[e.source] ? (() => {
          const src = live.sources[e.source!]!
          const removed = Object.entries(src.removed).map(([model, v]) => ({ model, ...v }))
          return { liveCheckedAt: src.at, ...(removed.length ? { liveRemoved: removed } : {}) }
        })() : {}),
        ...(() => {
          const d = verifiedDaysAgo(e, now)
          const live = e.pool === 'priced'
          return d === null ? {} : { verifiedDays: d, fresh: live || d < VERIFY_WARN_DAYS ? ('ok' as const) : d < VERIFY_MAX_DAYS ? ('warn' as const) : ('stale' as const) }
        })(),
      }
      if (e.kind === 'checkin') return { ...base, status: inp.checkinKinds.has(e.checkin!) ? 'connected' : 'missing' }
      if (!connected.has(e.source!)) return { ...base, status: 'missing' }
      if (state.spent?.[e.source!]) return { ...base, status: 'spent' }
      if (state.suspect?.[e.source!]) return { ...base, status: 'suspect', suspectReason: state.suspect[e.source!]!.reason }
      // 最近 7 天这家的成功 / 失败（看得出额度还活着）
      ;(base as FreeEntryView).health = health7(state.health?.[e.source!])
      if (!e.charges && base.fresh === 'stale') return { ...base, status: 'stale' }
      // 要每天签到才有额度：今天还没签上（§14.38）
      if (e.needsCheckin && !(inp.config.checkedIn ?? []).includes(e.needsCheckin)) return { ...base, status: 'checkin' }
      if (!e.charges && needsConfirm(e.source!, [e], inp.config)) return { ...base, status: 'confirm', confirm: lang() === 'en' ? (e.confirmEn ?? e.confirm!) : e.confirm! }
      const cool = state.cooldown[e.source!]
      if (cool && Date.parse(cool) > now) return { ...base, status: 'cooling', coolingUntil: cool }
      if (e.charges) {
        const opt = inp.config.optIn?.[e.source!]
        if (!opt) return { ...base, status: 'optin' }
        const used = state.used[e.source!] ?? 0
        return { ...base, status: used >= opt.capTokens * 0.9 ? 'capped' : 'connected', used, capTokens: opt.capTokens }
      }
      return { ...base, status: 'connected' }
    })
    const rank = { spent: 0, suspect: 1, stale: 2, confirm: 3, checkin: 4, connected: 5, cooling: 6, optin: 7, capped: 8, missing: 9 }
    // 同一家的签到和 API 额度互相提示
    for (const v of views) {
      if (!v.brand) continue
      const rel = views.filter((o) => o.brand === v.brand && o.id !== v.id).map((o) => ({ id: o.id, kind: o.kind, name: o.name, status: o.status }))
      if (rel.length) v.related = rel
    }
    // 同一状态里：不扣钱的在前（最该先领的），其余按目录顺序。不换算成钱比大小（§14.39）
    views.sort((a, b) => rank[a.status] - rank[b.status] || Number(a.charges) - Number(b.charges))
    const api = views.filter((v) => v.kind === 'api')
    const ck = views.filter((v) => v.kind === 'checkin')
    const byId = new Map(entries.map((e) => [e.id, e]))
    const labels = new Map(inp.upstreams.map((u) => [u.name, u.label]))
    const labelOf = (source: string) => labels.get(source) ?? inp.secrets.apikeys?.[source]?.label ?? source
    const included = new Set(inp.config.include ?? [])
    const whyOf = (m: Member): string => {
      if (m.cycle === 'local') return L('本机模型', 'Local model')
      const e = m.entryId ? byId.get(m.entryId) : undefined
      if (e) return m.charges ? L(`${localized(e).name}（会扣钱，你设了上限）`, `${localized(e).name} (charges; you set a cap)`) : localized(e).name
      if (isCustomId(m.source) && inp.secrets.apikeys?.[m.source]?.free) return L('你标成免费额度的来源', 'A source you marked as free')
      if (included.has(m.alias)) return L('你核对后加进来的', 'You checked and added it')
      return L('平台标明价格为 0', 'Priced at 0 by the platform')
    }
    const view = (m: Member): PoolModelView => ({ alias: m.alias, source: m.source, label: labelOf(m.source), model: m.model, why: whyOf(m), cycle: m.cycle, charges: m.charges })
    const pool = TIERS.map((tier) => ({ tier, models: poolOrder(cands, tier, state).map(view) }))
    return {
      catalogUpdatedAt: cat.updatedAt,
      summary: {
        connected: api.filter((v) => v.status !== 'missing').length,
        missing: api.filter((v) => v.status === 'missing').length,
        checkinConnected: ck.filter((v) => v.status === 'connected').length,
        checkinMissing: ck.filter((v) => v.status === 'missing').length,
        poolModels: Object.fromEntries(pool.map((p) => [p.tier, p.models.length])) as Record<Tier, number>,
      },
      entries: views,
      pool,
      members: cands.map(view),
      custom: Object.entries(inp.secrets.apikeys ?? {})
        .filter(([id]) => isCustomId(id))
        .map(([id, s]) => ({ id, label: s.label ?? id.slice('custom-'.length), ...(s.free ? { cycle: s.cycle ?? 'forever' } : {}), ...(s.until ? { until: s.until } : {}) })),
      discoveries: (state.discoveries ?? []).map((d) => {
        if (d.kind === 'offer') {
          const e = byId.get(d.entryId ?? '')
          return { ...d, title: e ? L(`新的免费额度：${localized(e).name}`, `New free quota: ${localized(e).name}`) : d.id, ...(e ? { url: e.url } : {}) }
        }
        // 平台接口自己标了价格为 0 的新模型（§14.57：不再按名字猜）
        return { ...d, title: L(`${d.source} 上新了平台标价为 0 的模型 ${d.model}`, `${d.source} has a new model priced at 0 by the platform: ${d.model}`) }
      }),
      addable: (() => {
        const out: FreeOverview['addable'] = []
        const inPool = new Set(cands.map((m) => m.alias))
        for (const [source, cat] of Object.entries(inp.keyCat)) {
          if (!connected.has(source)) continue
          const url = entries.find((e) => e.kind === 'api' && e.source === source)?.url ?? KEY_PROVIDERS.find((p) => p.id === source)?.keyUrl
          for (const m of cat.models) {
            const alias = `${source}/${m.id}`
            if (inPool.has(alias) || included.has(alias) || NON_CHAT.test(m.id)) continue
            out.push({ source, label: labelOf(source), model: m.id, alias, ...(url ? { url } : {}) })
          }
        }
        return out
      })(),
      userAdded: (inp.config.include ?? []).filter((a) => a.includes('/')).map((alias) => {
        const source = alias.split('/')[0]!
        const model = alias.slice(source.length + 1)
        const src = live.sources[source]
        const hit = src?.userFlagged ? Object.entries(src.userFlagged).find(([m]) => m.toLowerCase() === model.toLowerCase())?.[1] : undefined
        return { alias, source, label: labelOf(source), model, ...(hit ? { warning: { ...hit, at: src!.at } } : {}) }
      }),
      alerts: Object.entries(state.spent ?? {}).map(([source, sp]) => ({ id: `spent:${source}:${sp.at}`, source, label: inp.upstreams.find((u) => u.name === source)?.label ?? source, ...sp })),
      config: inp.config,
    }
  }
}

/** 最近 7 天（北京时间）合计 */
function health7(days: Record<string, { ok: number; fail: number }> | undefined): { ok: number; fail: number } {
  const out = { ok: 0, fail: 0 }
  if (!days) return out
  for (let i = 0; i < 7; i++) {
    const v = days[beijingToday(new Date(Date.now() - i * 86_400_000))]
    if (v) {
      out.ok += v.ok
      out.fail += v.fail
    }
  }
  return out
}

/** free:<档> → 档；不是免费池返回 undefined */
export function tierOf(id: string): Tier | undefined {
  const m = /^free:(auto|smart|fast)$/.exec(id)
  return m ? (m[1] as Tier) : undefined
}

/** 校验 token 上限 */
export function parseCap(v: unknown): number {
  const n = Math.floor(Number(v))
  if (!Number.isFinite(n) || n < 10_000) throw new DshModelError('bad_cap', L('上限至少 1 万 token', 'The cap must be at least 10,000 tokens'))
  return n
}

export { beijingToday }
