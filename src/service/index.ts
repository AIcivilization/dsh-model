// service/index.ts — 引擎与 bridge 的后台服务

import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Ctx } from '../context.js'
import type { ServiceKind } from '../state.js'
import { currentBinary } from '../engine/install.js'
import { PKG_ROOT } from '../util/pkg.js'
import { launchd } from './launchd.js'
import { detachedService } from './detached.js'
import { resolveServiceNode, type ServiceNode } from './node-runtime.js'
import { systemd } from './systemd.js'
import { windowsService } from './windows.js'

export const SERVICE_LABEL = 'com.dsh-model.engine'
export const UNIT_NAME = 'dsh-model-engine.service'
export const BRIDGE_LABEL = 'com.dsh-model.bridge'
export const BRIDGE_UNIT = 'dsh-model-bridge.service'

export type ServiceName = 'engine' | 'bridge'

export interface ServiceStatus {
  installed: boolean
  running: boolean
  paused?: boolean
  pid?: number
  detail?: string
}

export interface ServiceSpec {
  label: string
  file: string
  program: string[]
  workingDirectory: string
  stdoutPath: string
  user?: string
  home: string
  env?: Record<string, string>
  /** 跑服务用哪个 Node（Windows 的隐藏启动脚本、bridge 的 program[0]；Electron 下解析独立 node，见 node-runtime.ts） */
  runtime?: ServiceNode
}

export interface ServiceManager {
  kind: ServiceKind
  spec: ServiceSpec
  install(): Promise<void>
  start(options?: { automatic?: boolean }): Promise<void>
  stop(): Promise<void>
  restart(): Promise<void>
  status(): Promise<ServiceStatus>
  uninstall(): Promise<void>
  /** 不写文件，只给出将要写的内容（repair / 测试用） */
  render(): string
}

export function serviceKind(ctx: Ctx): ServiceKind {
  if (ctx.mode === 'vps') return 'systemd-system'
  if (ctx.platform === 'win32') return 'windows'
  if (ctx.platform === 'linux' && ctx.detached) return 'detached'
  return ctx.platform === 'darwin' ? 'launchd' : 'systemd-user'
}

/** bridge 是 Node 进程：用解析出的 Node 的绝对路径，加上本包的入口 */
function bridgeProgram(runtime: ServiceNode): string[] {
  return [runtime.path, join(PKG_ROOT, 'bin', 'dsh-model.js'), 'bridge', 'run']
}

/**
 * bridge 进程的环境：DSH_MODEL_HOME；有代理时让 Node 的 fetch 走代理（NODE_USE_ENV_PROXY，Node ≥ 22.21），
 * 但国内版 WorkBuddy 的域名与本机回环直连。
 */
export function bridgeEnv(ctx: Ctx, proxy: string | null | undefined, runtime: ServiceNode = resolveServiceNode({ env: ctx.env, dshHome: ctx.dshHome })): Record<string, string> {
  return {
    DSH_MODEL_HOME: ctx.paths.home,
    // 只有退回 Electron 本体时才需要；独立 node 不设，免得服务看起来还像桌面版
    ...(runtime.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ...(proxy ? { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: '127.0.0.1,localhost,::1,.tencent.com,.codebuddy.cn,.workbuddy.cn,.qq.com' } : {}),
  }
}

export function serviceFor(ctx: Ctx, name: ServiceName = 'engine', proxy?: string | null): ServiceManager {
  const kind = serviceKind(ctx)
  const runtime = resolveServiceNode({ env: ctx.env, dshHome: ctx.dshHome })
  const label = name === 'engine' ? (kind === 'launchd' ? SERVICE_LABEL : UNIT_NAME) : kind === 'launchd' ? BRIDGE_LABEL : BRIDGE_UNIT
  const common = {
    program: name === 'engine' ? [currentBinary(ctx), '-config', ctx.paths.engineYaml] : bridgeProgram(runtime),
    workingDirectory: ctx.paths.home,
    stdoutPath: join(ctx.paths.home, `${name}.stdout.log`),
    home: ctx.paths.home,
    runtime,
    ...(name === 'bridge' ? { env: bridgeEnv(ctx, proxy, runtime) } : {}),
  }
  if (kind === 'windows') return windowsService({ ...common, label: name === 'engine' ? 'dsh-model-engine' : 'dsh-model-bridge', file: join(ctx.paths.home, 'services', `${name === 'engine' ? 'dsh-model-engine' : 'dsh-model-bridge'}.json`) })
  if (kind === 'launchd') return launchd({ ...common, label, file: join(homedir(), 'Library/LaunchAgents', `${label}.plist`) })
  if (kind === 'detached') return detachedService(ctx, name, { ...common, label: name, file: join(ctx.paths.home, 'services', `${name}.pid`) })
  if (kind === 'systemd-user') return systemd('systemd-user', { ...common, label, file: join(homedir(), '.config/systemd/user', label) })
  return systemd('systemd-system', { ...common, label, file: join('/etc/systemd/system', label), user: ctx.runAs })
}

/** 独立进程无需注册系统服务，直接执行目标操作，避免首次安装时启动两次。 */
export async function installService(svc: ServiceManager, restart: boolean): Promise<void> {
  if (svc.kind === 'detached' && restart) return svc.restart()
  await svc.install()
  if (restart) await svc.restart()
}
