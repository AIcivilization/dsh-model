import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decryptStorageValue, findTraeCredential, findTraeCredentials, pickTraeCredential, tokenDaysLeft } from '../../src/checkin/trae.js'

// 用假数据按 Trae 的格式造一个加密信封：头 6 字节 + 32 字节随机数 + AES-128-CBC(sha512(明文) + 明文)
const SALT_A = [82, 9, 106, 213, 48, 54, 165, 56, 191, 64, 163, 158, 129, 243, 215, 251, 124, 227, 57, 130, 155, 47, 255, 135, 52, 142, 67, 68, 196, 222, 233, 203, 84, 123, 148, 50, 166, 194, 35, 61, 238, 76, 149, 11, 66, 250, 195, 78, 8, 46, 161, 102, 40, 217, 36, 178, 118, 91, 162, 73, 109, 139, 209, 37]
const SALT_B = [31, 221, 168, 51, 136, 7, 199, 49, 177, 18, 16, 89, 39, 128, 236, 95, 96, 81, 127, 169, 25, 181, 74, 13, 45, 229, 122, 159, 147, 201, 156, 239, 160, 224, 59, 77, 174, 42, 245, 176, 200, 235, 187, 60, 131, 83, 153, 97, 23, 43, 4, 126, 186, 119, 214, 38, 225, 105, 20, 99, 85, 33, 12, 125]
function envelope(plain: string): string {
  const random = randomBytes(32)
  const salt = Buffer.from(SALT_A.map((v, i) => v ^ SALT_B[i]!))
  const derived = createHash('sha512').update(Buffer.concat([createHash('sha512').update(random).digest(), salt])).digest()
  const body = Buffer.concat([createHash('sha512').update(plain).digest(), Buffer.from(plain)])
  const c = createCipheriv('aes-128-cbc', derived.subarray(0, 16), derived.subarray(16, 32))
  return Buffer.concat([Buffer.from([116, 99, 5, 16, 0, 0]), random, c.update(body), c.final()]).toString('base64')
}
const fakeJwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.y`

describe('Trae check-in', () => {
  it('opens the storage.json envelope and rejects an unknown format', () => {
    const v = envelope('{"token":"fake","userId":"1"}')
    expect(decryptStorageValue(v)).toBe('{"token":"fake","userId":"1"}')
    const bad = Buffer.from(v, 'base64')
    bad[0] = 0
    expect(() => decryptStorageValue(bad.toString('base64'))).toThrow(/加密格式/)
  })

  it('finds the desktop login (with device id) before the CLI token', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-model-trae-'))
    const root = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : process.platform === 'win32' ? join(home, 'AppData', 'Roaming') : join(home, '.config')
    const dir = join(root, 'Trae CN', 'User', 'globalStorage')
    await mkdir(dir, { recursive: true })
    const token = fakeJwt(Math.floor(Date.now() / 1000) + 9 * 86400 + 60)
    await writeFile(join(dir, 'storage.json'), JSON.stringify({ 'iCubeAuthInfo://icube.cloudide': envelope(JSON.stringify({ token })), 'iCubeAuthInfo://icube-dc:123456': 'x' }))
    await mkdir(join(home, '.trae-cn'), { recursive: true })
    await writeFile(join(home, '.trae-cn', 'trae-jwt-token'), fakeJwt(1))
    const saved = { xdg: process.env.XDG_CONFIG_HOME, appdata: process.env.APPDATA }
    delete process.env.XDG_CONFIG_HOME
    delete process.env.APPDATA
    try {
      expect(await findTraeCredential(home)).toMatchObject({ token, deviceId: '123456', source: 'Trae CN' })
    } finally {
      if (saved.xdg) process.env.XDG_CONFIG_HOME = saved.xdg
      if (saved.appdata) process.env.APPDATA = saved.appdata
    }
    expect(tokenDaysLeft(token)).toBe(9)
  })

  it('falls back to the CLI token file', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-model-trae-'))
    await mkdir(join(home, '.trae-cn'), { recursive: true })
    await writeFile(join(home, '.trae-cn', 'trae-jwt-token'), fakeJwt(2000000000))
    const saved = { xdg: process.env.XDG_CONFIG_HOME, appdata: process.env.APPDATA }
    delete process.env.XDG_CONFIG_HOME
    delete process.env.APPDATA
    try {
      expect(await findTraeCredential(home)).toMatchObject({ source: '~/.trae-cn', deviceId: '' })
    } finally {
      if (saved.xdg) process.env.XDG_CONFIG_HOME = saved.xdg
      if (saved.appdata) process.env.APPDATA = saved.appdata
    }
  })

  it('reads the Trae CLI login (~/.trae/cli/auth.json), skipping other regions (§14.52)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-model-trae-'))
    await mkdir(join(home, '.trae', 'cli'), { recursive: true })
    const token = fakeJwt(2000000000)
    await writeFile(join(home, '.trae', 'cli', 'auth.json'), JSON.stringify({ auth_mode: 'trae', trae: { access_token: token, user_id: '4065', region: 'CN', refresh_token: 'never-read', personal_device: { device_id: 'dev-1', platform_code: 'IDE_PC' } } }))
    await mkdir(join(home, '.trae-cn', 'cli'), { recursive: true })
    await writeFile(join(home, '.trae-cn', 'cli', 'auth.json'), JSON.stringify({ trae: { access_token: fakeJwt(2000000000), user_id: '9', region: 'SG' } }))
    const saved = { xdg: process.env.XDG_CONFIG_HOME, appdata: process.env.APPDATA }
    delete process.env.XDG_CONFIG_HOME
    delete process.env.APPDATA
    try {
      const list = await findTraeCredentials(home)
      expect(list).toEqual([{ token, deviceId: 'dev-1', source: 'Trae CLI', accountId: '4065' }])
    } finally {
      if (saved.xdg) process.env.XDG_CONFIG_HOME = saved.xdg
      if (saved.appdata) process.env.APPDATA = saved.appdata
    }
  })

  it('picks a live login over an expired one, even when the expired one is found first', async () => {
    const now = Math.floor(Date.now() / 1000)
    const stale = { token: fakeJwt(now - 7 * 86400), deviceId: 'd1', source: 'TRAE SOLO CN' }
    const fresh = { token: fakeJwt(now + 8 * 86400), deviceId: 'd2', source: 'Trae CN' }
    const cli = { token: fakeJwt(now + 30 * 86400), deviceId: '', source: '~/.trae-cn' }
    expect(pickTraeCredential([stale, fresh, cli])?.source).toBe('Trae CN')
    expect(pickTraeCredential([stale, cli])?.source).toBe('~/.trae-cn')
    expect(pickTraeCredential([stale])?.source).toBe('TRAE SOLO CN')
    expect(pickTraeCredential([])).toBeNull()
  })

  it('reads every installed Trae and uses the live one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-model-trae-'))
    const root = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : process.platform === 'win32' ? join(home, 'AppData', 'Roaming') : join(home, '.config')
    const now = Math.floor(Date.now() / 1000)
    for (const [app, exp, dev] of [['TRAE SOLO CN', now - 7 * 86400, '111'], ['Trae CN', now + 8 * 86400, '222']] as const) {
      const dir = join(root, app, 'User', 'globalStorage')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'storage.json'), JSON.stringify({ 'iCubeAuthInfo://icube.cloudide': envelope(JSON.stringify({ token: fakeJwt(exp) })), [`iCubeAuthInfo://icube-dc:${dev}`]: 'x' }))
    }
    const saved = { xdg: process.env.XDG_CONFIG_HOME, appdata: process.env.APPDATA }
    delete process.env.XDG_CONFIG_HOME
    delete process.env.APPDATA
    try {
      expect(await findTraeCredential(home)).toMatchObject({ source: 'Trae CN', deviceId: '222' })
    } finally {
      if (saved.xdg) process.env.XDG_CONFIG_HOME = saved.xdg
      if (saved.appdata) process.env.APPDATA = saved.appdata
    }
  })

  it('one entry per Trae account: two apps on the same account count once, a second account adds one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-model-trae-'))
    const root = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : process.platform === 'win32' ? join(home, 'AppData', 'Roaming') : join(home, '.config')
    const now = Math.floor(Date.now() / 1000)
    const jwt = (exp: number, id: string) => `x.${Buffer.from(JSON.stringify({ exp, data: { id } })).toString('base64url')}.y`
    for (const [app, exp, user] of [['TRAE SOLO CN', now - 7 * 86400, 'u1'], ['Trae CN', now + 8 * 86400, 'u1'], ['Trae', now + 5 * 86400, 'u2']] as const) {
      const dir = join(root, app, 'User', 'globalStorage')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'storage.json'), JSON.stringify({ 'iCubeAuthInfo://icube.cloudide': envelope(JSON.stringify({ token: jwt(exp, user), userId: user })), 'iCubeAuthInfo://icube-dc:9': 'x' }))
    }
    const saved = { xdg: process.env.XDG_CONFIG_HOME, appdata: process.env.APPDATA }
    delete process.env.XDG_CONFIG_HOME
    delete process.env.APPDATA
    try {
      const list = await findTraeCredentials(home)
      expect(list.map((c) => [c.accountId, c.source])).toEqual([['u1', 'Trae CN'], ['u2', 'Trae']])
    } finally {
      if (saved.xdg) process.env.XDG_CONFIG_HOME = saved.xdg
      if (saved.appdata) process.env.APPDATA = saved.appdata
    }
  })

  it('drops an expired login left behind by an uninstalled Trae; keeps it while the app is installed (§14.60)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-model-trae-'))
    const root = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : process.platform === 'win32' ? join(home, 'AppData', 'Roaming') : join(home, '.config')
    const now = Math.floor(Date.now() / 1000)
    const jwt = (exp: number, id: string) => `x.${Buffer.from(JSON.stringify({ exp, data: { id } })).toString('base64url')}.y`
    for (const [app, exp, user] of [['TRAE SOLO CN', now - 7 * 86400, 'u1'], ['Trae CN', now + 8 * 86400, 'u2']] as const) {
      const dir = join(root, app, 'User', 'globalStorage')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'storage.json'), JSON.stringify({ 'iCubeAuthInfo://icube.cloudide': envelope(JSON.stringify({ token: jwt(exp, user), userId: user })), 'iCubeAuthInfo://icube-dc:9': 'x' }))
    }
    const saved = { xdg: process.env.XDG_CONFIG_HOME, appdata: process.env.APPDATA }
    delete process.env.XDG_CONFIG_HOME
    delete process.env.APPDATA
    try {
      const gone = await findTraeCredentials(home, { installed: async (app) => app === 'Trae CN' })
      expect(gone.map((c) => c.source)).toEqual(['Trae CN'])
      const both = await findTraeCredentials(home, { installed: async () => true })
      expect(both.map((c) => c.source).sort()).toEqual(['TRAE SOLO CN', 'Trae CN'])
    } finally {
      if (saved.xdg) process.env.XDG_CONFIG_HOME = saved.xdg
      if (saved.appdata) process.env.APPDATA = saved.appdata
    }
  })
})
