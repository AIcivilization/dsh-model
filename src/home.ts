// home.ts — dsh-model 的数据目录放在哪（设计 §14.58，issue #7）
//
// 数据跟着 DSH 走：默认 <DSH 的数据目录>/dsh-model（DSH 的数据目录 = DSH_HOME，默认 ~/.dsh）。
// 便携版 DSH 把 profiles 放在自己目录里，插件装在 <DSH 数据目录>/profiles/<profile>/node_modules/dsh-model，
// 所以从本包所在的位置就能认出 DSH 的数据目录，不用用户设任何东西：整个 DSH 拷走，dsh-model 的数据也跟着走。
//
// 顺序：DSH_MODEL_HOME（明说的）> <DSH 数据目录>/dsh-model（已经有了）> 老位置 ~/.dsh-model（还没搬）> 新位置。
// 老位置还在、新位置没有时先照旧用老位置，setup / repair 会把它搬过去（home-move.ts）。
// dsh-vps 上不变：/home/dsh/.dsh-model（root 的管理小服务认这个路径，服务器也没有 C 盘问题）。
//
// 本文件不依赖其他模块：插件宿主端（plugin/index.js）直接引用编译后的 dist/home.js，两边算出来的一定一样。

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep, win32 } from 'node:path'

export const HOME_DIRNAME = 'dsh-model'
export const LEGACY_DIRNAME = '.dsh-model'
export const VPS_USER_HOME_DIR = '/home/dsh'

/**
 * 从本包所在的位置认出 DSH 的数据目录：…/<DSH 数据目录>/profiles/<profile>/node_modules/dsh-model → <DSH 数据目录>。
 * 认不出（npm 全局装的、开发目录里跑的）返回 null
 */
export function dshHomeFromPkgRoot(pkgRoot: string): string | null {
  const s = /^[A-Za-z]:[\\/]|^\\\\/.test(pkgRoot) ? '\\' : sep
  const parts = pkgRoot.split(/[\\/]+/)
  // 从后往前找 …/profiles/<p>/node_modules/…（pnpm 的真实路径 …/node_modules/.pnpm/x@1/node_modules/x 也认得出）
  for (let i = parts.length - 1; i >= 3; i--) {
    if (parts[i] === 'node_modules' && parts[i - 2] === 'profiles' && parts[i - 1]) {
      const head = parts.slice(0, i - 2)
      const joined = head.join(s)
      if (!joined) return null
      // Windows 的 "C:" 要补上分隔符
      return /^[A-Za-z]:$/.test(joined) ? joined + s : joined
    }
  }
  return null
}

/** DSH 的数据目录：DSH_HOME > 从本包位置认出来的 > ~/.dsh */
export function resolveDshHome(env: NodeJS.ProcessEnv, pkgRoot: string, userHome = homedir()): string {
  if (env.DSH_HOME) return resolve(env.DSH_HOME)
  return dshHomeFromPkgRoot(pkgRoot) ?? join(userHome, '.dsh')
}

export interface HomeChoice {
  /** 现在用的数据目录 */
  home: string
  /** 数据该在的位置（DSH 数据目录下） */
  target: string
  /** 老位置（~/.dsh-model） */
  legacy: string
  /** 还在老位置、该搬了（home === legacy，target 还没有） */
  pendingMove: boolean
  /** DSH_MODEL_HOME 明说的：不搬 */
  explicit: boolean
}

export interface HomeOptions {
  pkgRoot: string
  userHome?: string
  vps?: boolean
  exists?: (p: string) => boolean
}

export function chooseHome(env: NodeJS.ProcessEnv, opts: HomeOptions): HomeChoice {
  const userHome = opts.userHome ?? homedir()
  const has = opts.exists ?? existsSync
  if (opts.vps) {
    const legacy = join(VPS_USER_HOME_DIR, LEGACY_DIRNAME)
    const home = env.DSH_MODEL_HOME ? resolve(env.DSH_MODEL_HOME) : legacy
    return { home, target: home, legacy, pendingMove: false, explicit: Boolean(env.DSH_MODEL_HOME) }
  }
  const legacy = join(userHome, LEGACY_DIRNAME)
  const dshHome = resolveDshHome(env, opts.pkgRoot, userHome)
  const target = /^[A-Za-z]:\\|^\\\\/.test(dshHome) ? win32.join(dshHome, HOME_DIRNAME) : join(dshHome, HOME_DIRNAME)
  if (env.DSH_MODEL_HOME) {
    const home = resolve(env.DSH_MODEL_HOME)
    return { home, target: home, legacy, pendingMove: false, explicit: true }
  }
  if (target === legacy || has(target) || !has(legacy)) return { home: target, target, legacy, pendingMove: false, explicit: false }
  return { home: legacy, target, legacy, pendingMove: true, explicit: false }
}

/** 「用户卸载过」：<home>.uninstalled；还没搬过时老位置旁边的标记也算 */
export function uninstalledMarkers(choice: HomeChoice): string[] {
  return [...new Set([`${choice.home}.uninstalled`, `${choice.legacy}.uninstalled`])]
}
