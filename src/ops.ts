// ops.ts — 各命令共用的流程：读全部状态、应用引擎配置、同步模型到 dsh

import type { Ctx } from './context.js'
import { COMPAT_PREFIXES } from './sources.js'
import { connectDshGroups, type DshGroup } from './dsh/connect.js'
import { listModels, waitHealthy, waitModelsChange, type ModelEntry } from './engine/client.js'
import { compatModelIndex, loadCompatUpstreams } from './engine/compat.js'
import { subscriptionMap } from './engine/sourcemap.js'
import { isPaidCost, safePick } from './dsh/pick.js'
import { writeEngineConfig } from './engine/config.js'
import { effectiveAliases, panelMarker } from './engine/merge.js'
import { DshModelError, isDshModelError } from './errors.js'
import { L } from './i18n.js'
import { DSH_KEY_NAME, findActive, loadKeys, type KeyStore } from './keys.js'
import { serviceFor } from './service/index.js'
import { loadConfig, loadState, saveConfig, saveState, withLock, type Config, type State } from './state.js'
import { ok, skip, warn } from './util/output.js'
import { exists, readText, writeInPlace } from './util/fs.js'

export interface All {
  config: Config
  state: State
  keys: KeyStore
}

export async function loadAll(ctx: Ctx): Promise<All> {
  const [config, state, keys] = await Promise.all([loadConfig(ctx), loadState(ctx), loadKeys(ctx)])
  return { config, state, keys }
}

export async function saveAll(ctx: Ctx, all: All): Promise<void> {
  await saveConfig(ctx, all.config)
  await saveState(ctx, all.state)
}

export function dshKey(keys: KeyStore): string {
  const k = findActive(keys, DSH_KEY_NAME)
  if (!k) throw new DshModelError('not_setup', L('还没有初始化', 'Not set up yet'), L('先执行 dsh-model setup', 'Run dsh-model setup first'))
  return k.key
}

/**
 * 写 engine.yaml；内容变了且服务已注册，就重启引擎并等它起来。
 * 不能指望引擎的热重载：我们原子写（临时文件 + rename）会换掉文件 inode，
 * Linux 上引擎的 fsnotify 盯着旧 inode，收不到变化（VPS 实测：写入后引擎一直是 0 个 OpenAI-compat）。
 */
export async function applyEngineConfig(ctx: Ctx, all: All): Promise<boolean> {
  return writeEngineConfig(ctx, all.config, all.keys)
}

/**
 * 改 key 后确认引擎真的换上了：热重载偶尔会漏掉一次变化（CI 上 macOS、Windows 都见过等 15 秒仍没生效）。
 * 没生效就原样再写一次配置文件，还不行就重启引擎。引擎没在运行时只写文件。
 */
export async function applyKeyChange(ctx: Ctx, all: All, probe: { accepts?: string; rejects?: string }): Promise<void> {
  await writeEngineConfig(ctx, all.config, all.keys)
  const port = all.config.port
  if (!(await waitHealthy(port, 1000))) return
  const works = (key: string) => listModels(port, key).then(() => true, () => false)
  const effective = async () => (!probe.accepts || (await works(probe.accepts))) && (!probe.rejects || !(await works(probe.rejects)))
  const wait = async (ms: number) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (await effective()) return true
      await new Promise((r) => setTimeout(r, 250))
    }
    return effective()
  }
  if (await wait(5000)) return
  await withLock(ctx, async () => {
    const text = await readText(ctx.paths.engineYaml)
    if (text !== null) await writeInPlace(ctx.paths.engineYaml, text, { owner: ctx.owner })
  })
  if (await wait(5000)) return
  if ((await restartEngineBestEffort(ctx, all)) && (await wait(5000))) return
  warn(L('引擎还没换上这次的 key 改动；稍后执行 dsh-model repair', 'The engine has not picked up this key change yet; run dsh-model repair later'))
}

/**
 * 兜底重启：热重载没生效时用。vps 模式下 bridge 以 dsh 用户运行，没有权限重启系统服务——
 * 这时只记警告不失败（实测：bridge 写完配置后 systemctl restart 被拒）。
 */
