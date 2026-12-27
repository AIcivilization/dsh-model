// 真引擎 + 真 bridge，测试使用临时数据、非默认端口和返回 offline 的 systemctl，不碰宿主服务。
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { main } from '../../src/cli.js'
import { createContext } from '../../src/context.js'
import { serviceFor, type ServiceManager } from '../../src/service/index.js'
import { checkLocalServices } from '../../src/service/watch.js'
import { findFreePort } from '../../src/util/port.js'
import { apply } from '../../plugin/index.js'

describe.runIf(process.platform === 'linux')('plugin without user systemd (#13)', () => {
  let root: string
  let engine: ServiceManager
  let bridge: ServiceManager
  const disposers: Array<() => void> = []
  const check = () => checkLocalServices(() => false)
  const ready = async (svc: ServiceManager) => {
    await expect.poll(async () => (await svc.status()).running, { timeout: 15_000 }).toBe(true)
    const pid = (await svc.status()).pid
    expect(pid).toBeGreaterThan(1)
    return pid!
  }
  const exit = async (svc: ServiceManager) => {
    process.kill(await ready(svc), 'SIGTERM')
    await expect.poll(async () => (await svc.status()).pid, { timeout: 10_000 }).toBeUndefined()
  }
  function loadPlugin() {
    apply({
      effect: (setup: () => () => void) => disposers.push(setup()),
      inject: () => {},
    })
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-model-no-systemd-'))
    const home = join(root, 'dsh-model')
    const profile = join(root, 'profiles', 'web')
    await mkdir(profile, { recursive: true })
    await mkdir(home)
    await writeFile(join(root, 'systemctl'), '#!/bin/sh\necho offline\nexit 1\n', { mode: 0o755 })
    vi.stubEnv('PATH', root + ':' + process.env.PATH)
    vi.stubEnv('DSH_HOME', root)
    vi.stubEnv('DSH_MODEL_HOME', home)
    vi.stubEnv('DSH_MODEL_MODE', 'local')
    vi.stubEnv('DSH_MODEL_DSH_VERSION', '0.3.0-rc.2')
    vi.stubEnv('DSH_MODEL_SERVICE', undefined)
    vi.stubEnv('DSH_MODEL_NO_AUTO_SETUP', undefined)
    vi.stubEnv('DSH_MODEL_NO_APP_DISCOVERY', '1')
    const fixture = (n: string) => readFile(join(__dirname, '../fixtures/dsh', n))
    await writeFile(join(profile, 'cordis.patch.yml'), await fixture('no-llm.yml'))
    await writeFile(join(root, '.credentials.yaml'), await fixture('credentials.yml'))
    const port = await findFreePort(32000 + Math.floor(Math.random() * 10000))
    await writeFile(join(home, 'config.json'), JSON.stringify({ port, bridge: { port: await findFreePort(port + 100) } }))
    const ctx = await createContext()
    engine = serviceFor(ctx)
    bridge = serviceFor(ctx, 'bridge')
    expect(engine.kind).toBe('detached')
    expect(bridge.kind).toBe('detached')
    expect(await main(['setup', '--skip-opencode', '--skip-workbuddy', '--skip-dsh-plugin', '--proxy', 'none'])).toBe(0)
  }, 90_000)

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    try {
      if (bridge?.kind === 'detached' && existsSync(bridge.spec.file)) await bridge.stop()
      if (engine?.kind === 'detached' && existsSync(engine.spec.file)) await engine.stop()
      if (root) await rm(root, { recursive: true, force: true })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('cold starts both services on apply and keeps the same PIDs across repeated loads', async () => {
    await exit(engine)
    await exit(bridge)
    loadPlugin()
    loadPlugin()
    const pids = await Promise.all([ready(engine), ready(bridge)])
    await Promise.all([check(), check()])
    expect(await Promise.all([ready(engine), ready(bridge)])).toEqual(pids)
  })

  it('runs the two-minute check and only replaces the exited process', async () => {
    const timers = vi.spyOn(globalThis, 'setInterval')
    loadPlugin()
    const tick = timers.mock.calls.find(([, ms]) => ms === 120_000)?.[0] as () => Promise<void>
    expect(tick).toBeTypeOf('function')
    const originalEngine = await ready(engine)
    const originalBridge = await ready(bridge)
    await exit(bridge)
    await tick()
    const newBridge = await ready(bridge)
    expect(newBridge).not.toBe(originalBridge)
    expect(await ready(engine)).toBe(originalEngine)
    await exit(engine)
    await tick()
    expect(await ready(engine)).not.toBe(originalEngine)
    expect(await ready(bridge)).toBe(newBridge)
  })

  it('honors manual stop until service start', async () => {
    const other = await ready(bridge)
    expect(await main(['service', 'stop'])).toBe(0)
    await check()
    expect(await engine.status()).toMatchObject({ running: false, paused: true, pid: undefined })
    expect(await ready(bridge)).toBe(other)
    expect(await main(['service', 'start'])).toBe(0)
    await ready(engine)
  })

  it('ignores a reused PID, the uninstall marker and disposed watches, and supports none in the plugin', async () => {
    const marker = engine.spec.home + '.uninstalled'
    const other = await ready(bridge)
    await exit(engine)
    await writeFile(engine.spec.file, JSON.stringify({ pid: other, token: 'different-process' }))
    await writeFile(marker, 'uninstalled')
    await check()
    expect((await engine.status()).running).toBe(false)
    await rm(marker)
    await checkLocalServices(() => true)
    expect((await engine.status()).running).toBe(false)
    vi.stubEnv('DSH_MODEL_SERVICE', 'none')
    try {
      expect((await createContext()).serviceDisabled).toBe(true)
      loadPlugin()
      await ready(engine)
      expect(await ready(bridge)).toBe(other)
    } finally {
      vi.stubEnv('DSH_MODEL_SERVICE', undefined)
    }
  })

  it('repairs and uninstalls without systemctl and does not recreate the data directory', async () => {
    const old = await Promise.all([ready(engine), ready(bridge)])
    await rm(join(root, 'systemctl'))
    // 删掉模拟命令后只查临时目录，不能意外调到 CI 机器上的 systemctl。
    vi.stubEnv('PATH', root)
    expect(await main(['repair'])).toBe(0)
    expect(await ready(engine)).not.toBe(old[0])
    expect(await ready(bridge)).not.toBe(old[1])
    expect(await main(['uninstall', '--yes'])).toBe(0)
    await check()
    expect(existsSync(engine.spec.home)).toBe(false)
  })
})
