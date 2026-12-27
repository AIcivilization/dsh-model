// context.ts — 运行模式与所有路径
//
// local：普通用户在 Mac / Linux / Windows 上自用，状态跟着 DSH 走：<DSH 数据目录>/dsh-model（见 home.ts），服务是用户级的
// vps  ：检测到 dsh-vps（/opt/dsh-vps），需要 root；引擎以 dsh 用户运行，状态在 /home/dsh/.dsh-model
//
// 测试与特殊场景可用环境变量覆盖：DSH_MODEL_MODE、DSH_MODEL_HOME、DSH_HOME、DSH_MODEL_SERVICE=none

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DshModelError } from './errors.js'
import { chooseHome, resolveDshHome, type HomeChoice } from './home.js'
import { PKG_ROOT } from './util/pkg.js'
import { L } from './i18n.js'
import type { Owner } from './util/fs.js'
import { run } from './util/exec.js'
import { hasUserSystemd } from './service/systemd.js'

export type Mode = 'local' | 'vps'

export const VPS_ROOT = '/opt/dsh-vps'
export const VPS_USER = 'dsh'
export const VPS_USER_HOME = '/home/dsh'

export interface Paths {
  home: string
  config: string
  state: string
  keys: string
  engineYaml: string
  engineDir: string
  versionsDir: string
  current: string
  auth: string
  replaced: string
  backups: string
  logs: string
  tmp: string
  lock: string
}

export interface Ctx {
  mode: Mode
  platform: 'darwin' | 'linux' | 'win32'
  paths: Paths
  /** vps 模式：dsh-model 写出的文件归这个用户 */
  owner?: Owner
  /** vps 模式：引擎以这个用户运行（login 时 sudo -u） */
  runAs?: string
  /** dsh 的 DSH_HOME */
  dshHome: string
  /** 数据目录是怎么选的：还在老位置 ~/.dsh-model 时 setup / repair 会搬（home-move.ts） */
  homeChoice?: HomeChoice
  isRoot: boolean
  /** DSH_MODEL_SERVICE=none 时跳过系统服务（测试用，引擎由调用方自己起） */
  serviceDisabled: boolean
  /** 本机 Linux 没有可用的用户级 systemd，后台进程由 dsh-model 直接管理 */
  detached?: boolean
  env: NodeJS.ProcessEnv
}

export function detectMode(env: NodeJS.ProcessEnv = process.env, platform = process.platform): Mode {
  const forced = env.DSH_MODEL_MODE
  if (forced === 'local' || forced === 'vps') return forced
  return platform === 'linux' && existsSync(VPS_ROOT) ? 'vps' : 'local'
}

export function makePaths(home: string): Paths {
  const engineDir = join(home, 'engine')
  const auth = join(home, 'auth')
  return {
    home,
    config: join(home, 'config.json'),
    state: join(home, 'state.json'),
    keys: join(home, 'keys.json'),
    engineYaml: join(home, 'engine.yaml'),
    engineDir,
    versionsDir: join(engineDir, 'versions'),
    current: join(engineDir, 'current'),
    auth,
    replaced: join(auth, '.replaced'),
    backups: join(home, 'backups'),
    logs: join(auth, 'logs'), // 引擎把日志写在 auth-dir/logs 下（实测 v8.0.13）
    tmp: join(home, 'tmp'),
    lock: join(home, '.lock'),
  }
}

export async function createContext(env: NodeJS.ProcessEnv = process.env): Promise<Ctx> {
  const platform = process.platform
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') {
    throw new DshModelError('unsupported_platform', L(`暂不支持这个平台：${platform}（支持 macOS、Linux、Windows）`, `Unsupported platform: ${platform} (macOS, Linux and Windows are supported)`))
  }
  const mode = detectMode(env, platform)
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
  const serviceDisabled = env.DSH_MODEL_SERVICE === 'none'

  if (mode === 'vps') {
    const homeChoice = chooseHome(env, { pkgRoot: PKG_ROOT, vps: true })
    return {
      mode,
      platform,
      paths: makePaths(homeChoice.home),
      homeChoice,
      owner: await lookupOwner(VPS_USER),
      runAs: VPS_USER,
      dshHome: env.DSH_HOME ? resolve(env.DSH_HOME) : join(VPS_USER_HOME, '.dsh'),
      isRoot,
      serviceDisabled,
      env,
    }
  }

  const homeChoice = chooseHome(env, { pkgRoot: PKG_ROOT })
  const detached = platform === 'linux' && (serviceDisabled || env.DSH_MODEL_SERVICE === 'detached' || !(await hasUserSystemd(env)))
  return {
    mode,
    platform,
    paths: makePaths(homeChoice.home),
    homeChoice,
    dshHome: resolveDshHome(env, PKG_ROOT),
    isRoot,
    detached,
    serviceDisabled,
    env,
  }
}

/** vps 模式下要改系统服务 / Caddy，必须 root */
export function requireRootInVps(ctx: Ctx): void {
  if (ctx.mode === 'vps' && !ctx.isRoot && !ctx.serviceDisabled) {
    throw new DshModelError(
      'need_root',
      L('检测到 dsh-vps，这台机器按 VPS 模式运行，需要 root。', 'dsh-vps detected: running in VPS mode, which needs root.'),
      L('请用 sudo 重新执行，例如：sudo dsh-model setup', 'Re-run with sudo, e.g. sudo dsh-model setup'),
    )
  }
}

async function lookupOwner(user: string): Promise<Owner | undefined> {
  const [u, g] = await Promise.all([run('id', ['-u', user]), run('id', ['-g', user])])
  if (u.code !== 0 || g.code !== 0) return undefined
  return { uid: Number(u.stdout.trim()), gid: Number(g.stdout.trim()) }
}
