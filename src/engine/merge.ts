// CLIProxyAPI also edits engine.yaml. Update just the fields dsh-model owns.
// The previous generated values are fingerprints, never another copy of credentials.
import YAML from 'yaml'
import { isDeepStrictEqual as equal } from 'node:util'
import { join } from 'node:path'
import type { Ctx } from '../context.js'
import { DshModelError } from '../errors.js'
import { L } from '../i18n.js'
import { sha256 } from '../util/fs.js'

type Row = Record<string, unknown>
const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
// A native save can reorder YAML mapping keys without changing their values.
const fingerprint = (v: unknown) => sha256(JSON.stringify(v, (_key, value) =>
  isRow(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value) ?? 'undefined')
const compatPath = ['api-keys', 'openai-compatibility']
const keyPath = ['access', 'api-keys']
const proxyPath = ['requests', 'proxy-url']
const catalogPath = ['models', 'catalog']
const identity = (row: Row) => String(row.alias || row.name)
const signatures = (rows: Row[]) => rows.map(row => ({ id: identity(row), hash: fingerprint(row) }))

function invalid(): never {
  throw new DshModelError('engine_config_invalid', L('无法安全合并 engine.yaml，已保留原文件。请检查 YAML 和来源配置。', 'Cannot safely merge engine.yaml. Check the YAML and provider settings. The file was left intact.'))
}

function rows(v: unknown): Row[] {
  if (v == null) return []
  if (!Array.isArray(v) || !v.every(isRow)) invalid()
  return v
}

export const managedPath = (ctx: Ctx) => join(ctx.paths.engineDir, 'managed-config.json')
export const panelMarker = (ctx: Ctx) => join(ctx.paths.engineDir, 'panel-enabled')

export function effectiveAliases(text: string | null): string[] {
  if (!text) return []
  const doc = YAML.parseAllDocuments(text)[0]
  if (!doc || doc.errors.length) invalid()
  return rows(valueAt(doc, compatPath)).filter(p => !p.disabled)
    .flatMap(p => rows(p.models).filter(m => !m.disabled).map(identity))
}

function valueAt(doc: YAML.Document, path: string[]): unknown {
  const value = doc.getIn(path)
  return YAML.isCollection(value) ? value.toJSON() : value
}

function snapshot(doc: YAML.Document) {
  const providers = rows(valueAt(doc, compatPath))
  return {
    proxy: fingerprint(doc.getIn(proxyPath)),
    catalog: fingerprint(doc.getIn(catalogPath)),
    secret: fingerprint(doc.getIn(['management', 'secret-key'])),
    keys: (valueAt(doc, keyPath) as string[]).map(fingerprint),
    providers: providers.map(p => ({
      name: String(p.name), hash: fingerprint(p), base: fingerprint(p['base-url']), keys: fingerprint(p.keys),
      models: signatures(rows(p.models)),
    })),
  }
}

export type ManagedConfig = ReturnType<typeof snapshot>

// Three-way merge by provider name and model alias. Keep additions, edits and deletions
// made in the native panel, even when another provider or model changes in dsh-model.
function mergeProviders(current: Row[], next: Row[], previous: ManagedConfig['providers']): Row[] {
  const before = new Map(previous.map(p => [p.name, p]))
  const after = new Map(next.map(p => [p.name, p]))
  const merged: Row[] = []
  for (const provider of current) {
    const name = String(provider.name)
    const old = before.get(name)
    const fresh = after.get(name)
    after.delete(name)
    if (!old) {
      merged.push(provider)
      continue
    }
    if (old.hash === fingerprint(provider)) {
      if (fresh) merged.push(fresh)
      continue
    }
    if (!fresh) {
      // Do not delete a provider the user has taken over.
      merged.push(provider)
      continue
    }
    const row = { ...provider }
    if (old.base === fingerprint(row['base-url'])) row['base-url'] = fresh['base-url']
    if (old.keys === fingerprint(row.keys)) row.keys = fresh.keys
    if (Array.isArray(row.models)) {
      const original = new Map(old.models.map(m => [m.id, m.hash]))
      const wanted = new Map(rows(fresh.models).map(m => [identity(m), m]))
      const models: Row[] = []
      for (const model of rows(row.models)) {
        const id = identity(model)
        const replacement = wanted.get(id)
        wanted.delete(id)
        if (fingerprint(model) !== original.get(id)) models.push(model)
        else if (replacement) models.push(replacement)
      }
      for (const [id, model] of wanted) if (!original.has(id)) models.push(model)
      row.models = models
    }
    merged.push(row)
  }
  for (const [name, provider] of after) if (!before.has(String(name))) merged.push(provider)
  return merged
}

export function mergeEngineConfig(current: string | null, generated: string, previous: ManagedConfig | null, revoked: string[], resetSecret = false) {
  const next = YAML.parseDocument(generated)
  const managed = snapshot(next)
  if (current === null) return { text: generated, managed }
  const docs = YAML.parseAllDocuments(current)
  const doc = docs[0]
  if (!doc || docs.some(d => d.errors.length) || !YAML.isMap(doc.contents)) invalid()
  let changed = false
  const read = (path: string[]) => valueAt(doc, path)
  const put = (path: string[], value: unknown) => {
    if (equal(read(path), value)) return
    changed = true
    if (value === undefined) doc.deleteIn(path)
    else doc.setIn(path, doc.createNode(value))
  }
  // These fields belong to the local transport. The panel rejects changes to them
  // before they reach the engine. Keep the engine's bcrypt hash when possible.
  for (const path of [['server','host'], ['server','port'], ['management','allow-remote'],
    ['management','disable-control-panel'], ['oauth','auth-dir']]) put(path, next.getIn(path))
  const secretPath = ['management','secret-key']
  if (resetSecret || !read(secretPath) || (previous && previous.secret !== managed.secret)) put(secretPath, next.getIn(secretPath))
  const existing = read(keyPath) ?? []
  if (!Array.isArray(existing) || !existing.every(k => typeof k === 'string')) invalid()
  const active = valueAt(next, keyPath) as string[]
  const keys = existing.filter(k => !revoked.includes(k) && (!previous?.keys.includes(fingerprint(k)) || active.includes(k)))
  for (const key of active) if (!keys.includes(key)) keys.push(key)
  put(keyPath, keys)

  for (const [path, last] of [[proxyPath, previous?.proxy], [catalogPath, previous?.catalog]] as const) {
    const live = read(path)
    if (last ? fingerprint(live) === last : live === undefined) put(path, next.getIn(path))
  }
  const live = rows(read(compatPath))
  const fresh = rows(valueAt(next, compatPath))
  const merged = mergeProviders(live, fresh, previous?.providers ?? [])
  if (merged.length || live.length) put(compatPath, merged.length ? merged : undefined)
  return { text: changed ? docs.map(d => d.toString({ lineWidth: 0 })).join('') : current, managed }
}
