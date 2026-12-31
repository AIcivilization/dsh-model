// checkin/ext.ts — 从 dsh-checkin-all 拷来的几家签到接到我们的签到框架上（设计 §14.28、§14.30）
//
// MiniMax Code、WPS 灵犀、百度 DuMate、AStudio：默认读本机 App 已有的登录，零配置。
// 也能手动填凭据（多账号，VPS 上也能签）：灵犀、DuMate、AStudio、华为 CodeArts、有道 LobsterAI、Tripo AI 等。
// 华为 CodeArts：浏览器登录换华为云临时 AK/SK（回调在本机），或手动填 AK/SK。
// 有道 LobsterAI：本机桌面端已登录的自动只读它的 SQLite；也能在浏览器里授权（回调在本机，VPS 上把回调地址贴回来），或手动填令牌。
// 自定义签到服务：一份 JSON 描述接口（可以让 dsh 的 AI 帮忙查），导入就多一项。
// 本机装了 / 填了凭据才出现；结果映射：claimed → 签到成功，already_claimed / no_task → 今天已签，其余算失败（一小时后重试）。

import { randomBytes } from 'node:crypto'
import { L } from '../i18n.js'
import type { Checker } from './index.js'
import { tripoCheckin, tripoCredentials } from './tripo.js'
import { addAccount, listAccounts, removeAccount } from './ext/checkin-secrets.js'
import { buildAddServicePrompt, BUILTIN_IDS, loadCustomServices, removeCustomService, upsertCustomService } from './ext/custom-services.js'
import { createAstudioProvider } from './ext/providers/astudio.js'
import { createCodeArtsProvider } from './ext/providers/codearts.js'
import { createCustomProvider } from './ext/providers/custom.js'
import { createDumateProvider } from './ext/providers/dumate.js'
import { createLingxiProvider } from './ext/providers/lingxi.js'
import { createLobsteraiProvider } from './ext/providers/lobsterai.js'
import { createMinimaxProvider } from './ext/providers/minimax.js'
import { createTeleAgentProvider } from './ext/providers/teleagent.js'
import { createXiaohuanxiongProvider } from './ext/providers/xiaohuanxiong.js'

interface ExtResult {
  ok?: boolean
  outcome?: string
  points?: number
  message?: string
}

interface ExtProvider {
  id: string
  name?: string
  account(): Promise<{ loggedIn: boolean; label?: string; detail?: string; needsRelogin?: boolean }>
  run(opts: { trigger?: string; dryRun?: boolean }): Promise<ExtResult>
}

export const EXT_KINDS: { id: string; label: () => string; app: () => string }[] = [
  { id: 'minimax', label: () => 'MiniMax Code', app: () => 'MiniMax Code' },
  { id: 'lingxi', label: () => L('WPS 灵犀', 'WPS Lingxi'), app: () => L('WPS 灵犀', 'WPS Lingxi') },
  { id: 'dumate', label: () => L('百度 DuMate', 'Baidu DuMate'), app: () => 'DuMate' },
  { id: 'astudio', label: () => 'AStudio', app: () => 'AStudio' },
  { id: 'codearts', label: () => L('华为 CodeArts', 'Huawei CodeArts'), app: () => 'CodeArts' },
  { id: 'xiaohuanxiong', label: () => L('商汤小浣熊', 'SenseTime Raccoon'), app: () => L('商汤小浣熊', 'SenseTime Raccoon') },
  { id: 'teleagent', label: () => L('中国电信 TeleAgent', 'China Telecom TeleAgent'), app: () => 'TeleAgent' },
  { id: 'lobsterai', label: () => L('有道 LobsterAI', 'Youdao LobsterAI'), app: () => 'LobsterAI' },
  { id: 'tripo', label: () => 'Tripo AI', app: () => 'Tripo App' },
]

