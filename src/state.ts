// state.ts — config.json（用户意图）、state.json（安装台账）、.lock（命令互斥）
//
// state.json 是卸载与 repair 的唯一依据：dsh-model 写到 home 之外的每个文件都登记在这里。

import { AsyncLocalStorage } from 'node:async_hooks'
import { open, readFile, rm } from 'node:fs/promises'
import type { Ctx } from './context.js'
import { DshModelError } from './errors.js'
import { L } from './i18n.js'
import { ensureDir, readJson, writeJson } from './util/fs.js'
import { serialized } from './util/serial.js'

export const DEFAULT_PORT = 8317
export const PROVIDER_ID = 'dsh-model'

export type RemoteMode = 'off' | 'ssh' | 'tailscale' | 'caddy'

export interface Config {
  port: number
  engine: { version: string | null }
  dsh: { profile: string | null; providerId: string }
  upstreams: Record<string, { riskAcceptedAt?: string }>
  remote: { mode: RemoteMode; domain?: string; publicPort?: number }
  /** 出站代理：undefined = 还没定（setup 自动检测），null = 明确不用 */
  proxy?: string | null
  /** 每个来源在 dsh 里显示哪些模型（管理页勾选）；没有的来源用默认挑选，见 dsh/pick.ts */
  dshModels?: Record<string, string[]>
  /** dsh 的模型列表里只放免费的（免费池、免费模型、本机模型），计费、订阅、扣积分的都不放（设计 §14.36） */
  dshFreeOnly?: boolean
  /** 也在 dsh 里显示从真实请求学到「用不了」的模型（默认不显示，§14.42） */
  showBrokenModels?: boolean
  /** 关掉的来源（workbuddy / workbuddy-ai / opencode；引擎来源的开关存在凭据的 disabled 上） */
  disabledSources?: string[]
  /** WorkBuddy 只签到（2026-10 起它拦 dsh 的对话）：新装时把它的模型关掉，记一次就不再动，之后用户自己打开的不改回去 */
  workbuddyDefault?: 'checkin-only' | 'kept'
  /** 自定义组合切换（combo/<id>），见 combo.ts */
  combos?: { id: string; name: string; models: string[] }[]
  /** 免费池（设计 §14.25）：手动移出 / 加入的模型、用户打开了的会扣钱的来源及 token 上限 */
  freePool?: import('./free/pool.js').PoolConfig
  /** WorkBuddy bridge（统一端点下的自有组件） */
  bridge?: { port: number; riskNoticeAt?: string }
}

export type ServiceKind = 'launchd' | 'systemd-user' | 'systemd-system' | 'windows' | 'detached'

export interface DshState {
  dshHome: string
  profile: string
  patchFile: string
  credFile: string
  /** 首次接线前的原件；原件不存在时为 null（还原 = 删除我们新建的文件） */
  patchBackup: string | null
  credBackup: string | null
  patchExisted: boolean
  credExisted: boolean
  createdLlmEntry: boolean
  /** dsh-model 拥有的 llm-pi-ai provider id 与凭据 ref 名（卸载时只摘这些） */
  ownedProviders: string[]
  ownedRefs: string[]
  writtenPatchSha: string | null
  writtenCredSha: string | null
  connectedAt: string
  /** provider → 模型 id → dsh-model 上次写进去的推理档位（§14.56）：和这个不一样的是用户在 dsh 里改的，不覆盖 */
  autoReasoning?: Record<string, Record<string, string>>
  /** provider → 用户在 dsh 里自己设了推理档位的模型 id（出错时只提醒、不收回） */
  userReasoning?: Record<string, string[]>
}

export interface PluginRecord {
  name: string
  version: string
  /** 是 dsh-model 装的（卸载时才移除）；用户原本就装了的为 false */
  installedByUs: boolean
  installedAt: string
}

