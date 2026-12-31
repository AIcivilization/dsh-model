import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addManualAccount, extCheckers, extMissing, importCustom, manualKinds, removeManualAccount } from '../../src/checkin/ext.js'
import { checkinAdvice, runCheckin, shouldOfferRelogin } from '../../src/checkin/index.js'
import { tripoCheckin, tripoCredentials } from '../../src/checkin/tripo.js'

const cn = { region: 'cn', session: 'test-session-cn' }
const global = { region: 'global', session: 'test-session-global' }
const login = { ok: true, data: { jwt: 'temporary-jwt' } }
const pending = { status: { checkinNum: 6, checkedToday: false } }
const done = { status: { checkinNum: 7, checkedToday: true } }
const granted = { ...done, result: 'CHECKIN_RESULT_GRANTED', rewardCredits: '150' }

function mockTripo(...replies: unknown[]) {
  const calls: { url: string; headers: Headers; body: BodyInit | null | undefined; method?: string; redirect?: string }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, headers: new Headers(init.headers), body: init.body, method: init.method, redirect: init.redirect })
    const next = replies.shift()
    if (next instanceof Error) throw next
    return next instanceof Response ? next : Response.json(next)
  })
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('Tripo App check-in', () => {
  it.each([
    [cn, 'auth-cn.tripo3d.com', 'msapi.tripo3d.com'],
    [global, 'auth.tripo3d.ai', 'msapi.tripo3d.ai'],
  ] as const)('keeps cookie and JWT on separate hosts in the selected region (%s)', async (account, auth, api) => {
    const calls = mockTripo(login, pending, granted)
    expect(await tripoCheckin(account)).toEqual({ state: 'signed', credit: 150 })
    expect(calls.map((c) => c.url)).toEqual([`https://${auth}/identity/session/refresh`, `https://${api}/ms/app/api`, `https://${api}/ms/app/api`])
    expect(calls.every((c) => c.method === 'POST' && c.redirect === 'error')).toBe(true)
    expect(calls[0]!.headers.get('cookie')).toBe(`ory_kratos_session=${account.session}`)
    expect(calls[0]!.headers.has('x-auth-token')).toBe(false)
    expect(calls.slice(1).map((c) => c.headers.get('x-micro-method'))).toEqual([
      '/tripo.app.api.bff.CheckinService/GetCheckinStatus',
      '/tripo.app.api.bff.CheckinService/Checkin',
    ])
    for (const c of calls.slice(1)) {
      expect(c.headers.get('x-auth-token')).toBe(login.data.jwt)
      expect(c.headers.has('cookie')).toBe(false)
      expect(c.body).toBe('{}')
    }
  })

  it('skips a second claim and handles an intervening check-in on the phone', async () => {
    const calls = mockTripo(login, done)
    expect(await tripoCheckin(cn)).toEqual({ state: 'already' })
    expect(calls).toHaveLength(2)
    mockTripo(login, pending, { ...granted, result: 'CHECKIN_RESULT_ALREADY_CHECKED' })
    expect(await tripoCheckin(cn)).toEqual({ state: 'already' })
  })

  it('accepts zero RPC codes but rejects a failure in either layer', async () => {
    const success = { error: { code: 0, message: '' } }
    // 国际站普通签到成功时，查询和领取都带 error.code = 0。
    mockTripo(login, { ...success, status: { checkedToday: false, checkinNum: 0 } },
      { ...success, status: { checkedToday: true, checkinNum: 1 }, result: granted.result, rewardCredits: '50' })
    expect(await tripoCheckin(global)).toEqual({ state: 'signed', credit: 50 })
    mockTripo(login, { code: 0, data: pending }, { code: '0', data: granted })
    expect(await tripoCheckin(global)).toEqual({ state: 'signed', credit: 150 })
    for (const bad of [
      { ...success, code: 1002, ...pending }, { error: {}, ...pending },
      { code: 0, data: { error: { code: 13 }, ...pending } }, { ...pending, code: false },
    ]) {
      const calls = mockTripo(login, bad, granted)
      await expect(tripoCheckin(global)).rejects.toThrow()
      expect(calls).toHaveLength(2)
    }
  })

  it('allows omitted protobuf defaults and never invents a reward amount', async () => {
    mockTripo(login, { status: {} }, { ...granted, rewardCredits: 50 })
    expect(await tripoCheckin(cn)).toEqual({ state: 'signed', credit: 50 })
    mockTripo(login, pending, { ...granted, rewardCredits: 'unknown' })
    expect(await tripoCheckin(cn)).toEqual({ state: 'signed' })
    mockTripo(login, pending, { result: 'CHECKIN_RESULT_MONTH_LIMIT_REACHED' })
    expect(await tripoCheckin(cn)).toEqual({ state: 'none', message: expect.stringContaining('上限') })
  })

  it('does not treat a malformed reply, failed claim or empty HTTP success as a reward', async () => {
    for (const bad of [null, {}, { status: [] }, { status: { checkedToday: 'false' } }, new Response('<html>')]) {
      const calls = mockTripo(login, bad)
      await expect(tripoCheckin(cn)).rejects.toThrow()
      expect(calls).toHaveLength(2)
    }
    for (const bad of [{}, { ...pending, result: granted.result }, { ...done, result: 'unknown' }, { ...granted, status: {} }, { ...granted, code: 13 }, { ...granted, error: { code: 13 } }]) {
      mockTripo(login, pending, bad)
      await expect(tripoCheckin(cn)).rejects.toThrow()
    }
  })

  it('does not include a server echo or fetch exception in check-in results', async () => {
    for (const failure of [new Error(cn.session), new Response(cn.session, { status: 503 }), { error: { code: 13, message: cn.session } }]) {
      mockTripo(login, failure)
      await expect(tripoCheckin(cn)).rejects.toThrow(/^Tripo AI (?!.*test-session)/)
    }
  })

  it('rejects other sites, API keys and entire cookie headers before saving', () => {
    expect(tripoCredentials({ ...cn, session: 'ory_kratos_session=abc==' })).toEqual({ ...cn, session: 'abc==' })
    expect(() => tripoCredentials({ ...cn, region: 'other' })).toThrow()
    for (const session of ['', 'tsk_secret', 'a=1; ory_kratos_session=xyz', 'a\r\nx-test: 1']) {
      expect(() => tripoCredentials({ ...cn, session })).toThrow(/ory_kratos_session/)
    }
  })

  it('checks accounts independently, retries only failures, and replaces the expired account in place', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dshm-tripo-'))
    vi.stubEnv('DSH_MODEL_HOME', home)
    const checkers = async (ignored?: Set<string>) => (await extCheckers(undefined, ignored)).filter((c) => c.id.startsWith('tripo'))
    try {
      expect(await checkers()).toEqual([])
      expect(extMissing(new Set())).toContainEqual(expect.objectContaining({ id: 'tripo', action: 'manual' }))
      await expect(importCustom(JSON.stringify({ id: 'tripo', name: 'demo', checkin: { url: 'https://example.org/' } }))).rejects.toThrow()
      await expect(addManualAccount('tripo', { ...cn, region: 'other' })).rejects.toThrow()
      await addManualAccount('tripo', cn, '主号')
      await addManualAccount('tripo', global, '小号')
      const kinds = await manualKinds()
      const accounts = kinds.find((k) => k.id === 'tripo')!.accounts
      expect(accounts.map((a) => a.name)).toEqual(['主号', '小号'])
      const first = accounts[0]!.id
      const second = accounts[1]!.id
      expect(JSON.stringify(kinds)).not.toContain('test-session')
      const both = await checkers()
      expect(both.map((c) => c.id)).toEqual([`tripo:${first}`, `tripo:${second}`])
      expect((await checkers(new Set([both[0]!.id]))).map((c) => c.id)).toEqual([both[1]!.id])
      const calls = mockTripo(login, pending, granted, new Response(global.session, { status: 401 }))
      const now = new Date('2026-12-31T10:00:00+08:00')
      const results = await runCheckin(home, both, { now })
      expect(results.map((r) => r.state)).toEqual(['signed', 'failed'])
      expect(shouldOfferRelogin(results[1]!.message!, both[1])).toBe(true)
      expect(both[1]!.relogin).toEqual({ action: 'manual', kind: 'tripo', accountId: second })
      expect(checkinAdvice(both[1]!.id, results[1]!.message!)).toContain('ory_kratos_session')
      expect(calls).toHaveLength(4)
      expect(await readFile(join(home, 'checkin.json'), 'utf8')).not.toMatch(/test-session|temporary-jwt/)
      expect(await readFile(join(home, 'secrets.json'), 'utf8')).not.toContain('temporary-jwt')
      await addManualAccount('tripo', { ...global, session: 'fresh' }, undefined, second)
      const retry = mockTripo(login, done)
      expect((await runCheckin(home, await checkers(), { now })).map((r) => r.state)).toEqual(['signed', 'already'])
      expect(retry).toHaveLength(2)
      expect(retry[0]!.headers.get('cookie')).toBe('ory_kratos_session=fresh')
      await removeManualAccount('tripo', first)
      expect((await checkers()).map((c) => c.id)).toEqual([both[1]!.id])
      await addManualAccount('tripo', { ...cn, session: 'new-account' })
      const added = mockTripo(login, pending, granted)
      await runCheckin(home, await checkers(), { now })
      expect(added).toHaveLength(3)
      expect(added[0]!.headers.get('cookie')).toBe('ory_kratos_session=new-account')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