/** 能手动填凭据的几家：每个账号存哪些字段（和 dsh-checkin-all 的面板一致） */
export interface ManualField {
  key: string
  label: string
  hint?: string
  optional?: boolean
  options?: { value: string; label: string }[]
}
export const MANUAL_FIELDS: Record<string, { label: () => string; how: () => string; fields: ManualField[] }> = {
  lingxi: { label: () => L('WPS 灵犀', 'WPS Lingxi'), how: () => L('在浏览器打开 lingxi.wps.cn 并登录，开发者工具 → Application / 存储 → Cookies，复制 wps_sid 的值', 'Sign in at lingxi.wps.cn, then copy the wps_sid cookie value from the browser developer tools (Application → Cookies)'), fields: [{ key: 'wps_sid', label: 'wps_sid' }] },
  dumate: { label: () => L('百度 DuMate', 'Baidu DuMate'), how: () => L('在浏览器登录百度智能云（console.bce.baidu.com），开发者工具 → 网络，任意请求的 Cookie 整串复制（要含 bce-user-info）', 'Sign in at console.bce.baidu.com and copy the whole Cookie header of any request (it must include bce-user-info)'), fields: [{ key: 'cookie', label: 'Cookie' }] },
  astudio: { label: () => 'AStudio', how: () => L('在装了 AStudio 的电脑上打开 ~/.acode/acode/userdata/astron-session.json，复制 accountId、token（和 ssoSessionId，有就填）', 'On a computer with AStudio, open ~/.acode/acode/userdata/astron-session.json and copy accountId and token (and ssoSessionId if present)'), fields: [{ key: 'accountId', label: 'accountId' }, { key: 'token', label: 'token' }, { key: 'ssoSessionId', label: 'ssoSessionId', optional: true }] },
  xiaohuanxiong: { label: () => L('商汤小浣熊', 'SenseTime Raccoon'), how: () => L('在浏览器打开 xiaohuanxiong.com 并登录，开发者工具 → Application / 存储 → Cookies → xiaohuanxiong.com，复制 xhx_token 的值（eyJ 开头的一长串）。它从登录起 30 天有效、不能续期，到期前签到结果里会提醒你重新复制', 'Sign in at xiaohuanxiong.com, then copy the xhx_token cookie value (a long string starting with eyJ) from the browser developer tools (Application → Cookies → xiaohuanxiong.com). It lasts 30 days from sign-in and cannot be renewed; the check-in result reminds you to copy it again before it expires'), fields: [{ key: 'xhx_token', label: 'xhx_token' }] },
  teleagent: { label: () => L('中国电信 TeleAgent', 'China Telecom TeleAgent'), how: () => L('在浏览器打开 agent.teleai.com.cn/teleagent 并登录，开发者工具 → Application / 存储 → Cookies → agent.teleai.com.cn，复制 x-token 的值。在网页上退出登录或登录过期后要重新复制一次', 'Sign in at agent.teleai.com.cn/teleagent, then copy the x-token cookie value from the browser developer tools (Application → Cookies → agent.teleai.com.cn). Copy it again after signing out there or when it expires'), fields: [{ key: 'x_token', label: 'x-token' }] },
  codearts: { label: () => L('华为 CodeArts', 'Huawei CodeArts'), how: () => L('华为云的临时访问密钥（AK/SK，可带 security token）。在本机用「登录」更省事；VPS 上可以填别处登录后拿到的这几项', 'Huawei Cloud temporary access keys (AK/SK, optionally a security token). Signing in is easier on this computer; on a VPS paste the keys from a sign-in elsewhere'), fields: [{ key: 'access_key_id', label: 'access_key_id' }, { key: 'secret_access_key', label: 'secret_access_key' }, { key: 'security_token', label: 'security_token', optional: true }] },
  lobsterai: { label: () => L('有道 LobsterAI', 'Youdao LobsterAI'), how: () => L('本机装了 LobsterAI 桌面端并登录着会自动读，不用填；要加别的号，在签到卡片里点「登录有道 LobsterAI」最省事。也可以手动填：accessToken（30 天有效）和 refreshToken（180 天有效，可自动续期），来自桌面端 lobsterai.sqlite 的 auth_tokens 或别处登录后的令牌', 'If the LobsterAI desktop app is installed and signed in here it is read automatically, nothing to fill in. To add another account, "Sign in to Youdao LobsterAI" in the check-in card is easiest. You can also paste accessToken (valid 30 days) and refreshToken (valid 180 days, renews automatically) from the desktop app\'s lobsterai.sqlite auth_tokens or a sign-in elsewhere'), fields: [{ key: 'accessToken', label: 'accessToken' }, { key: 'refreshToken', label: 'refreshToken', optional: true }] },
  tripo: {
    label: () => 'Tripo AI',
    how: () => L(
      '实验功能。用 Tripo App 的同一账号登录 Tripo Studio，选择对应站点。在浏览器开发者工具 → 应用 / 存储 → Cookies 中只复制 ory_kratos_session 的值。保存后会立即尝试签到。积分可在 App 和 Studio 使用。',
      'Experimental. Sign in to Tripo Studio with your Tripo App account and select the matching site. In browser developer tools → Application / Storage → Cookies, copy only the ory_kratos_session value. Saving attempts a check-in immediately. Credits work in the app and Studio.',
    ),
    fields: [
      { key: 'region', label: 'Tripo Studio', options: [{ value: 'cn', label: 'studio.tripo3d.com' }, { value: 'global', label: 'studio.tripo3d.ai' }] },
      { key: 'session', label: 'ory_kratos_session' },
    ],
  },
}

