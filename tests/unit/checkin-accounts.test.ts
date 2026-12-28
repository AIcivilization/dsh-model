import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addDoubao, addQoder, checkinKind, loadDoubaos, removeDoubao, listWorkbuddyAccounts, loadQoders, removeQoder, removeWorkbuddyAccount, workbuddyAccountStore, workbuddyAccountsDir, workbuddyAccountsDirFor } from '../../src/checkin/accounts.js'
import { checkinAdvice } from '../../src/checkin/index.js'
import { loadSecrets, saveSecrets } from '../../src/secrets.js'
import { tempCtx } from './helpers.js'

describe('multi-account check-in', () => {
  it('reads the old single Qoder token as the first account, then adds and removes', async () => {
    const { ctx } = await tempCtx()
    await saveSecrets(ctx, { checkin: { qoder: { pat: 'pt-old-123456', region: 'cn' } } })
    expect(await loadQoders(ctx)).toMatchObject([{ id: '1', pat: 'pt-old-123456', region: 'cn' }])
    expect(await addQoder(ctx, { pat: 'pt-new-abcdef', region: 'intl', name: '工作' })).toBe('2')
    // 同一个令牌再加 = 改名字，不会多出一个
    expect(await addQoder(ctx, { pat: 'pt-new-abcdef', region: 'intl', name: '工作号' })).toBe('2')
    const list = await loadQoders(ctx)
    expect(list.map((q) => [q.id, q.name ?? ''])).toEqual([['1', ''], ['2', '工作号']])
    const raw = (await loadSecrets(ctx)).checkin!
    expect(raw.qoder).toBeUndefined()
    expect(raw.qoders).toHaveLength(2)
    await removeQoder(ctx, '1')
    expect((await loadQoders(ctx)).map((q) => q.id)).toEqual(['2'])
    await removeQoder(ctx)
    expect(await loadQoders(ctx)).toEqual([])
    expect((await loadSecrets(ctx)).checkin).toBeUndefined()
  })

  it('lists and removes extra WorkBuddy check-in accounts', async () => {
    const { ctx } = await tempCtx()
    const dir = workbuddyAccountsDir(ctx.paths.home)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, '42.json'), JSON.stringify({ version: 1, credential: { uid: '42', nickname: '小号', accessToken: 'x' } }))
    await writeFile(join(dir, '.pending-x.json'), '{}')
    expect(await listWorkbuddyAccounts(ctx.paths.home)).toMatchObject([{ uid: '42', nickname: '小号' }])
    expect(await removeWorkbuddyAccount(ctx.paths.home, '42')).toBe(true)
    expect(await listWorkbuddyAccounts(ctx.paths.home)).toEqual([])
  })

  it('advice follows the product, also for extra accounts', () => {
    expect(checkinKind('workbuddy:42')).toBe('workbuddy')
    expect(checkinAdvice('qoder:2', 'Qoder 个人访问令牌无效或已过期（HTTP 401）')).toMatch(/Qoder/)
    expect(checkinAdvice('workbuddy:42', 'token expired')).toMatch(/重新登录|Sign in again/)
    expect(checkinAdvice('workbuddy:42', 'token expired')).toMatch(/国内版|China/)
    expect(checkinAdvice('workbuddy', 'token expired')).toMatch(/国内版|China/)
    expect(checkinAdvice('trae', "We're sorry, but we are not able to authenticate you")).toMatch(/Trae/)
  })

  it('stores Doubao cookies per account, keeping the seed it was verified with', async () => {
    const { ctx } = await tempCtx()
    expect(await addDoubao(ctx, { cookie: 'a=1', seed: 'seed-1' })).toBe('1')
    expect(await addDoubao(ctx, { cookie: 'b=2', name: '小号' })).toBe('2')
    expect(await addDoubao(ctx, { cookie: 'a=1', name: '主号' })).toBe('1')
    const list = await loadDoubaos(ctx)
    expect(list.map((d) => [d.id, d.name, d.seed === 'seed-1'])).toEqual([['1', '主号', true], ['2', '小号', false]])
    expect(await removeDoubao(ctx, '1')).toBe(true)
    expect(await removeDoubao(ctx, '9')).toBe(false)
    expect((await loadDoubaos(ctx)).map((d) => d.id)).toEqual(['2'])
    expect(checkinAdvice('doubao', '豆包登录已过期（Cookie 失效）')).toMatch(/从本机自动读取/)
  })

  it('treats a fresher cookie of the same Doubao account (same uid_tt) as a replacement', async () => {
    const { ctx } = await tempCtx()
    expect(await addDoubao(ctx, { cookie: 'sessionid=s1; uid_tt=u1', seed: 'k', name: '主号' })).toBe('1')
    expect(await addDoubao(ctx, { cookie: 's_v_web_id=new; sessionid=s2; uid_tt=u1', from: '豆包电脑版' })).toBe('1')
    const [d] = await loadDoubaos(ctx)
    expect([d!.cookie, d!.seed, d!.name, d!.from]).toEqual(['s_v_web_id=new; sessionid=s2; uid_tt=u1', 'k', '主号', '豆包电脑版'])
  })
})

