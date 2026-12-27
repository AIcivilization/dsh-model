import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { chooseHome, dshHomeFromPkgRoot, resolveDshHome, uninstalledMarkers } from '../../src/home.js'
import { moveDir, moveHomeIfNeeded, rebaseJsonPaths } from '../../src/home-move.js'
import { createContext } from '../../src/context.js'
import { createBackup, openBackup, restoreBackup, sealBackup, shouldBackup } from '../../src/commands/backup.js'
import { tempCtx } from './helpers.js'

describe('数据目录跟着 DSH 走（§14.58）', () => {
  it('从插件所在位置认出 DSH 的数据目录', () => {
    const data = resolve('Users', 'a', '.dsh')
    const modules = join(data, 'profiles', 'desktop', 'node_modules')
    expect(dshHomeFromPkgRoot(join(modules, 'dsh-model'))).toBe(data)
    expect(dshHomeFromPkgRoot(join(modules, '.pnpm', 'dsh-model@1.0.0', 'node_modules', 'dsh-model'))).toBe(data)
    expect(dshHomeFromPkgRoot('D:\\DSH\\data\\profiles\\desktop\\node_modules\\dsh-model')).toBe('D:\\DSH\\data')
    expect(dshHomeFromPkgRoot('/usr/lib/node_modules/dsh-model')).toBeNull()
  })

  it('DSH_HOME 优先，其次插件位置，最后 ~/.dsh', () => {
    const pkg = resolve('p/.dsh/profiles/desktop/node_modules/dsh-model')
    const user = resolve('u')
    expect(resolveDshHome({ DSH_HOME: resolve('x') }, pkg, user)).toBe(resolve('x'))
    expect(resolveDshHome({}, pkg, user)).toBe(resolve('p/.dsh'))
    expect(resolveDshHome({}, '/usr/lib/node_modules/dsh-model', user)).toBe(join(user, '.dsh'))
  })

  it('新位置 / 老位置 / 明说的', () => {
    const opts = { pkgRoot: resolve('lib/node_modules/dsh-model'), userHome: resolve('u'), exists: () => false }
    const target = join(opts.userHome, '.dsh', 'dsh-model')
    const legacy = join(opts.userHome, '.dsh-model')
    const legacyOnly = (p: string) => p === legacy
    const both = (p: string) => p === legacy || p === target
    expect(chooseHome({}, opts)).toMatchObject({ home: target, pendingMove: false })
    expect(chooseHome({}, { ...opts, exists: legacyOnly })).toMatchObject({ home: legacy, target, pendingMove: true })
    expect(chooseHome({}, { ...opts, exists: both })).toMatchObject({ home: target, pendingMove: false })
    expect(chooseHome({ DSH_MODEL_HOME: resolve('z') }, { ...opts, exists: legacyOnly })).toMatchObject({ home: resolve('z'), pendingMove: false, explicit: true })
    expect(chooseHome({}, { ...opts, vps: true })).toMatchObject({ home: join('/home/dsh', '.dsh-model'), pendingMove: false })
    expect(uninstalledMarkers(chooseHome({}, opts))).toEqual([`${target}.uninstalled`, `${legacy}.uninstalled`])
  })

  it('台账里的路径跟着改', () => {
    const s = { dsh: { patchBackup: '/u/.dsh-model/backups/1/p.yml', patchFile: '/u/.dsh/profiles/d/p.yml', other: '/u/.dsh-model2/x' }, list: ['/u/.dsh-model'] }
    expect(rebaseJsonPaths(s, '/u/.dsh-model', '/u/.dsh/dsh-model')).toEqual({ dsh: { patchBackup: '/u/.dsh/dsh-model/backups/1/p.yml', patchFile: '/u/.dsh/profiles/d/p.yml', other: '/u/.dsh-model2/x' }, list: ['/u/.dsh/dsh-model'] })
  })

  it('setup / repair 前把老位置搬过去', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-model-home-'))
    const legacy = join(root, '.dsh-model')
    await mkdir(join(legacy, 'auth'), { recursive: true })
    await writeFile(join(legacy, 'auth', 'a.json'), '{}')
    await writeFile(join(legacy, 'state.json'), JSON.stringify({ engine: { versions: [] }, dsh: { patchBackup: join(legacy, 'backups', 'p.yml') } }))
    const ctx = await createContext({ HOME: root, USERPROFILE: root, DSH_HOME: join(root, '.dsh'), DSH_MODEL_MODE: 'local', DSH_MODEL_SERVICE: 'none' })
    // createContext 用的是 os.homedir()：测试里直接给 homeChoice
    const c = { ...ctx, homeChoice: { home: legacy, target: join(root, '.dsh', 'dsh-model'), legacy, pendingMove: true, explicit: false }, paths: { ...ctx.paths, home: legacy } }
    const moved = await moveHomeIfNeeded(c)
    expect(moved.paths.home).toBe(join(root, '.dsh', 'dsh-model'))
    expect(existsSync(legacy)).toBe(false)
    expect(existsSync(join(moved.paths.home, 'auth', 'a.json'))).toBe(true)
    const st = JSON.parse(await readFile(moved.paths.state, 'utf8'))
    expect(st.dsh.patchBackup).toBe(join(root, '.dsh', 'dsh-model', 'backups', 'p.yml'))
  })

  it('moveDir 新位置已存在时不覆盖', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-model-move-'))
    await mkdir(join(root, 'a'))
    await mkdir(join(root, 'b'))
    await writeFile(join(root, 'a', 'keep'), 'original')
    await writeFile(join(root, 'b', 'keep'), '1')
    await expect(moveDir(join(root, 'a'), join(root, 'b'))).rejects.toThrow()
    expect(await readFile(join(root, 'a', 'keep'), 'utf8')).toBe('original')
    expect(await readFile(join(root, 'b', 'keep'), 'utf8')).toBe('1')
  })
})

