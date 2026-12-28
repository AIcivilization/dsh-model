import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkinAdvice, isAuthFailure, loadCheckin, setAuto, setIgnored, shouldOfferRelogin } from '../../src/checkin/index.js'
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

  it('offers a re-login for expired MiniMax and Raccoon tokens (§14.60)', () => {
    // 小浣熊 xhx_token 到期的话里是「到期」不是「过期」
    const xhx = '小浣熊的 xhx_token 已到期（签发起 30 天有效）'
    expect(isAuthFailure(xhx)).toBe(true)
    expect(checkinAdvice('xiaohuanxiong', xhx, { action: 'manual', kind: 'xiaohuanxiong' })).toMatch(/重新登录/)
    const mm = 'refresh token 已经失效，需要重新登录 MiniMax Code'
    expect(isAuthFailure(mm)).toBe(true)
    expect(checkinAdvice('minimax', mm, { action: 'minimax' })).toMatch(/重新登录/)
    expect(checkinAdvice('minimax', mm, { action: 'minimax' })).toMatch(/设备码/)
  })

  it('offers re-login for the remaining providers too (CodeArts, local apps, custom services, WorkBuddy source)', () => {
    expect(checkinAdvice('codearts', 'CodeArts：华为云临时凭据已失效', { action: 'codearts' })).toMatch(/重新登录/)
    expect(checkinAdvice('lingxi', 'HTTP 401', { action: 'app', app: 'WPS 灵犀' })).toContain('打开 WPS 灵犀 重新登录')
    expect(checkinAdvice('lingxi', 'HTTP 401', { action: 'app', app: 'WPS 灵犀', openable: false })).toContain('打开「WPS 灵犀」')
    expect(checkinAdvice('dumate', '登录凭证已过期', { action: 'app', app: 'DuMate' })).toMatch(/重新登录/)
    expect(checkinAdvice('astudio', 'HTTP 401', { action: 'app', app: 'AStudio' })).toMatch(/重新登录/)
    expect(checkinAdvice('mySite', 'HTTP 401', { action: 'manual', kind: 'mySite' })).toMatch(/重新登录/)
    expect(checkinAdvice('workbuddy', 'HTTP 401', { action: 'source' })).toMatch(/重新登录/)
    expect(checkinAdvice('workbuddy-ai', 'HTTP 401', { action: 'source' })).toMatch(/重新登录/)
  })

  it('MiniMax offers "Sign in again" even when the failure is not a sign-in error (account not eligible)', () => {
    const msg = 'Daily check-in Credits are currently unavailable for this account.'
    expect(isAuthFailure(msg)).toBe(false)
    const minimax = { relogin: { action: 'minimax' as const }, reloginOnFailure: true }
    expect(shouldOfferRelogin(msg, minimax)).toBe(true)
    expect(shouldOfferRelogin(msg, { relogin: { action: 'manual' as const, kind: 'xiaohuanxiong' } })).toBe(false)
    expect(shouldOfferRelogin('fetch failed', minimax)).toBe(true)
    const advice = checkinAdvice('minimax', msg, { action: 'minimax' })
    expect(advice).toMatch(/重新登录/)
    expect(advice).toMatch(/账号/)
    expect(advice).not.toMatch(/稍后会自动再试/)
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