async function restartEngineBestEffort(ctx: Ctx, all: All): Promise<boolean> {
  if (ctx.serviceDisabled || !all.state.service) return false
  try {
    await serviceFor(ctx).restart()
    return waitHealthy(all.config.port, 15_000)
  } catch (error) {
    warn(L(`没能重启引擎（${isDshModelError(error) ? error.code : String(error)}）；稍后执行 dsh-model repair`, `Could not restart the engine (${isDshModelError(error) ? error.code : String(error)}); run dsh-model repair later`))
    return false
  }
}

/**
 * 把引擎当前的模型列表写进 dsh。dsh 没装 / 没接过线时只提示，不算失败。
 * before：login/logout 前的模型 id，用来等引擎热重载完成。
 */
export async function syncModels(ctx: Ctx, all: All, opts: { before?: string[]; profile?: string | null; force?: boolean; quiet?: boolean } = {}): Promise<string[]> {
  const key = dshKey(all.keys)
  const models = opts.before ? await waitModelsChange(all.config.port, key, opts.before) : await listModels(all.config.port, key)
  const ids = models.map((m) => m.id)
  const candidates = await dshCandidates(ctx, all, ids)
  // 每个来源只把挑中的模型写进 dsh（管理页勾选，或默认挑选）；统一端点照常提供全部
  const groups: DshGroup[] = []
  for (const c of candidates.values()) {
    // 组合是自己建的、免费池只有三个：全部显示
    // 只看免费时，没手动勾选过的来源放全部免费模型（默认挑选每家只挑 5 个，会把免费的筛掉）
    const showAll = c.source === 'combo' || c.source === 'free' ||
      ((all.config.dshFreeOnly === true || c.source === 'cliproxyapi') && !all.config.dshModels?.[c.source])
    // 默认不放任何计费模型，用户在「选模型」里亲手勾了才放（§14.37）；组合是用户自己建的，照放
    const showAllSafe = showAll && c.source !== 'combo' ? c.models.filter((m) => !isPaidCost(m.cost)).map((m) => m.id) : c.models.map((m) => m.id)
    const picked = new Set(showAll ? showAllSafe : safePick(c.models.map((m) => ({ id: m.id, name: m.name, rate: m.rate, cost: m.cost })), all.config.dshModels?.[c.source]))
    // 「只看免费模型」：只放免费的（免费池、免费、本机），计费 / 订阅 / 扣积分的都不放（§14.36）
    const freeOnly = all.config.dshFreeOnly === true
    const models = c.models.filter((m) => picked.has(m.id) && (!freeOnly || m.cost === 'free' || m.cost === 'local')).map(({ rate: _r, cost: _c, ...m }) => m)
    if (models.length) groups.push({ providerId: c.providerId, displayName: c.label, models })
  }
  // 免费池放在最前面，打开模型列表第一眼就能看到
  groups.sort((a, b) => Number(b.providerId === 'dsh-model-free') - Number(a.providerId === 'dsh-model-free'))
  try {
    const r = await connectDshGroups(ctx, all.state, all.keys, {
      port: all.config.port,
      key,
      groups,
      profile: opts.profile ?? all.config.dsh.profile,
      force: opts.force,
    })
    all.config.dsh.profile = r.location.profile
    r.warnings.forEach((w) => warn(w))
    if (!opts.quiet) {
      if (r.providers.length) {
        const summary = groups.map((g) => `${g.displayName} ${g.models.length}`).join(' · ')
        const shown = groups.reduce((n, g) => n + g.models.length, 0)
        const usable = [...candidates.values()].reduce((n, c) => n + c.models.length, 0)
        ;(r.changed ? ok : skip)(L(`dsh（${r.location.profile}）显示 ${shown} 个模型（共 ${usable} 个可用）：${summary}`, `dsh (${r.location.profile}) shows ${shown} of ${usable} models: ${summary}`))
      } else {
        skip(L('还没有登录任何上游，dsh 里暂时没有 dsh-model 的模型', 'No upstream logged in yet, so dsh has no dsh-model models for now'))
      }
    }
  } catch (error) {
    if (isDshModelError(error) && error.code === 'dsh_not_found') {
      warn(`${error.message}${error.hint ? ` — ${error.hint}` : ''}`)
    } else {
      throw error
    }
  }
  await saveAll(ctx, all)
  return ids
}

export interface DshCandidate {
  /** 来源 id（workbuddy / workbuddy-ai / opencode / codex …；归不了类的是 "other"） */
  source: string
  providerId: string
  label: string
  models: (DshGroup['models'][number] & { rate?: number; cost?: string })[]
}