describe('导出 / 导入配置（§14.58）', () => {
  it('哪些进备份', () => {
    expect(shouldBackup('config.json')).toBe(true)
    expect(shouldBackup('auth/codex.json')).toBe(true)
    expect(shouldBackup('workbuddy/checkin/1.json')).toBe(true)
    expect(shouldBackup('auth/logs/x.log')).toBe(false)
    expect(shouldBackup('engine/versions/8/cli')).toBe(false)
    expect(shouldBackup('state.json')).toBe(false)
    expect(shouldBackup('bridge.json')).toBe(false)
    expect(shouldBackup('engine.stdout.log')).toBe(false)
  })

  it('加密：密码不对打不开', () => {
    const buf = sealBackup({ kind: 'dsh-model-backup', version: '1', createdAt: 'x', files: { 'a.json': 'e30=' } }, 'secret1')
    expect(openBackup(buf, 'secret1').files['a.json']).toBe('e30=')
    expect(() => openBackup(buf, 'wrong!')).toThrow()
    expect(() => openBackup(Buffer.from('hello'), 'secret1')).toThrow()
  })

  it('导出再导入：本机字段保留、原来的另存', async () => {
    const a = await tempCtx()
    await mkdir(join(a.ctx.paths.home, 'auth', 'logs'), { recursive: true })
    await writeFile(join(a.ctx.paths.home, 'config.json'), JSON.stringify({ port: 1111, dsh: { profile: 'p1', providerId: 'dsh-model' }, dshFreeOnly: true, remote: { mode: 'caddy' } }))
    await writeFile(join(a.ctx.paths.home, 'auth', 'x.json'), '{"t":1}')
    await writeFile(join(a.ctx.paths.home, 'auth', 'logs', 'big.log'), 'log')
    await writeFile(join(a.ctx.paths.home, 'bridge.json'), '{"port":1}')
    const { data, count } = await createBackup(a.ctx, 'secret1')
    expect(count).toBe(2)

    const b = await tempCtx()
    await mkdir(b.ctx.paths.home, { recursive: true })
    await writeFile(join(b.ctx.paths.home, 'config.json'), JSON.stringify({ port: 2222, dsh: { profile: 'p2', providerId: 'dsh-model' }, remote: { mode: 'off' } }))
    const r = await restoreBackup(b.ctx, openBackup(data, 'secret1'))
    expect(r.count).toBe(2)
    expect(r.saved && existsSync(join(r.saved, 'config.json'))).toBe(true)
    const cfg = JSON.parse(await readFile(join(b.ctx.paths.home, 'config.json'), 'utf8'))
    expect(cfg).toMatchObject({ port: 2222, dshFreeOnly: true, remote: { mode: 'off' }, dsh: { profile: 'p2' } })
    expect(await readFile(join(b.ctx.paths.home, 'auth', 'x.json'), 'utf8')).toBe('{"t":1}')
    expect(existsSync(join(b.ctx.paths.home, 'bridge.json'))).toBe(false)
  })

  it('导入不写到数据目录外面', async () => {
    const b = await tempCtx()
    const r = await restoreBackup(b.ctx, { kind: 'dsh-model-backup', version: '1', createdAt: 'x', files: { '../evil': 'eA==', '/abs': 'eA==', 'ok.json': 'e30=' } })
    expect(r.count).toBe(1)
    expect(existsSync(join(b.ctx.paths.home, '..', 'evil'))).toBe(false)
  })
})
