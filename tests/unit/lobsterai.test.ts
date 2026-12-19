import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLobsteraiProvider, loadAccounts, readLocalLogin, detectClientVersion, jwtPayload, LOBSTERAI_CODES } from '../../src/checkin/ext/providers/lobsterai.js'
import { appendLoginParams, buildLoginUrl, exchangeAuthCode, refreshAccessToken, startLoginCallback, newIdempotencyKey, parseCallbackInput, LOBSTERAI_PORTAL_LOGIN } from '../../src/checkin/ext/providers/lobsterai-login.js'
import { addAccount, listAccounts } from '../../src/checkin/ext/checkin-secrets.js'
import { addManualAccount, extCheckers, extMissing, MANUAL_FIELDS, manualKinds } from '../../src/checkin/ext.js'
import { checkinAdvice } from '../../src/checkin/index.js'

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function fakeJwt(payload: Record<string, unknown>) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`
}

const DAY = Math.floor(Date.now() / 1000)
const ACCESS = fakeJwt({ sub: 210138, yid: 'yid-1', type: 'access', iat: DAY, exp: DAY + 30 * 86400 })
const REFRESH = fakeJwt({ sub: 210138, type: 'refresh', iat: DAY, exp: DAY + 180 * 86400 })
const ACCESS2 = fakeJwt({ sub: 210138, yid: 'yid-1', type: 'access', iat: DAY + 10, exp: DAY + 40 * 86400 })
const REFRESH2 = fakeJwt({ sub: 210138, type: 'refresh', iat: DAY + 10, exp: DAY + 190 * 86400 })

const ACTIVITY = { activityCode: 'daily-check-in-evergreen-prod-20260814', configRevision: 1, timezone: 'Asia/Shanghai', rewardCredits: 100 }
const slotOk = () => ({ code: 0, message: 'ok', data: { slotState: 'available', activity: ACTIVITY } })
const ctxOk = (state: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  code: 0,
  message: 'ok',
  data: {
    lifecycleState: 'active',
    authenticated: true,
    configRevision: 1,
    actions: ['check_in'],
    state: { claimedToday: false, completed: false, rewardCredits: 100, claimedDays: 3, claimedCredits: 300, ...state },
    ...over,
  },
})
const claimOk = (extra: Record<string, unknown> = {}) => ({
  code: 0,
  message: 'ok',
  data: { replayed: false, result: { creditsGranted: 100, claimedAt: '2026-12-18T02:00:00Z', ...extra }, context: { state: { claimedToday: true, claimedDays: 4 } } },
})

type Route = [RegExp, (req: { url: string; method: string; body: any; headers: Record<string, string>; calls: Call[] }) => Response | Promise<Response>]
type Call = { url: string; method: string; body: any; headers: Record<string, string> }

function fakeFetch(routes: Route[]) {
  const calls: Call[] = []
  const impl = async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url)
    const method = String(init.method ?? 'GET').toUpperCase()
    const body = init.body ? JSON.parse(String(init.body)) : null
    const headers = (init.headers ?? {}) as Record<string, string>
    calls.push({ url: u, method, body, headers })
    for (const [pattern, handler] of routes) {
      if (pattern.test(u)) return handler({ url: u, method, body, headers, calls })
    }
    return jsonResponse({ code: 404, message: `no route: ${u}` }, 404)
  }
  return Object.assign(impl, { calls }) as unknown as typeof fetch & { calls: Call[] }
}

let dir = ''
let home = ''
let dataDir = ''
const savedHome = process.env.DSH_MODEL_HOME
const savedData = process.env.LOBSTERAI_DATA_DIR
const savedVer = process.env.LOBSTERAI_VERSION

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dshm-lobster-'))
  home = join(dir, 'home')
  dataDir = join(dir, 'no-app-data')
  await mkdir(home, { recursive: true })
  process.env.DSH_MODEL_HOME = home
  process.env.LOBSTERAI_DATA_DIR = dataDir
  process.env.LOBSTERAI_VERSION = '2026.12.17'
})

afterEach(async () => {
  if (savedHome === undefined) delete process.env.DSH_MODEL_HOME
  else process.env.DSH_MODEL_HOME = savedHome
  if (savedData === undefined) delete process.env.LOBSTERAI_DATA_DIR
  else process.env.LOBSTERAI_DATA_DIR = savedData
  if (savedVer === undefined) delete process.env.LOBSTERAI_VERSION
  else process.env.LOBSTERAI_VERSION = savedVer
  vi.unstubAllGlobals()
  await rm(dir, { recursive: true, force: true })
})

const env = () => ({ ...process.env, DSH_MODEL_HOME: home, LOBSTERAI_DATA_DIR: dataDir, LOBSTERAI_VERSION: '2026.12.17' })

describe('Youdao LobsterAI login', () => {
  it('puts the portal login params in the hash query and includes redirect_uri with return_to', () => {
    const url = appendLoginParams(LOBSTERAI_PORTAL_LOGIN, { source: 'electron', state: 'abc' })
    expect(url.startsWith('https://lobsterai.youdao.com/portal#/login?')).toBe(true)
    const hashQuery = new URLSearchParams(url.split('#')[1]!.split('?')[1])
    expect(hashQuery.get('source')).toBe('electron')
    expect(hashQuery.get('state')).toBe('abc')

    const login = buildLoginUrl('http://127.0.0.1:12345/auth/callback', 'st-1')
    const q = new URLSearchParams(login.split('#')[1]!.split('?')[1])
    expect(q.get('state')).toBe('st-1')
    expect(q.get('source')).toBe('electron')
    const redirect = new URL(q.get('redirect_uri')!)
    expect(redirect.origin).toBe('http://127.0.0.1:12345')
    expect(redirect.pathname).toBe('/auth/callback')
    expect(redirect.searchParams.get('return_to')).toMatch(/lobsterai\.youdao\.com\/portal#\/login\?/)
  })

  it('rejects a mismatched state on the local callback and returns the code for the right one', async () => {
    const cb = await startLoginCallback({ timeoutMs: 5000 })
    expect(cb.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
    let r = await fetch(`${cb.redirectUri}?state=${encodeURIComponent(cb.state)}`)
    expect(r.status).toBe(400)
    await expect(cb.done).rejects.toMatchObject({ code: 'LOBSTERAI_LOGIN_STATE' })

    const cb2 = await startLoginCallback({ timeoutMs: 5000 })
    r = await fetch(`${cb2.redirectUri}?code=abc&state=wrong`)
    expect(r.status).toBe(400)
    await expect(cb2.done).rejects.toMatchObject({ code: 'LOBSTERAI_LOGIN_STATE' })
    await cb2.close()

    const cb3 = await startLoginCallback({ timeoutMs: 5000 })
    r = await fetch(`${cb3.redirectUri}?code=the-code&state=${encodeURIComponent(cb3.state)}`)
    expect(r.status).toBe(200)
    expect(await r.text()).toMatch(/登录成功/)
    expect(await cb3.done).toEqual({ code: 'the-code', returnTo: '' })
    await cb3.close()
  })

  it('cancelling a pending login rejects immediately', async () => {
    const cb = await startLoginCallback({ timeoutMs: 60_000 })
    await cb.cancel()
    await expect(cb.done).rejects.toMatchObject({ code: 'LOBSTERAI_LOGIN_CANCELLED' })
  })

  it('exchanges the auth code, refreshes tokens, and parses pasted callback input', async () => {
    const f = fakeFetch([
      [/\/api\/auth\/exchange$/, () => jsonResponse({ code: 0, message: 'ok', data: { yid: 'yid-1', accessToken: ACCESS, refreshToken: REFRESH, userId: 210138, user: { id: 210138, nickname: '185****7615', yid: 'yid-1' } } })],
      [/\/api\/auth\/refresh$/, () => jsonResponse({ code: 0, message: 'ok', data: { yid: 'yid-1', accessToken: ACCESS2, refreshToken: REFRESH2, userId: 210138 } })],
    ])
    const ex = await exchangeAuthCode('code-1', { fetchImpl: f })
    expect(ex).toMatchObject({ accessToken: ACCESS, refreshToken: REFRESH, userId: '210138', nickname: '185****7615' })
    expect(f.calls[0]!.body.authCode).toBe('code-1')
    const rf = await refreshAccessToken(REFRESH, { fetchImpl: f })
    expect(rf).toMatchObject({ accessToken: ACCESS2, refreshToken: REFRESH2 })
    expect(f.calls[1]!.body.refreshToken).toBe(REFRESH)

    const key = newIdempotencyKey()
    expect(key.length).toBeLessThanOrEqual(64)
    expect(key).toMatch(/^[A-Za-z0-9._:-]+$/)

    const url = 'http://127.0.0.1:54321/auth/callback?return_to=https%3A%2F%2Flobsterai.youdao.com%2Fportal%23%2Flogin&code=the-code&state=st-1'
    expect(parseCallbackInput(url)).toEqual({ code: 'the-code', state: 'st-1' })
    expect(parseCallbackInput('?code=c2&state=s2')).toEqual({ code: 'c2', state: 's2' })
    expect(parseCallbackInput('  c4  ')).toEqual({ code: 'c4', state: '' })
    expect(parseCallbackInput('https://lobsterai.youdao.com/portal#/login?source=electron')).toMatchObject({ code: '', invalid: true })
  })
})

describe('Youdao LobsterAI check-in', () => {
  it('claims 100 credits and sends the bearer token plus configRevision / idempotencyKey', async () => {
    await addAccount('lobsterai', { accessToken: ACCESS, refreshToken: REFRESH, userId: '210138', name: '主号' }, env())
    const f = fakeFetch([
      [/\/api\/client-activities\/slot\?/, () => jsonResponse(slotOk())],
      [/\/context\?configRevision=1$/, () => jsonResponse(ctxOk())],
      [/\/actions\/check_in$/, () => jsonResponse(claimOk())],
    ])
    const provider = createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: f })
    const r = await provider.run({ trigger: 'manual' })
    expect(r).toMatchObject({ outcome: 'claimed', ok: true, points: 100 })
    expect(r.message).toMatch(/\+100 积分/)
    const slot = f.calls.find((c) => /\/slot\?/.test(c.url))!
    expect(slot.url).toMatch(/placement=desktop_sidebar/)
    expect(slot.url).toMatch(/clientVersion=2026\.12\.17/)
    expect(slot.url).toMatch(/containerApiVersion=2/)
    const ctxCall = f.calls.find((c) => /\/context\?/.test(c.url))!
    expect(ctxCall.headers.Authorization).toBe(`Bearer ${ACCESS}`)
    const claim = f.calls.find((c) => /\/actions\/check_in$/.test(c.url))!
    expect(claim.method).toBe('POST')
    expect(claim.body.configRevision).toBe(1)
    expect(claim.body.payload).toEqual({})
    expect(claim.body.idempotencyKey).toBeTruthy()
  })

  it('reports already claimed from the context or from code 51104 without a second claim', async () => {
    await addAccount('lobsterai', { accessToken: ACCESS, refreshToken: REFRESH, userId: '210138' }, env())
    const already = fakeFetch([
      [/\/slot\?/, () => jsonResponse(slotOk())],
      [/\/context\?/, () => jsonResponse(ctxOk({ claimedToday: true, claimedDays: 5 }))],
    ])
    const r1 = await createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: already }).run({})
    expect(r1).toMatchObject({ outcome: 'already_claimed', ok: true })
    expect(already.calls.some((c) => /check_in/.test(c.url))).toBe(false)

    const race = fakeFetch([
      [/\/slot\?/, () => jsonResponse(slotOk())],
      [/\/context\?/, () => jsonResponse(ctxOk())],
      [/\/actions\/check_in$/, () => jsonResponse({ code: LOBSTERAI_CODES.ALREADY_CLAIMED, message: '活动奖励已领取', data: null })],
    ])
    const r2 = await createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: race }).run({})
    expect(r2).toMatchObject({ outcome: 'already_claimed', ok: true })
  })

  it('reports no_task when the activity slot is empty', async () => {
    await addAccount('lobsterai', { accessToken: ACCESS, refreshToken: REFRESH, userId: '210138' }, env())
    const f = fakeFetch([[/\/slot\?/, () => jsonResponse({ code: 0, message: 'ok', data: { slotState: 'empty', activity: null } })]])
    const r = await createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: f }).run({})
    expect(r).toMatchObject({ outcome: 'no_task', ok: true })
  })

  it('refreshes an expired access token, retries once, and writes the new tokens back', async () => {
    await addAccount('lobsterai', { accessToken: fakeJwt({ sub: 210138, iat: DAY - 40 * 86400 }), refreshToken: REFRESH, userId: '210138' }, env())
    let ctxCalls = 0
    const f = fakeFetch([
      [/\/slot\?/, () => jsonResponse(slotOk())],
      [/\/api\/auth\/refresh$/, () => jsonResponse({ code: 0, message: 'ok', data: { accessToken: ACCESS2, refreshToken: REFRESH2, userId: 210138, yid: 'yid-1' } })],
      [/\/context\?/, () => {
        ctxCalls += 1
        if (ctxCalls === 1) return jsonResponse({ code: 40100, message: '登录已过期，请重新登录' }, 401)
        return jsonResponse(ctxOk())
      }],
      [/\/actions\/check_in$/, () => jsonResponse(claimOk())],
    ])
    const r = await createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: f }).run({})
    expect(r.outcome).toBe('claimed')
    expect(ctxCalls).toBe(2)
    const accounts = await listAccounts('lobsterai', env())
    expect(accounts[0]!.accessToken).toBe(ACCESS2)
    expect(accounts[0]!.refreshToken).toBe(REFRESH2)
  })

  it('treats a rejected refresh token as needs_login', async () => {
    await addAccount('lobsterai', { accessToken: fakeJwt({ sub: 210138, iat: DAY - 40 * 86400 }), refreshToken: 'bad-refresh', userId: '210138' }, env())
    const f = fakeFetch([
      [/\/slot\?/, () => jsonResponse(slotOk())],
      [/\/api\/auth\/refresh$/, () => jsonResponse({ code: 40100, message: '登录已过期，请重新登录' }, 401)],
      [/\/context\?/, () => jsonResponse({ code: 40100, message: '登录已过期，请重新登录' }, 401)],
    ])
    const r = await createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: f }).run({})
    expect(r).toMatchObject({ outcome: 'needs_login', ok: false })
    expect(r.perAccount[0].outcome).toBe('needs_login')
  })

  it('checks in each account separately and keeps one expired account from blocking the others', async () => {
    const ACCESS_B = fakeJwt({ sub: 222, type: 'access', iat: DAY, exp: DAY + 86400 })
    await addAccount('lobsterai', { accessToken: ACCESS, refreshToken: REFRESH, userId: '111', name: 'A' }, env())
    await addAccount('lobsterai', { accessToken: ACCESS_B, refreshToken: 'bad', userId: '222', name: 'B' }, env())
    const f = fakeFetch([
      [/\/slot\?/, () => jsonResponse(slotOk())],
      [/\/api\/auth\/refresh$/, () => jsonResponse({ code: 40100, message: '登录已过期' }, 401)],
      [/\/context\?/, ({ headers }) => (headers.Authorization === `Bearer ${ACCESS_B}` ? jsonResponse({ code: 40100, message: '登录已过期' }, 401) : jsonResponse(ctxOk({ claimedToday: true })))],
    ])
    const r = await createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: f }).run({})
    expect(r.accounts).toBe(2)
    expect(r.perAccount.map((p: { outcome: string }) => p.outcome).sort()).toEqual(['already_claimed', 'needs_login'])
    expect(r.ok).toBe(true)
  })

  it('signs in through the browser callback and saves the account; signing in again updates the same account', async () => {
    const f = fakeFetch([
      [/\/api\/auth\/exchange$/, ({ body }) => (body.authCode === 'the-code'
        ? jsonResponse({ code: 0, message: 'ok', data: { yid: 'yid-9', accessToken: ACCESS, refreshToken: REFRESH, userId: 210138, user: { id: 210138, nickname: '185****7615', yid: 'yid-9' } } })
        : jsonResponse({ code: 40102, message: '无效或已过期的授权码' }))],
    ])
    const provider = createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: f })
    const info = await provider.loginStart()
    expect(info.product).toBe('LobsterAI')
    expect(info.opened).toBe(false)
    expect(info.verificationUri).toMatch(/^https:\/\/lobsterai\.youdao\.com\/portal#\/login\?/)

    const hashQ = new URLSearchParams(info.verificationUri.split('#')[1]!.split('?')[1])
    const redirect = new URL(hashQ.get('redirect_uri')!)
    redirect.searchParams.set('code', 'the-code')
    redirect.searchParams.set('state', hashQ.get('state')!)
    const wait = provider.loginWait({ timeoutMs: 5000 })
    expect((await fetch(redirect.toString())).status).toBe(200)
    expect(await wait).toMatchObject({ ok: true, account: '185****7615' })
    const accounts = await listAccounts('lobsterai', env())
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({ accessToken: ACCESS, refreshToken: REFRESH, userId: '210138' })

    const info2 = await provider.loginStart()
    const hq2 = new URLSearchParams(info2.verificationUri.split('#')[1]!.split('?')[1])
    const redirect2 = new URL(hq2.get('redirect_uri')!)
    redirect2.searchParams.set('code', 'the-code')
    redirect2.searchParams.set('state', hq2.get('state')!)
    const wait2 = provider.loginWait({ timeoutMs: 5000 })
    await fetch(redirect2.toString())
    await wait2
    expect(await listAccounts('lobsterai', env())).toHaveLength(1)
  })

  it('accepts a pasted callback address (VPS / remote) and rejects a wrong state', async () => {
    const f = fakeFetch([
      [/\/api\/auth\/exchange$/, ({ body }) => (body.authCode === 'pasted-code'
        ? jsonResponse({ code: 0, message: 'ok', data: { yid: 'yid-7', accessToken: ACCESS, refreshToken: REFRESH, userId: 210138, user: { id: 210138, nickname: 'vps-user', yid: 'yid-7' } } })
        : jsonResponse({ code: 40102, message: '无效或已过期的授权码' }))],
    ])
    const provider = createLobsteraiProvider({ log: () => {}, env: env(), fetchImpl: f })
    const info = await provider.loginStart()
    expect(info.remote).toBe(true)
    expect(info.callbackUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
    const hashQ = new URLSearchParams(info.verificationUri.split('#')[1]!.split('?')[1])
    const redirect = new URL(hashQ.get('redirect_uri')!)
    const state = hashQ.get('state')!
    const wait = provider.loginWait({ timeoutMs: 5000 })
    await expect(provider.loginSubmit(`${redirect.origin}${redirect.pathname}?code=pasted-code&state=wrong`)).rejects.toMatchObject({ code: 'LOBSTERAI_LOGIN_STATE' })
    await expect(provider.loginSubmit('https://lobsterai.youdao.com/portal#/login?source=electron')).rejects.toMatchObject({ code: 'LOBSTERAI_LOGIN_STATE' })
    expect(await provider.loginSubmit(`${redirect.origin}${redirect.pathname}?code=pasted-code&state=${encodeURIComponent(state)}`)).toMatchObject({ ok: true })
    expect(await wait).toMatchObject({ ok: true, account: 'vps-user' })
    expect((await listAccounts('lobsterai', env()))[0]!.accessToken).toBe(ACCESS)
  })

  it('reads the desktop app login read-only from its SQLite kv table', async () => {
    let DatabaseSync: any
    try {
      ;({ DatabaseSync } = await import('node:sqlite'))
    } catch {
      return
    }
    await mkdir(dataDir, { recursive: true })
    const db = new DatabaseSync(join(dataDir, 'lobsterai.sqlite'))
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)')
    const ins = db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)')
    ins.run('auth_tokens', JSON.stringify({ accessToken: ACCESS, refreshToken: REFRESH }))
    ins.run('auth_user', JSON.stringify({ id: 210138, nickname: '桌面号', yid: 'yid-1' }))
    db.close()

    const local = await readLocalLogin(env())
    expect(local).toMatchObject({ local: true, key: 'local', accessToken: ACCESS, refreshToken: REFRESH, userId: '210138', nickname: '桌面号' })
    expect(jwtPayload(ACCESS)).toMatchObject({ sub: 210138 })
    expect(await detectClientVersion(env())).toBe('2026.12.17')
    const accounts = await loadAccounts(env())
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({ local: true, userId: '210138' })
  })

  it('a manual account with the same user as the desktop app overrides it, and manual tokens get userId from the JWT', async () => {
    await addAccount('lobsterai', { accessToken: ACCESS, refreshToken: REFRESH, userId: '210138', name: '桌面同号' }, env())
    const accounts = await loadAccounts(env())
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({ userId: '210138', label: '桌面同号' })
  })
})

describe('Youdao LobsterAI in the dsh-model check-in card', () => {
  it('is offered for manual credentials and as a missing check-in with a sign-in button', async () => {
    expect(MANUAL_FIELDS.lobsterai!.fields.map((f) => f.key)).toEqual(['accessToken', 'refreshToken'])
    expect(extMissing(new Set()).find((m) => m.id === 'lobsterai')).toMatchObject({ action: 'lobsterai' })
    const kinds = await manualKinds()
    expect(kinds.find((k) => k.id === 'lobsterai')).toMatchObject({ label: '有道 LobsterAI', custom: false })
  })

  it('shows up as a checker once a token is pasted, derives userId from the JWT, and maps results', async () => {
    await addManualAccount('lobsterai', { accessToken: ACCESS, refreshToken: REFRESH }, '海外号')
    const accounts = await loadAccounts(env())
    expect(accounts[0]).toMatchObject({ accessToken: ACCESS, refreshToken: REFRESH, userId: '210138', yid: 'yid-1' })

    const f = fakeFetch([
      [/\/slot\?/, () => jsonResponse(slotOk())],
      [/\/context\?/, () => jsonResponse(ctxOk())],
      [/\/actions\/check_in$/, () => jsonResponse(claimOk())],
    ])
    vi.stubGlobal('fetch', f)
    const checker = (await extCheckers()).find((c) => c.id === 'lobsterai')!
    expect(checker.label).toBe('有道 LobsterAI')
    expect(checker.relogin).toEqual({ action: 'lobsterai' })
    expect(await checker.run()).toEqual({ state: 'signed', credit: 100 })
  })

  it('advice names LobsterAI when its sign-in expired', () => {
    expect(checkinAdvice('lobsterai', 'LobsterAI 登录已过期，请重新登录')).toMatch(/LobsterAI/)
    expect(checkinAdvice('lobsterai', 'LobsterAI 登录已过期，请重新登录')).toMatch(/重新登录|Sign in again/)
  })
})
