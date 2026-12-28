// engine/config.ts — 将 config.json + keys.json 合并到 engine.yaml（CLIProxyAPI v8 格式）
//
// 安全底线：api-keys 为空时引擎完全不鉴权（实测），所以没有可用 key 就拒绝生成。

import YAML from 'yaml'
import { join } from 'node:path'
import type { Ctx } from '../context.js'
import { DshModelError } from '../errors.js'
import { L } from '../i18n.js'
import { activeKeys, type KeyStore } from '../keys.js'
import { loadConfig, withLock, type Config } from '../state.js'
import { managedPath, mergeEngineConfig, type ManagedConfig } from './merge.js'
import { exists, readJson, readText, writeInPlace, writeJson } from '../util/fs.js'
import { loadCompatUpstreams, renderCompat, type CompatUpstream } from './compat.js'
import { ensureMgmt, loadMgmt } from './mgmt.js'
import { PKG_ROOT } from '../util/pkg.js'

const HEADER = [
  '# Managed by dsh-model. Use Advanced settings to open the CLIProxyAPI panel.',
  '# 通过 dsh-model 高级设置打开 CLIProxyAPI 面板。',
].join('\n')

export function renderEngineConfig(ctx: Ctx, config: Config, keys: KeyStore, port = config.port, compat: CompatUpstream[] = [], mgmtSecret = ''): string {
  const apiKeys = activeKeys(keys).map((k) => k.key)
  if (apiKeys.length === 0) {
    throw new DshModelError('no_api_keys', L('没有可用的 key，拒绝生成引擎配置（空 key 列表会让引擎不做鉴权）', 'No active keys; refusing to write engine config (an empty key list disables engine auth)'))
  }
  const doc = {
    'config-version': 8,
    server: { host: '127.0.0.1', port },
    // 管理接口：有密钥才打开（只监听本机。面板另走有时限的本机会话），给 dsh-model 自己做登录 / 开关 / 用量统计（设计 §14.4）
    management: { 'allow-remote': false, 'secret-key': mgmtSecret, 'disable-control-panel': true },
    access: { 'api-keys': apiKeys },
    oauth: { 'auth-dir': ctx.paths.auth },
    models: { catalog: join(PKG_ROOT, 'engine-model-catalog.json') },
    routing: { strategy: 'fill-first' },
    ...(config.proxy ? { requests: { 'proxy-url': config.proxy } } : {}),
    ...(compat.length ? { 'api-keys': { 'openai-compatibility': renderCompat(compat) } } : {}),
    observability: {
      logs: { 'logging-to-file': true, 'logs-max-total-size-mb': 50, 'request-log': false },
      // 用量记录给守护进程统计 key / 来源 / 模型的速度与稳定性；它每 5 秒取一次，保留 10 分钟足够兜住停顿
      ...(mgmtSecret ? { usage: { 'usage-statistics-enabled': true, 'redis-usage-queue-retention-seconds': 600 } } : {}),
    },
  }
  return `${HEADER}\n${YAML.stringify(doc)}`
}

// An upgraded daemon may receive its first panel edit before setup/repair has
// run. Record what dsh currently generates so removed providers stay removed.
export async function ensureManagedBaseline(ctx: Ctx, keys: KeyStore, secret: string): Promise<void> {
  if (await exists(managedPath(ctx))) return
  const config = await loadConfig(ctx)
  const generated = renderEngineConfig(ctx, config, keys, config.port, await loadCompatUpstreams(ctx), secret)
  const { managed } = mergeEngineConfig(null, generated, null, [])
  await writeJson(managedPath(ctx), managed, { owner: ctx.owner })
}

/** 写 engine.yaml；内容没变就不动（避免引擎无谓的热重载）。返回是否写了 */
export async function writeEngineConfig(ctx: Ctx, config: Config, keys: KeyStore): Promise<boolean> {
  return withLock(ctx, async () => {
    const existing = await loadMgmt(ctx)
    const mgmt = existing?.secret ? existing : await ensureMgmt(ctx)
    const generated = renderEngineConfig(ctx, config, keys, config.port, await loadCompatUpstreams(ctx), mgmt.secret)
    const previous = await readJson<ManagedConfig>(managedPath(ctx))
    const current = await readText(ctx.paths.engineYaml)
    const revoked = keys.keys.filter(k => k.revokedAt).map(k => k.key)
    const { text, managed } = mergeEngineConfig(current, generated, previous, revoked, !existing?.secret)
    if (current !== text) {
      if (await readText(ctx.paths.engineYaml) !== current) {
        throw new DshModelError('engine_config_changed', L('引擎配置刚被修改，请重试', 'Engine settings just changed. Please retry.'))
      }
      // 原地写，保留 inode，让 Linux 上的 fsnotify 也能收到变化。
      await writeInPlace(ctx.paths.engineYaml, text, { owner: ctx.owner })
    }
    if (JSON.stringify(previous) !== JSON.stringify(managed)) await writeJson(managedPath(ctx), managed, { owner: ctx.owner })
    return current !== text
  })
}
