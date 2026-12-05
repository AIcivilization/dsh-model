// dsh/patch.ts — 在 profiles/<p>/cordis.patch.yml 里合并 / 移除 llm-pi-ai 的 providers.<id>
//
// dsh 的规则（0.2.0-rc.2 实测）：
// - patch 是顶层 YAML 数组；条目的 config 会整块替换，所以只能合并进已有的 llm-pi-ai 条目，不能另起一条；
// - 空文件或只有注释会让 dsh 启动失败，删空时至少留 []；
// - Web UI 保存可能丢掉 config 内的注释，所以识别靠 provider 键名，不靠注释标记。
// 这里全是纯函数（文本进、文本出），方便用 fixture 测。

import YAML, { isMap, isSeq, type Document, type YAMLMap, type YAMLSeq } from 'yaml'
import { DshModelError } from '../errors.js'
import { L } from '../i18n.js'

export const LLM_ENTRY_ID = 'llm-pi-ai'
export const LLM_ENTRY_NAME = '@deepseek-ai/dsh-llm-pi-ai'

export interface DshModel {
  id: string
  name: string
  contextWindow?: number
  maxTokens?: number
  input?: ('text' | 'image')[]
  /** 推理档位（§14.56）：dsh 的档位名 → 发给上游的 reasoning_effort。dsh-model 查实了才写 */
  reasoningEfforts?: Record<string, string>
}

export interface ProviderSpec {
  displayName: string
  apiKeyEnv: string
  api: 'openai-completions'
  baseURL: string
  /** dsh 的请求兼容开关；dsh-model 只在有推理档位时写 supportsDeveloperRole: false（§14.56） */
  compat?: Record<string, unknown>
  models: DshModel[]
}

function parse(text: string | null): Document {
  const src = text ?? ''
  const doc = YAML.parseDocument(src.trim() ? src : '[]\n')
  if (doc.errors.length) {
    throw new DshModelError('patch_invalid', L(`dsh 的 cordis.patch.yml 有 YAML 语法错误：${doc.errors[0]?.message}`, `dsh cordis.patch.yml has a YAML error: ${doc.errors[0]?.message}`))
  }
  if (doc.contents == null) doc.contents = doc.createNode([]) as unknown as typeof doc.contents
  if (!isSeq(doc.contents)) {
    throw new DshModelError('patch_invalid', L('dsh 的 cordis.patch.yml 顶层不是数组，不敢改', 'dsh cordis.patch.yml is not a top-level array; refusing to edit'))
  }
  return doc
}

function seqOf(doc: Document): YAMLSeq {
  return doc.contents as unknown as YAMLSeq
}

function findEntry(doc: Document): { entry: YAMLMap; index: number } | null {
  const items = seqOf(doc).items
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (isMap(item) && item.get('id') === LLM_ENTRY_ID) return { entry: item, index: i }
  }
  return null
}

function stringify(doc: Document): string {
  const out = doc.toString({ lineWidth: 0 })
  return out.endsWith('\n') ? out : out + '\n'
}

/** 读出当前的 providers.<id>（没有返回 null） */
export function readProvider(text: string | null, providerId: string): Record<string, unknown> | null {
  const doc = parse(text)
  const found = findEntry(doc)
  const providers = found?.entry.getIn(['config', 'providers'])
  if (!isMap(providers)) return null
  const node = providers.get(providerId, true)
  return node ? ((node as { toJSON(): unknown }).toJSON() as Record<string, unknown>) : null
}

/** 写入（或替换）providers.<id>；llm-pi-ai 条目不存在就新建。
 * autoPrev：上次 dsh-model 自己写进去的推理档位（模型 id → 写的内容），用来分清哪些是用户在 dsh 里改的（§14.56）。
 * 返回这次 dsh-model 写的推理档位（auto），和保留下来的用户自己设的（user） */
export function upsertProvider(text: string | null, providerId: string, spec: ProviderSpec, autoPrev?: Record<string, string>): { text: string; createdLlmEntry: boolean; auto: Record<string, string>; user: string[] } {
  const doc = parse(text)
  let found = findEntry(doc)
  let createdLlmEntry = false
  if (!found) {
    seqOf(doc).add(doc.createNode({ id: LLM_ENTRY_ID, name: LLM_ENTRY_NAME, config: { providers: {} } }))
    found = findEntry(doc)!
    createdLlmEntry = true
  }
  const { entry } = found
  let cfg = entry.get('config', true)
  if (cfg == null) {
    entry.set('config', doc.createNode({ providers: {} }))
    cfg = entry.get('config', true)
  }
  if (!isMap(cfg)) {
    throw new DshModelError('patch_invalid', L('llm-pi-ai 条目的 config 不是普通映射（可能是 !!js 表达式），不敢改', 'The llm-pi-ai entry config is not a plain mapping (maybe a !!js expression); refusing to edit'))
  }
  let providers = cfg.get('providers', true)
  if (providers == null) {
    cfg.set('providers', doc.createNode({}))
    providers = cfg.get('providers', true)
  }
  if (!isMap(providers)) {
    throw new DshModelError('patch_invalid', L('llm-pi-ai 的 providers 不是映射，不敢改', 'llm-pi-ai providers is not a mapping; refusing to edit'))
  }
  // 空的 {} 是 flow 样式，写入内容后改成块样式，和 dsh 自己写的风格一致
  ;(providers as YAMLMap).flow = false
  const prev = providers.get(providerId, true)
  const kept = keepUserSettings(prev ? ((prev as { toJSON(): unknown }).toJSON() as Record<string, unknown>) : {}, spec, autoPrev)
  providers.set(providerId, doc.createNode(kept.spec))
  return { text: stringify(doc), createdLlmEntry, auto: kept.auto, user: kept.user }
}

