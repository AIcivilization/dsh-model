// service/node-runtime.ts — 后台服务（以及从桌面版里起的命令行）用哪个 Node 跑
//
// 从 DSH 桌面版里安装 / 修复时，process.execPath 是 DeepSeek Harness.exe（Electron）。
// 不能把它写进常驻服务：Windows 桌面版更新器按完整映像路径等待 DeepSeek Harness.exe 退出，
// 后台服务不退出更新就永远装不上（issue #10）。所以 Electron 下解析一个独立的 node：
//   1. DSH_MODEL_NODE 显式指定
//   2. PATH 里的 node / node.exe
//   3. 常见安装目录
//   4. DSH 自己的独立 Node 运行时（dsh-runtimes 或桌面版安装目录里的那份）
// 都找不到才退回 Electron 本身（带 ELECTRON_RUN_AS_NODE=1）：服务还能跑，但可能再次阻塞桌面版更新。

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

export interface ServiceNode {
  /** node 可执行文件的绝对路径 */
  path: string
  /** 是不是 Electron 本体（需要 ELECTRON_RUN_AS_NODE=1 才能当 Node 用） */
  electron: boolean
  /** 从哪找到的（日志 / 排查用） */
  source: 'override' | 'current' | 'path' | 'common' | 'dsh-runtime' | 'electron-fallback'
}

export interface ServiceNodeOptions {
  env?: NodeJS.ProcessEnv
  execPath?: string
  electron?: boolean
  platform?: NodeJS.Platform
  home?: string
  dshHome?: string
  exists?: (path: string) => boolean
}

/** Windows 的环境变量名不区分大小写（Path / PATH 都可能） */
function envValue(env: NodeJS.ProcessEnv, key: string, platform: NodeJS.Platform): string | undefined {
  const direct = env[key]
  if (direct !== undefined) return direct
  if (platform !== 'win32') return undefined
  const lower = key.toLowerCase()
  for (const [k, v] of Object.entries(env)) if (k.toLowerCase() === lower) return v
  return undefined
}

const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')

/** 找到的第一个存在的候选；没有就 undefined */
function firstExisting(candidates: string[], exists: (path: string) => boolean): string | undefined {
  for (const c of candidates) if (c && exists(c)) return c
  return undefined
}

/** 常见安装目录（Windows 的 nodejs 默认位置、nvm-windows、Volta、Scoop；macOS / Linux 的包管理器位置） */
function commonNodePaths(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string[] {
  const out: string[] = []
  if (platform === 'win32') {
    const programFiles = envValue(env, 'ProgramFiles', platform)
    if (programFiles) out.push(win32.join(programFiles, 'nodejs', 'node.exe'))
    const programFilesX86 = envValue(env, 'ProgramFiles(x86)', platform)
    if (programFilesX86) out.push(win32.join(programFilesX86, 'nodejs', 'node.exe'))
    const localAppData = envValue(env, 'LOCALAPPDATA', platform)
    if (localAppData) {
      out.push(win32.join(localAppData, 'Programs', 'nodejs', 'node.exe'))
      out.push(win32.join(localAppData, 'Volta', 'bin', 'node.exe'))
    }
    const nvmSymlink = envValue(env, 'NVM_SYMLINK', platform)
    if (nvmSymlink) out.push(win32.join(nvmSymlink, 'node.exe'))
    const userProfile = envValue(env, 'USERPROFILE', platform) || home
    if (userProfile) out.push(win32.join(userProfile, 'scoop', 'shims', 'node.exe'))
    return out
  }
  out.push('/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node', posix.join(home, '.volta', 'bin', 'node'), posix.join(home, '.local', 'bin', 'node'))
  return out
}

/** DSH 自带的独立 Node：先看数据目录里的运行时，再看桌面版安装目录里的（都没有就跳过） */
function dshNodePaths(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string, dshHome: string | undefined, execPath: string): string[] {
  const path = platform === 'win32' ? win32 : posix
  const exe = platform === 'win32' ? 'node.exe' : 'node'
  const resolvedDshHome = dshHome || envValue(env, 'DSH_HOME', platform) || path.join(home, '.dsh')
  const out = [path.join(resolvedDshHome, 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'node', 'bin', exe)]
  // 桌面版安装目录里的独立 Node（不是 resources/runtime/bin/node：那是个包着 Electron 的启动脚本）
  const appDir = path.dirname(execPath)
  if (platform === 'win32') out.push(win32.join(appDir, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe'))
  else if (platform === 'darwin') out.push(posix.join(appDir, '..', 'Resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node'))
  else out.push(posix.join(appDir, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node'))
  return out
}

export function resolveServiceNode(options: ServiceNodeOptions = {}): ServiceNode {
  const env = options.env ?? process.env
  const execPath = options.execPath ?? process.execPath
  const electron = options.electron ?? Boolean(process.versions.electron)
  const platform = options.platform ?? process.platform
  const exists = options.exists ?? existsSync
  const home = options.home ?? homedir()
  const path = platform === 'win32' ? win32 : posix
  const exe = platform === 'win32' ? 'node.exe' : 'node'

  // 1. 显式指定优先（DSH_MODEL_NODE 指向独立 node 可执行文件）
  const override = unquote(envValue(env, 'DSH_MODEL_NODE', platform) ?? '')
  if (override && exists(override)) return { path: override, electron: false, source: 'override' }

  // 普通 Node 进程（终端、npm 全局装、已经迁移好的服务）：自己就是独立 Node
  if (!electron) return { path: execPath, electron: false, source: 'current' }

  // 2. PATH 里的 node / node.exe
  const pathValue = envValue(env, 'PATH', platform) ?? ''
  const fromPath = firstExisting(
    pathValue
      .split(platform === 'win32' ? ';' : ':')
      .map((d) => unquote(d))
      .filter(Boolean)
      .map((d) => path.join(d, exe)),
    exists,
  )
  if (fromPath) return { path: fromPath, electron: false, source: 'path' }

  // 3. 常见安装目录
  const common = firstExisting(commonNodePaths(env, platform, home), exists)
  if (common) return { path: common, electron: false, source: 'common' }

  // 4. DSH 自己的独立 Node
  const dsh = firstExisting(dshNodePaths(env, platform, home, options.dshHome, execPath), exists)
  if (dsh) return { path: dsh, electron: false, source: 'dsh-runtime' }

  // 5. 实在没有独立 Node：退回 Electron 本体，至少服务能跑
  return { path: execPath, electron: true, source: 'electron-fallback' }
}

/** 用解析出的 Node 起子进程时的环境：Electron 才带 ELECTRON_RUN_AS_NODE=1，独立 node 不需要（也去掉继承来的） */
export function nodeChildEnv(runtime: ServiceNode, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base }
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[k]
  if (runtime.electron) env.ELECTRON_RUN_AS_NODE = '1'
  return env
}