/**
 * 每个来源可以放进 dsh 的全部模型（勾选列表也用它）。
 * 订阅模型名后缀"· 订阅"；已登录但没有可用订阅的来源（如 Kimi 没有 Kimi Code 套餐）不算，免得选了就报错。
 */
export async function dshCandidates(ctx: Ctx, all: All, ids?: string[]): Promise<Map<string, DshCandidate>> {
  const list = ids ?? (await listModels(all.config.port, dshKey(all.keys))).map((m) => m.id)
  const meta = compatModelIndex(await loadCompatUpstreams(ctx))
  const subs = await subscriptionMap(ctx, all.config.port)
  const native = await exists(panelMarker(ctx))
  const out = new Map<string, DshCandidate>()
  const push = (source: string, providerId: string, label: string, model: DshCandidate['models'][number]) => {
    let g = out.get(source)
    if (!g) out.set(source, (g = { source, providerId, label, models: [] }))
    g.models.push(model)
  }
  for (const id of list) {
    const m = meta.get(id)
    if (m?.group) {
      push(m.group, `dsh-model-${m.group}`, m.groupLabel ?? m.group, {
        id,
        name: m.dshName ?? m.displayName ?? id,
        ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
        ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
        input: m.image ? ['text', 'image'] : ['text'],
        // 推理档位（§14.56）：上游写明的或体检实测的，档位名就是发给上游的值
        ...(m.reasoning?.length ? { reasoningEfforts: Object.fromEntries(m.reasoning.map((l) => [l, l])) } : {}),
        ...(m.rate !== undefined ? { rate: m.rate } : {}),
        ...(m.cost ? { cost: m.cost } : {}),
      })
      continue
    }
    const s = subs.models.get(id)
    if (s && subs.noAccess.has(s.source)) continue
    if (s) push(s.source, `dsh-model-${s.source}`, s.label, { id, name: `${s.displayName ?? id} · ${L('订阅', 'subscription')}` })
    else if (native) push('cliproxyapi', all.config.dsh.providerId, 'CLIProxyAPI', { id, name: id })
    else push('other', all.config.dsh.providerId, L('订阅（dsh-model）', 'Subscriptions (dsh-model)'), { id, name: id })
  }
  return out
}

/** 引擎里带前缀（opencode/ workbuddy/ workbuddy-ai/）的模型是否正好等于期望：不能缺，也不能多（关掉的来源要消失） */
function aliasesMatch(models: ModelEntry[], expected: string[]): boolean {
  const want = new Set(expected)
  const prefixes = COMPAT_PREFIXES
  const have = models.map((m) => m.id).filter((id) => prefixes.some((p) => id.startsWith(p)))
  return have.length === want.size && have.every((id) => want.has(id))
}

/** 等引擎热重载后模型列表与期望一致（openai-compatibility 上游改动之后），最多 timeoutMs */
async function waitForAliases(port: number, key: string, expected: string[], timeoutMs = 6000): Promise<ModelEntry[]> {
  const deadline = Date.now() + timeoutMs
  let last: ModelEntry[] = []
  while (Date.now() < deadline) {
    try {
      last = await listModels(port, key)
      if (aliasesMatch(last, expected)) return last
    } catch {
      // 重载中
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  return last
}

/**
 * 全量同步：按当前的 OpenCode key / WorkBuddy 目录重写 engine.yaml → 等引擎加载 → 把模型清单写进 dsh。
 * setup、opencode key、bridge 发现目录变化时都走这里。
 */
export async function syncAll(ctx: Ctx, all: All, opts: { quiet?: boolean } = {}): Promise<string[]> {
  await applyEngineConfig(ctx, all)
  // 面板可以改变别名、移除模型。以合并后真正交给引擎的清单为准。
  const expected = effectiveAliases(await readText(ctx.paths.engineYaml)).filter(id => COMPAT_PREFIXES.some(p => id.startsWith(p)))
  const key = dshKey(all.keys)
  // 不看"这次有没有写文件"，而看引擎实际加载的模型是否与期望一致：别的进程可能已经写过同样的内容（VPS 实测），
  // 关掉一个来源时也要等它的模型真的消失，才把清单写进 dsh
  if (!aliasesMatch(await waitForAliases(all.config.port, key, expected, 8000), expected) && (await restartEngineBestEffort(ctx, all))) {
    await waitForAliases(all.config.port, key, expected, 8000)
  }
  return syncModels(ctx, all, { quiet: opts.quiet })
}