let minimax: ReturnType<typeof createMinimaxProvider> | undefined
/** MiniMax 的设备码登录要跨两次请求（开始 → 轮询），所以用同一个实例 */
export function minimaxProvider(log: (m: string) => void = () => {}): ReturnType<typeof createMinimaxProvider> {
  minimax ??= createMinimaxProvider({ log } as unknown as Parameters<typeof createMinimaxProvider>[0])
  return minimax
}

let codearts: ReturnType<typeof createCodeArtsProvider> | undefined
/** CodeArts 的登录要跨两次请求（开始 → 等回调），所以用同一个实例 */
export function codeartsProvider(log: (m: string) => void = () => {}): ReturnType<typeof createCodeArtsProvider> {
  codearts ??= createCodeArtsProvider({ log } as unknown as Parameters<typeof createCodeArtsProvider>[0])
  return codearts
}

let lobsterai: ReturnType<typeof createLobsteraiProvider> | undefined
/** LobsterAI 的浏览器登录也要跨两次请求（开始 → 等回调 / 粘贴回调地址），所以用同一个实例 */
export function lobsteraiProvider(log: (m: string) => void = () => {}): ReturnType<typeof createLobsteraiProvider> {
  lobsterai ??= createLobsteraiProvider({ log } as unknown as Parameters<typeof createLobsteraiProvider>[0])
  return lobsterai
}

async function providers(log: (m: string) => void): Promise<ExtProvider[]> {
  // JS 里推断出的签名是 log: () => void，这里按实际用法（带一条消息）传
  const opts = { log } as unknown as { log: () => void }
  const list = [minimaxProvider(log), createLingxiProvider(opts), createDumateProvider(opts), createAstudioProvider(opts), codeartsProvider(log), createXiaohuanxiongProvider(opts), createTeleAgentProvider(opts), lobsteraiProvider(log)] as unknown as ExtProvider[]
  for (const def of await customServices()) list.push(createCustomProvider(def, opts) as unknown as ExtProvider)
  return list
}

/** 把一次签到结果换成我们的 */
export function mapExtResult(r: ExtResult): { state: 'signed' | 'already'; credit?: number } {
  if (r.outcome === 'claimed') return { state: 'signed', ...(Number(r.points) > 0 ? { credit: Number(r.points) } : {}) }
  if (r.outcome === 'already_claimed' || r.outcome === 'no_task') return { state: 'already' }
  if (r.outcome === 'needs_login') throw new Error(r.message || 'expired: sign in again')
  throw new Error(r.message || `${r.outcome ?? 'failed'}`)
}

/** 本机登录着、或填了凭据的几家（含自定义签到服务） */
export async function extCheckers(log: (m: string) => void = () => {}, ignored: Set<string> = new Set()): Promise<Checker[]> {
  const out: Checker[] = []
  // Tripo 逐账号排队，避免一个账号已签就把另一个账号的失败或月上限盖掉。
  const accounts = await listAccounts('tripo').catch(() => []) as { id: string; name?: string; region?: string; session?: string }[]
  for (const a of accounts) {
    const id = `tripo:${a.id}`
    if (ignored.has(id)) continue
    const tag = a.name || (accounts.length > 1 ? `#${a.id}` : '')
    out.push({
      id, label: tag ? `Tripo AI（${tag}）` : 'Tripo AI', ignoreKey: id,
      relogin: { action: 'manual', kind: 'tripo', accountId: a.id },
      run: () => tripoCheckin(a),
    })
  }
  const customs = new Map((await customServices()).map((d) => [d.id, d]))
  for (const p of await providers(log)) {
    const kind = EXT_KINDS.find((k) => k.id === p.id)
    const custom = customs.get(p.id)
    if (!kind && !custom) continue
    const acct = await p.account().catch(() => ({ loggedIn: false }))
    if (!acct.loggedIn) continue
    if (ignored.has(p.id)) continue
    // 登录过期怎么重新登录（§14.60）：MiniMax 走设备码；CodeArts 走浏览器授权；LobsterAI 走浏览器授权；
    // 本机 App 读凭据的（灵犀、DuMate、AStudio）打开对应 App 重新登录；只能手动填凭据的（TeleAgent、小浣熊、自定义服务）重新填一份
    const appOf: Record<string, string> = { lingxi: 'WPS 灵犀', dumate: 'DuMate', astudio: 'AStudio' }
    const appName = appOf[p.id]
    const relogin = p.id === 'minimax'
      ? { relogin: { action: 'minimax' as const } }
      : p.id === 'codearts'
        ? { relogin: { action: 'codearts' as const } }
        : p.id === 'teleagent' || p.id === 'xiaohuanxiong'
          ? { relogin: { action: 'manual' as const, kind: p.id } }
          : p.id === 'lobsterai'
            ? { relogin: { action: 'lobsterai' as const } }
            : appName
              ? { relogin: { action: 'app' as const, app: appName } }
              : custom
                ? { relogin: { action: 'manual' as const, kind: p.id } }
                : {}
    out.push({ id: p.id, label: kind ? kind.label() : (custom!.name || custom!.short || p.id), ...relogin, ...(p.id === 'minimax' ? { reloginOnFailure: true } : {}), ignoreKey: p.id, run: async () => mapExtResult(await p.run({ trigger: 'auto' })) })
  }
  return out
}