/** 用户在 dsh 设置里给 dsh-model 的模型开的推理等级、请求兼容开关（§14.50）：同步时保留，不归 dsh-model 管 */
const USER_ROUTE_KEYS = ['reasoning', 'compat'] as const
const USER_MODEL_KEYS = ['reasoningEfforts', 'compat'] as const

/** 键排好序的 JSON：同样的内容不管 YAML 里什么顺序都一样 */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v)
}

/**
 * 以前同步时整个 provider 节点直接换成新的，用户在 dsh「设置 → 模型 → 推理等级」里打开的等级，
 * 下一次同步（最迟半小时）就被抹掉，dsh-model 的模型永远调不了推理强度。现在按模型 id 把这几项带过去。
 *
 * 推理档位（§14.56）dsh-model 自己也会写（查实了的）。分法：旧节点里的档位和 dsh-model 上次写的一样 → 是我们的，
 * 换成这次查到的（查不到了就去掉）；不一样 → 是用户在 dsh 里改的，原样保留，dsh-model 不覆盖。
 * 兼容开关：dsh-model 给的是默认值，用户在 dsh 里设过的同名开关以用户为准。
 */
export function keepUserSettings(prev: Record<string, unknown>, spec: ProviderSpec, autoPrev: Record<string, string> = {}): { spec: ProviderSpec; auto: Record<string, string>; user: string[] } {
  const out: Record<string, unknown> = { ...spec }
  for (const k of USER_ROUTE_KEYS) {
    const p = prev[k]
    if (p === undefined || p === null) continue
    if (out[k] === undefined) out[k] = p
    else if (k === 'compat' && typeof p === 'object' && typeof out[k] === 'object') out[k] = { ...(out[k] as object), ...(p as object) }
  }
  const prevModels = new Map(
    (Array.isArray(prev.models) ? prev.models : [])
      .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string')
      .map((m) => [m.id as string, m]),
  )
  const auto: Record<string, string> = {}
  const user: string[] = []
  // 不是模型列表的节点（别的 provider 形状）：原样写
  if (!Array.isArray(spec.models)) return { spec: out as unknown as ProviderSpec, auto, user }
  out.models = spec.models.map((m) => {
    const old = prevModels.get(m.id)
    const next: Record<string, unknown> = { ...m }
    const oldEfforts = old?.reasoningEfforts
    const userEfforts = oldEfforts !== undefined && oldEfforts !== null && stableJson(oldEfforts) !== autoPrev[m.id]
    if (userEfforts) {
      next.reasoningEfforts = oldEfforts
      user.push(m.id)
    } else if (m.reasoningEfforts) {
      auto[m.id] = stableJson(m.reasoningEfforts)
    }
    if (old) for (const k of USER_MODEL_KEYS) if (k !== 'reasoningEfforts' && next[k] === undefined && old[k] !== undefined && old[k] !== null) next[k] = old[k]
    return next
  })
  // 开了推理的模型，dsh 会把系统提示改用 developer 角色发，而且引擎原样转给上游（实测）；不少上游不认这个角色。
  // 所以有推理档位时让 dsh 照旧用 system 角色（用户在 dsh 里自己设过这个开关就以用户为准）
  if ((out.models as Record<string, unknown>[]).some((m) => m.reasoningEfforts)) {
    const compat = (out.compat && typeof out.compat === 'object' ? out.compat : {}) as Record<string, unknown>
    if (compat.supportsDeveloperRole === undefined) out.compat = { ...compat, supportsDeveloperRole: false }
  }
  return { spec: out as unknown as ProviderSpec, auto, user }
}

/**
 * 移除 providers.<id>。dropEntryIfEmpty：llm-pi-ai 条目是我们建的、且移除后只剩空壳，就整条删掉。
 */
export function removeProvider(text: string | null, providerId: string, dropEntryIfEmpty: boolean): { text: string; changed: boolean } {
  const doc = parse(text)
  const found = findEntry(doc)
  const providers = found?.entry.getIn(['config', 'providers'], true)
  if (!found || !isMap(providers) || !providers.has(providerId)) return { text: text ?? '[]\n', changed: false }
  providers.delete(providerId)
  if (dropEntryIfEmpty && providers.items.length === 0) {
    const cfg = found.entry.get('config', true)
    const cfgOnlyProviders = isMap(cfg) && cfg.items.length === 1
    const entryKeys = found.entry.items.map((p) => String((p.key as { value?: unknown })?.value ?? p.key))
    const onlyStdKeys = entryKeys.every((k) => k === 'id' || k === 'name' || k === 'config')
    if (cfgOnlyProviders && onlyStdKeys) seqOf(doc).items.splice(found.index, 1)
  }
  if (seqOf(doc).items.length === 0) seqOf(doc).flow = true // 写成 []，dsh 不接受空 patch
  return { text: stringify(doc), changed: true }
}
