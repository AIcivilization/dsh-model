import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkinAdvice, isAuthFailure, loadCheckin, setAuto, setIgnored } from '../../src/checkin/index.js'
import { canOpenApps, openLocalApp } from '../../src/util/open-app.js'

// §14.60：登录过期的失败项要能就地重新登录
describe('check-in re-login', () => {
  const traeMsg = 'Trae 查询签到状态失败（code 1001：We\'re sorry, but we are not able to authenticate you.）'

  it('recognises an expired Trae sign-in and names the app it was read from', () => {
    expect(isAuthFailure(traeMsg)).toBe(true)
    expect(isAuthFailure('fetch failed')).toBe(false)
    const advice = checkinAdvice('trae:1056', traeMsg, { action: 'app', app: 'TRAE SOLO CN' })
    expect(advice).toContain('TRAE SOLO CN')
    expect(checkinAdvice('trae', traeMsg, { action: 'cli', command: 'trae-cli' })).toContain('trae-cli')
  })

  it('opens apps only where supported', async () => {
    expect(canOpenApps('darwin')).toBe(true)
    expect(canOpenApps('linux')).toBe(false)
    await expect(openLocalApp('Trae CN', 'linux')).rejects.toThrow()
    await expect(openLocalApp('Trae CN', 'win32', { LOCALAPPDATA: '/nonexistent-dir' })).rejects.toThrow(/Trae CN/)
  })

  it('stops and restores a local account without touching other settings', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-model-ignore-'))
    await setAuto(home, false)
    await setIgnored(home, { key: 'trae:1056', label: 'Trae（…1056）' }, true)
    await setIgnored(home, { key: 'trae:1056', label: 'Trae（…1056）' }, true)
    expect((await loadCheckin(home)).ignored).toEqual([{ key: 'trae:1056', label: 'Trae（…1056）' }])
    await setIgnored(home, { key: 'trae:1056', label: '' }, false)
    const f = await loadCheckin(home)
    expect(f.ignored).toEqual([])
    expect(f.auto).toBe(false)
  })
})