/** 这台没登录的：签到卡片里说明怎么加 */
export function extMissing(have: Set<string>): { id: string; label: string; reason: string; action?: 'manual' | 'codearts' | 'lobsterai' | 'minimax' }[] {
  return EXT_KINDS.filter((k) => !have.has(k.id)).map((k) => {
    if (k.id === 'tripo') return { id: k.id, label: k.label(), action: 'manual' as const, reason: L('填 Tripo Studio 的登录 Cookie，领取 Tripo App 每日奖励（实验）', 'Paste the Tripo Studio sign-in cookie to claim daily Tripo App rewards (experimental)') }
    if (k.id === 'minimax') return { id: k.id, label: k.label(), action: 'minimax' as const, reason: L('这台没装 MiniMax Code 或没登录：可以点「+ 添加」用设备码登录一次（也会写回 MiniMax Code）', 'MiniMax Code is not installed or signed in here: click "+ Add" to sign in once with a device code (it is also saved back to MiniMax Code)') }
    if (k.id === 'xiaohuanxiong') return { id: k.id, label: k.label(), action: 'manual' as const, reason: L('填浏览器里的登录（Cookie 里的 xhx_token，30 天有效），之后每天自动登录，让当天积分攒 7 天', 'paste the browser sign-in (the xhx_token cookie, valid 30 days); it signs in every day so the daily credits last 7 days') }
    if (k.id === 'teleagent') return { id: k.id, label: k.label(), action: 'manual' as const, reason: L('填一次浏览器里的登录（x-token），之后每天自动领「每日 100 积分」', 'paste the browser sign-in (x-token) once; it claims the daily 100 points every day after that') }
    if (k.id === 'codearts') return { id: k.id, label: k.label(), action: 'codearts' as const, reason: L('浏览器登录华为云，或填 AK/SK', 'sign in to Huawei Cloud in the browser, or paste AK/SK') }
    if (k.id === 'lobsterai') return { id: k.id, label: k.label(), action: 'lobsterai' as const, reason: L('本机装了 LobsterAI 桌面端并登录着会自动签；也可以点「+ 添加」在浏览器里授权一次，或手动填令牌', 'the LobsterAI desktop app signed in here is checked in automatically; you can also click "+ Add" to authorise in a browser, or paste a token') }
    return {
      id: k.id,
      label: k.label(),
      ...(MANUAL_FIELDS[k.id] ? { action: 'manual' as const } : {}),
      reason: MANUAL_FIELDS[k.id]
        ? L(`这台没装 ${k.app()} 或没登录：在装了的电脑上自动签，或在这里手动填凭据`, `${k.app()} is not installed or signed in here: it is checked in on a computer where it is, or paste its credentials here`)
        : L(`这台没装 ${k.app()} 或没登录：在装了并登录过它的电脑上会自动签`, `${k.app()} is not installed or signed in here: it is checked in automatically on a computer where it is`),
    }
  })
}

// —— 手动凭据（多账号）——

/** 自定义签到服务用到的 {{变量}}：每个变量就是一个要填的字段 */
export function templateVars(def: unknown): string[] {
  const vars = new Set<string>()
  JSON.stringify(def ?? {}).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k: string) => (vars.add(k), ''))
  return [...vars]
}

interface CustomDef {
  id: string
  name?: string
  short?: string
  checkin?: { url?: string }
  status?: { url?: string }
}