describe('WorkBuddy international check-in', () => {
  it('keeps international check-in accounts in their own directory and reads them with the AI variant', async () => {
    const { ctx } = await tempCtx()
    const cnDir = workbuddyAccountsDir(ctx.paths.home)
    const aiDir = workbuddyAccountsDirFor(ctx.paths.home, 'workbuddy-ai')
    expect(aiDir).not.toBe(cnDir)
    await mkdir(cnDir, { recursive: true })
    await mkdir(aiDir, { recursive: true })
    await writeFile(join(cnDir, '42.json'), JSON.stringify({ version: 1, credential: { uid: '42', nickname: '小号', accessToken: 'x' } }))
    await writeFile(join(aiDir, '77.json'), JSON.stringify({
      version: 1,
      credential: { accessToken: 'tok-intl', refreshToken: '', expiresAtMs: Date.now() + 3600_000, domain: 'www.workbuddy.ai', uid: '77', nickname: '海外号', source: 'dsh' },
    }))
    expect((await listWorkbuddyAccounts(ctx.paths.home)).map((a) => a.uid)).toEqual(['42'])
    expect(await listWorkbuddyAccounts(ctx.paths.home, 'workbuddy-ai')).toMatchObject([{ uid: '77', nickname: '海外号', variant: 'workbuddy-ai' }])
    const file = join(aiDir, '77.json')
    const { store } = workbuddyAccountStore(ctx.paths.home, file, 'workbuddy-ai')
    expect(await store.current()).toMatchObject({ accessToken: 'tok-intl', uid: '77', domain: 'www.workbuddy.ai' })
    expect(await removeWorkbuddyAccount(ctx.paths.home, '77', 'workbuddy-ai')).toBe(true)
    expect(await listWorkbuddyAccounts(ctx.paths.home, 'workbuddy-ai')).toEqual([])
    expect((await listWorkbuddyAccounts(ctx.paths.home)).map((a) => a.uid)).toEqual(['42'])
  })

  it('sends the international check-in headers to workbuddy.ai and maps "already" / "not qualified" codes', async () => {
    const { WorkBuddyUpstreamClient } = await import('../../src/bridge/workbuddy/upstream.js')
    const realFetch = globalThis.fetch
    const seen: { url: string; headers: Record<string, string> }[] = []
    let code = 0
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> })
      return new Response(JSON.stringify(code === 0 ? { code: 0, data: { credit: 50 } } : { code, msg: code === 1002 ? '无资格' : '已签到' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    try {
      const client = new WorkBuddyUpstreamClient()
      const cred = { accessToken: 'tok-intl', refreshToken: '', expiresAtMs: 0, domain: 'www.workbuddy.ai', uid: 'u1', source: 'dsh' as const }
      expect(await client.dailyCheckin(cred)).toEqual({ state: 'signed', credit: 50 })
      expect(seen[0]!.url).toBe('https://www.workbuddy.ai/v2/billing/meter/daily-checkin')
      expect(seen[0]!.headers).toMatchObject({
        Authorization: 'Bearer tok-intl',
        'X-Domain': 'www.workbuddy.ai',
        'X-Product': 'SaaS',
        'X-Product-Code': 'workbuddy',
        'X-User-Id': 'u1',
      })
      code = 1001
      expect(await client.dailyCheckin(cred)).toMatchObject({ state: 'already' })
      code = 1002
      expect(await client.dailyCheckin(cred)).toMatchObject({ state: 'none' })
      // 国内版照旧打 codebuddy.cn，不受影响
      code = 0
      await client.dailyCheckin({ ...cred, domain: 'www.workbuddy.cn' })
      expect(seen.at(-1)!.url).toBe('https://www.codebuddy.cn/v2/billing/meter/daily-checkin')
      expect(seen.at(-1)!.headers['X-Product-Code']).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('advice names the international product for expired international check-ins', () => {
    expect(checkinAdvice('workbuddy-ai', 'http 401')).toMatch(/WorkBuddy 国际版|WorkBuddy International/)
    expect(checkinAdvice('workbuddy-ai:77', 'token expired')).toMatch(/WorkBuddy 国际版|WorkBuddy International/)
  })
})
