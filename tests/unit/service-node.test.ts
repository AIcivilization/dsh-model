import { describe, expect, it } from 'vitest'
import type { Ctx } from '../../src/context.js'
import { bridgeEnv, type ServiceSpec } from '../../src/service/index.js'
import { nodeChildEnv, resolveServiceNode } from '../../src/service/node-runtime.js'
import { renderSupervise, renderVbs } from '../../src/service/windows.js'

const existing = (paths: string[]) => (p: string) => paths.includes(p)

describe('service node runtime: pick a standalone Node under Electron', () => {
  it('uses the current process when not running inside Electron', () => {
    const r = resolveServiceNode({ platform: 'win32', electron: false, execPath: 'C:\\Program Files\\nodejs\\node.exe', env: {}, exists: () => false })
    expect(r).toEqual({ path: 'C:\\Program Files\\nodejs\\node.exe', electron: false, source: 'current' })
  })

  it('prefers DSH_MODEL_NODE when it points to an existing file', () => {
    const r = resolveServiceNode({
      platform: 'win32',
      electron: true,
      execPath: 'C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe',
      env: { DSH_MODEL_NODE: '"D:\\Tools\\nodejs\\node.exe"', PATH: 'C:\\nodejs' },
      exists: existing(['D:\\Tools\\nodejs\\node.exe', 'C:\\nodejs\\node.exe']),
    })
    expect(r).toEqual({ path: 'D:\\Tools\\nodejs\\node.exe', electron: false, source: 'override' })
  })

  it('picks node.exe from PATH before the common install folders', () => {
    const r = resolveServiceNode({
      platform: 'win32',
      electron: true,
      execPath: 'C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe',
      env: { Path: 'C:\\Windows\\system32;C:\\Users\\me\\scoop\\shims', ProgramFiles: 'C:\\Program Files' },
      exists: existing(['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\me\\scoop\\shims\\node.exe']),
    })
    expect(r).toEqual({ path: 'C:\\Users\\me\\scoop\\shims\\node.exe', electron: false, source: 'path' })
  })

  it('finds node.exe in the usual Windows install folders', () => {
    const r = resolveServiceNode({
      platform: 'win32',
      electron: true,
      execPath: 'C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe',
      env: { ProgramFiles: 'C:\\Program Files' },
      exists: existing(['C:\\Program Files\\nodejs\\node.exe']),
    })
    expect(r).toEqual({ path: 'C:\\Program Files\\nodejs\\node.exe', electron: false, source: 'common' })
  })

  it('falls back to the standalone node provisioned by DSH', () => {
    const node = 'C:\\Users\\a\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\node\\bin\\node.exe'
    const r = resolveServiceNode({
      platform: 'win32',
      electron: true,
      execPath: 'C:\\Users\\a\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe',
      env: { USERPROFILE: 'C:\\Users\\a' },
      home: 'C:\\Users\\a',
      dshHome: 'C:\\Users\\a\\.dsh',
      exists: existing([node]),
    })
    expect(r).toEqual({ path: node, electron: false, source: 'dsh-runtime' })
  })

  it('uses the standalone node shipped inside the desktop app as a last resort', () => {
    const appNode = 'C:\\Users\\a\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\primary-runtime\\dependencies\\node\\bin\\node.exe'
    const r = resolveServiceNode({
      platform: 'win32',
      electron: true,
      execPath: 'C:\\Users\\a\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe',
      env: {},
      home: 'C:\\Users\\a',
      dshHome: 'C:\\Users\\a\\.dsh',
      exists: existing([appNode]),
    })
    expect(r).toEqual({ path: appNode, electron: false, source: 'dsh-runtime' })
  })

  it('falls back to Electron only when no standalone node exists at all', () => {
    const r = resolveServiceNode({
      platform: 'win32',
      electron: true,
      execPath: 'C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe',
      env: {},
      home: 'C:\\Users\\a',
      dshHome: 'C:\\Users\\a\\.dsh',
      exists: () => false,
    })
    expect(r).toEqual({ path: 'C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe', electron: true, source: 'electron-fallback' })
  })

  it('does not inherit ELECTRON_RUN_AS_NODE for a standalone node child', () => {
    const env = nodeChildEnv({ path: 'C:\\nodejs\\node.exe', electron: false, source: 'path' }, { PATH: 'C:\\nodejs', ELECTRON_RUN_AS_NODE: '1' })
    expect(env.PATH).toBe('C:\\nodejs')
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(nodeChildEnv({ path: 'C:\\Apps\\DeepSeek Harness.exe', electron: true, source: 'electron-fallback' }, {}).ELECTRON_RUN_AS_NODE).toBe('1')
  })
})

describe('windows service: render with the resolved runtime', () => {
  const spec: ServiceSpec = {
    label: 'dsh-model-bridge',
    file: 'C:\\Users\\张 三\\.dsh-model\\services\\dsh-model-bridge.json',
    program: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\pkg\\bin\\dsh-model.js', 'bridge', 'run'],
    workingDirectory: 'C:\\x',
    stdoutPath: 'C:\\x\\bridge.stdout.log',
    home: 'C:\\x',
  }

  it('does not write ELECTRON_RUN_AS_NODE when the runtime is a standalone node', () => {
    const s: ServiceSpec = { ...spec, runtime: { path: 'C:\\Program Files\\nodejs\\node.exe', electron: false, source: 'common' }, env: { ELECTRON_RUN_AS_NODE: '1' } }
    const vbs = renderVbs(s)
    expect(vbs).toContain('sh.Run """C:\\Program Files\\nodejs\\node.exe"" ')
    expect(vbs).not.toContain('ELECTRON_RUN_AS_NODE')
    expect(renderSupervise(s).env.ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('keeps ELECTRON_RUN_AS_NODE only for the Electron fallback', () => {
    const s: ServiceSpec = { ...spec, runtime: { path: 'C:\\Apps\\DeepSeek Harness.exe', electron: true, source: 'electron-fallback' } }
    expect(renderVbs(s)).toContain('sh.Environment("Process")("ELECTRON_RUN_AS_NODE") = "1"')
    expect(renderSupervise(s).env.ELECTRON_RUN_AS_NODE).toBe('1')
  })
})

describe('bridge env: Electron flag follows the resolved runtime', () => {
  const ctx = { paths: { home: 'C:\\x' } } as unknown as Ctx
  it('does not set ELECTRON_RUN_AS_NODE for a standalone node', () => {
    const env = bridgeEnv(ctx, null, { path: 'C:\\nodejs\\node.exe', electron: false, source: 'path' })
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.DSH_MODEL_HOME).toBe('C:\\x')
  })
  it('sets ELECTRON_RUN_AS_NODE for the Electron fallback', () => {
    expect(bridgeEnv(ctx, null, { path: 'C:\\Apps\\DeepSeek Harness.exe', electron: true, source: 'electron-fallback' }).ELECTRON_RUN_AS_NODE).toBe('1')
  })
})
