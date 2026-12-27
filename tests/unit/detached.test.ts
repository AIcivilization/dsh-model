import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { serviceFor, serviceKind } from '../../src/service/index.js'
import { hasUserSystemd } from '../../src/service/systemd.js'
import { tempCtx } from './helpers.js'

describe('local Linux service selection (#13)', () => {
  it.skipIf(process.platform === 'win32')('distinguishes a disconnected user bus from a degraded manager', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-model-systemctl-'))
    const env = { PATH: dir }
    try {
      expect(await hasUserSystemd(env)).toBe(false)
      for (const [state, code, expected] of [['offline', 1, false], ['', 1, false], ['running', 0, true], ['degraded', 1, true], ['starting', 1, true]] as const) {
        await writeFile(join(dir, 'systemctl'), `#!/bin/sh\n[ "$*" = "--user is-system-running" ] || exit 2\necho "${state}"\nexit ${code}\n`, { mode: 0o755 })
        expect(await hasUserSystemd(env)).toBe(expected)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps native service managers on managed hosts', async () => {
    const { ctx, root } = await tempCtx()
    try {
      const linux = { ...ctx, platform: 'linux' as const, detached: true }
      expect(serviceKind(linux)).toBe('detached')
      expect(serviceKind({ ...linux, detached: false })).toBe('systemd-user')
      expect(serviceKind({ ...linux, mode: 'vps' })).toBe('systemd-system')
      expect(serviceKind({ ...linux, platform: 'darwin' })).toBe('launchd')
      expect(serviceKind({ ...linux, platform: 'win32' })).toBe('windows')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses the configured bridge port and bearer and never spawns over an occupied port', async () => {
    const { ctx, root } = await tempCtx()
    const seen: string[] = []
    const server = createServer((req, res) => {
      seen.push(`${req.url} ${req.headers.authorization}`)
      res.writeHead(req.headers.authorization === 'Bearer correct' ? 200 : 401).end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as { port: number }).port
      const svc = serviceFor({ ...ctx, platform: 'linux', detached: true }, 'bridge')
      await mkdir(ctx.paths.home)
      const configure = (secret: string) => writeFile(join(ctx.paths.home, 'bridge.json'), JSON.stringify({ port, secret }))
      await configure('correct')
      expect((await svc.status()).running).toBe(true)
      expect(seen).toEqual(['/status Bearer correct'])
      await configure('wrong')
      await expect(svc.start()).rejects.toMatchObject({ code: 'service_failed' })
      expect(seen.at(-1)).toBe('/status Bearer wrong')
    } finally {
      server.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