async function customServices(): Promise<CustomDef[]> {
  return ((await loadCustomServices().catch(() => [])) as CustomDef[]).filter((d) => d && d.id && !BUILTIN_IDS.has(d.id))
}

/** 管理页要的：能手动填凭据的服务（内置几家 + 自定义），各自的字段和已填的账号（不含凭据本身） */
export async function manualKinds(): Promise<{ id: string; label: string; how: string; custom: boolean; fields: ManualField[]; accounts: { id: string; name: string }[] }[]> {
  const out = []
  for (const [id, m] of Object.entries(MANUAL_FIELDS)) {
    out.push({ id, label: m.label(), how: m.how(), custom: false, fields: m.fields, accounts: ((await listAccounts(id)) as { id: string; name?: string }[]).map((a) => ({ id: a.id, name: a.name ?? '' })) })
  }
  for (const d of await customServices()) {
    const vars = templateVars(d)
    out.push({
      id: d.id,
      label: d.name || d.short || d.id,
      how: L('按你导入时的说明填（通常是登录后浏览器里的 Cookie 或 token）', 'Fill in what the service needs (usually the Cookie or token from a signed-in browser)'),
      custom: true,
      fields: (vars.length ? vars : ['cookie']).map((k) => ({ key: k, label: k })),
      accounts: ((await listAccounts(d.id)) as { id: string; name?: string }[]).map((a) => ({ id: a.id, name: a.name ?? '' })),
    })
  }
  return out
}

/** 加一个手动账号：必填字段要齐 */
export async function addManualAccount(kind: string, fields: Record<string, unknown>, name?: string, id?: string): Promise<void> {
  const kinds = await manualKinds()
  const k = kinds.find((x) => x.id === kind)
  if (!k) throw new Error(L('这个服务不能手动填凭据', 'This service does not take manual credentials'))
  const entry: Record<string, string> = {}
  for (const f of k.fields) {
    const v = String(fields[f.key] ?? '').trim()
    if (!v && !f.optional) throw new Error(L(`缺少 ${f.label}`, `${f.label} is missing`))
    if (v) entry[f.key] = v
  }
  const credentials = kind === 'tripo' ? tripoCredentials(entry) : entry
  // 逐账号记结果的服务不能复用刚删除的编号，否则新账号会继承今天的成功记录或停用状态。
  const accountId = id || (kind === 'tripo' ? randomBytes(5).toString('hex') : undefined)
  await addAccount(kind, { ...credentials, ...(name?.trim() ? { name: name.trim().slice(0, 24) } : {}), ...(accountId ? { id: accountId } : {}) })
}

export async function removeManualAccount(kind: string, id: string): Promise<boolean> {
  return removeAccount(kind, id)
}

// —— 自定义签到服务 ——

/** 导入前给用户看：这份定义会把凭据发到哪些网站 */
export function customTargets(def: CustomDef): string[] {
  const hosts = new Set<string>()
  for (const u of [def.checkin?.url, def.status?.url]) {
    try {
      if (u) hosts.add(new URL(String(u).replace(/\{\{[^}]*\}\}/g, 'x')).host)
    } catch {
      // 地址不合法：normalize 那一步会报错
    }
  }
  return [...hosts]
}

export async function listCustom(): Promise<{ services: { id: string; label: string; targets: string[] }[]; prompt: string }> {
  const defs = await customServices()
  return {
    services: defs.map((d) => ({ id: d.id, label: d.name || d.short || d.id, targets: customTargets(d) })),
    prompt: (buildAddServicePrompt as (o: { existingIds: string[] }) => string)({ existingIds: [...(BUILTIN_IDS as Set<string>), ...defs.map((d) => d.id)] }),
  }
}

/** 导入一份定义（JSON 文本）；返回它的 id */
export async function importCustom(text: string): Promise<{ id: string; targets: string[] }> {
  let raw: unknown
  try {
    raw = JSON.parse(text.trim().replace(/^```(?:json)?\s*|```\s*$/g, ''))
  } catch {
    throw new Error(L('这不是一段 JSON：把 AI 给的那段 { … } 原样粘进来', 'That is not JSON: paste the { … } block exactly as the AI gave it'))
  }
  const saved = (await upsertCustomService(raw)) as CustomDef
  return { id: saved.id, targets: customTargets(saved) }
}

export async function deleteCustom(id: string): Promise<void> {
  await removeCustomService(id)
  // 它的凭据也一起删
  await import('./ext/checkin-secrets.js').then((m) => m.saveAccounts(id, []))
}
