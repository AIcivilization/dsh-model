// Tripo App 每日签到。Studio 和 App 共用个人账号，开发者 API key 不能领取。
// Studio 的 identity/session/refresh 用登录 Cookie 换短期 JWT。App 的两个
// CheckinService 方法都向同一区域的 RPC 网关 POST {}，方法名放在 X-Micro-Method。
import { L } from '../i18n.js'
import type { Checker } from './index.js'

const REGIONS = {
  cn: { studio: 'https://studio.tripo3d.com', auth: 'https://auth-cn.tripo3d.com', api: 'https://msapi.tripo3d.com' },
  global: { studio: 'https://studio.tripo3d.ai', auth: 'https://auth.tripo3d.ai', api: 'https://msapi.tripo3d.ai' },
} as const

type Region = keyof typeof REGIONS
type TripoAccount = { region: Region; session: string }

export function tripoCredentials(fields: Record<string, unknown>): TripoAccount {
  const { region } = fields
  if (region !== 'cn' && region !== 'global') throw new Error(L('请选择登录 Tripo Studio 的站点', 'Select the site you use for Tripo Studio'))
  const session = typeof fields.session === 'string' ? fields.session.trim().replace(/^ory_kratos_session=/, '') : ''
  // 只收一个 Cookie 值，避免把整串 Cookie 或开发者密钥存下来。
  if (!/^[A-Za-z0-9._~%+\/-]+=*$/.test(session) || session.startsWith('tsk_')) {
    throw new Error(L('请只填 Tripo Studio 的 ory_kratos_session 值', 'Paste only the ory_kratos_session value from Tripo Studio'))
  }
  return { region, session }
}

interface TripoReply {
  ok?: boolean
  code?: unknown
  data?: { jwt?: unknown } & TripoReply
  error?: { code?: unknown }
  status?: { checkedToday?: unknown }
  result?: unknown
  rewardCredits?: unknown
}

// 不把上游响应、请求头或底层异常写进签到结果，避免登录凭据出现在日志和页面里。
async function post(url: string, headers: Record<string, string>, body?: string): Promise<TripoReply> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST', headers: { accept: 'application/json', ...headers }, body,
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new Error(L('Tripo AI 请求超时或网络异常', 'Tripo AI network error or timeout'))
  }
  const json = await res.json().catch(() => null) as TripoReply | null
  const reply = checkedReply(json, res)
  // 只有 App RPC 解开 data，Studio 登录仍需读取 data.jwt。
  return headers['X-Micro-Method'] && reply.data ? checkedReply(reply.data, res) : reply
}

function checkedReply(json: TripoReply | null, res: Response): TripoReply {
  // 微服务的成功回包也可能带 error.code = 0。两层状态码中任一非零都要处理。
  const isZero = (v: unknown) => v === 0 || v === '0'
  const failure = [json?.error?.code, json?.code].find((v) => v != null && !isZero(v))
  const code = typeof failure === 'number' || typeof failure === 'string' ? String(failure) : ''
  if (res.status === 401 || res.status === 403 || ['401', '403', '16', '1002', 'AUTH_SESSION_EXPIRED'].includes(code)) {
    throw new Error(L('Tripo AI 登录已过期或站点不匹配', 'Tripo AI sign-in expired or the site does not match'))
  }
  if (!res.ok || !json || (json.error && !isZero(json.error.code)) || json.ok === false || failure !== undefined) {
    const detail = /^\d{1,6}$/.test(code) ? `HTTP ${res.status}, code ${code}` : `HTTP ${res.status}`
    throw new Error(L(`Tripo AI 请求失败（${detail}）`, `Tripo AI request failed (${detail})`))
  }
  return json
}

async function sessionToken({ region, session }: TripoAccount): Promise<string> {
  const { auth, studio } = REGIONS[region]
  const r = await post(`${auth}/identity/session/refresh`, {
    origin: studio, cookie: `ory_kratos_session=${session}`,
    'X-Client-ID': 'studio-web', 'X-Platform': 'web', 'X-Business': 'tripo',
    'X-App-Version': 'dev', 'X-SDK-Version': 'auth-web/4.1.12',
  })
  const token = r.data?.jwt
  if (r.ok !== true || typeof token !== 'string' || !token.trim()) {
    throw new Error(L('Tripo Studio 未返回登录令牌', 'Tripo Studio did not return a sign-in token'))
  }
  return token
}

export async function tripoCheckin(fields: Record<string, unknown>): ReturnType<Checker['run']> {
  const account = tripoCredentials(fields)
  const token = await sessionToken(account)
  const call = (method: 'GetCheckinStatus' | 'Checkin') => post(`${REGIONS[account.region].api}/ms/app/api`, {
    'Content-Type': 'application/json', 'X-Auth-Token': token, 'X-App-Name': 'tripo',
    'X-Time-Zone': 'Asia/Shanghai', 'X-Micro-Method': `/tripo.app.api.bff.CheckinService/${method}`,
  }, '{}')

  const { status } = await call('GetCheckinStatus')
  if (status?.checkedToday === true) return { state: 'already' }
  // Protobuf JSON 可以省略默认值 false。在没有合法状态对象时不发领取请求。
  if (!status || typeof status !== 'object' || Array.isArray(status) ||
      (status.checkedToday !== undefined && status.checkedToday !== false)) {
    throw new Error(L('Tripo AI 未返回有效的签到状态', 'Tripo AI returned an invalid check-in status'))
  }

  const claim = await call('Checkin')
  if (claim.result === 'CHECKIN_RESULT_ALREADY_CHECKED') return { state: 'already' }
  if (claim.result === 'CHECKIN_RESULT_MONTH_LIMIT_REACHED') {
    return { state: 'none', message: L('Tripo AI 本月签到奖励已达上限', 'Tripo AI monthly check-in limit reached') }
  }
  if (claim.result !== 'CHECKIN_RESULT_GRANTED' || (claim.status !== undefined && claim.status?.checkedToday !== true)) {
    throw new Error(L('Tripo AI 未确认签到奖励到账', 'Tripo AI did not confirm the check-in reward'))
  }
  // rewardCredits 在 App 中是数字字符串。连签奖励、活动调整都以当次回执为准。
  const amount = claim.rewardCredits
  const credit = typeof amount === 'string' || typeof amount === 'number' ? Number(amount) : 0
  return { state: 'signed', ...(Number.isFinite(credit) && credit > 0 ? { credit } : {}) }
}