export interface State {
  plugins?: PluginRecord[]
  /** bridge 的系统服务（与引擎分开登记） */
  bridgeService?: { kind: ServiceKind; file: string; label: string }
  service?: { kind: ServiceKind; file: string; label: string }
  dsh?: DshState
  remote?: {
    mode: RemoteMode
    files: string[]
    caddyImportLine?: string
    caddyfile?: string
    tailscaleHttpsPort?: number
    /** caddy：对外地址与放行的防火墙端口 */
    publicUrl?: string
    firewallPort?: number
  }
  engine: { versions: string[]; previous?: string }
}

export function defaultConfig(): Config {
  return {
    port: DEFAULT_PORT,
    engine: { version: null },
    dsh: { profile: null, providerId: PROVIDER_ID },
    upstreams: {},
    remote: { mode: 'off' },
  }
}

export async function loadConfig(ctx: Ctx): Promise<Config> {
  const stored = await readJson<Partial<Config>>(ctx.paths.config)
  const base = defaultConfig()
  return {
    ...base,
    ...stored,
    engine: { ...base.engine, ...stored?.engine },
    dsh: { ...base.dsh, ...stored?.dsh },
    upstreams: { ...stored?.upstreams },
    remote: { ...base.remote, ...stored?.remote },
  }
}

export async function saveConfig(ctx: Ctx, config: Config): Promise<void> {
  await ensureHome(ctx)
  await writeJson(ctx.paths.config, config, { owner: ctx.owner })
}

export async function loadState(ctx: Ctx): Promise<State> {
  const stored = await readJson<Partial<State>>(ctx.paths.state)
  const state: State = { ...stored, engine: { versions: [], ...stored?.engine } }
  // 0.1.0 的台账没有所有权字段：那时只会写 dsh-model 端点与 DSH_MODEL_API_KEY
  if (state.dsh && !state.dsh.ownedProviders) state.dsh.ownedProviders = [PROVIDER_ID]
  if (state.dsh && !state.dsh.ownedRefs) state.dsh.ownedRefs = ['DSH_MODEL_API_KEY']
  return state
}

export async function saveState(ctx: Ctx, state: State): Promise<void> {
  await ensureHome(ctx)
  await writeJson(ctx.paths.state, state, { owner: ctx.owner })
}

export async function ensureHome(ctx: Ctx): Promise<void> {
  await ensureDir(ctx.paths.home, { owner: ctx.owner })
}

/**
 * 命令互斥：两个 setup 同时跑会互相踩配置。锁文件记 pid，持锁进程已不在就当过期锁清掉。
 */
/** 本进程（这条异步调用链）已经拿着锁：嵌套调用直接跑，不再等自己 */
const holding = new AsyncLocalStorage<string>()

/**
 * 改配置时的锁。跨进程靠锁文件（CLI 和守护进程互斥）；同一进程里的几处（守护进程里同时有页面操作和定时同步）
 * 排队一个一个来（§14.49）。以前同进程的第二处会把锁文件当成「自己留下的过期锁」删掉直接进去，两边同时读改写 config 会丢改动。
 */
export async function withLock<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  if (holding.getStore() === ctx.paths.lock) return fn()
  return serialized(`lock:${ctx.paths.lock}`, () => holding.run(ctx.paths.lock, () => lockFile(ctx, fn)))
}

async function lockFile<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  await ensureHome(ctx)
  const acquire = async () => {
    const handle = await open(ctx.paths.lock, 'wx', 0o600)
    await handle.writeFile(String(process.pid))
    await handle.close()
  }
  try {
    await acquire()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const pid = Number((await readFile(ctx.paths.lock, 'utf8').catch(() => '')).trim())
    if (pid && pid !== process.pid && isAlive(pid)) {
      throw new DshModelError('locked', L(`另一个 dsh-model 命令正在运行（pid ${pid}），等它结束再试`, `Another dsh-model command is running (pid ${pid}); try again when it finishes`), L('如果是终端里的命令停在等你输入，回到终端完成它', 'If a command in a terminal is waiting for your input, finish it there'))
    }
    await rm(ctx.paths.lock, { force: true })
    await acquire()
  }
  try {
    return await fn()
  } finally {
    await rm(ctx.paths.lock, { force: true })
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
