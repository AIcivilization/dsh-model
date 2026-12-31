// checkin/index.ts — 每日签到（设计 §14.15）：WorkBuddy 国内版、Qoder、Trae、豆包；每家可以有几个账号（§14.19，checkin/accounts.ts）
//
// 「今天」按北京时间算：这几家都在北京时间零点换天（VPS 的系统时间是 UTC）。
// 自动签到默认打开：守护进程每 15 分钟看一眼，过了当天随机的几分钟后签一次；失败的隔一小时再试；错过了下次开机补。
// 结果存 <home>/checkin.json：开关、当天日期、每家的结果。

import { join } from 'node:path'
import { L } from '../i18n.js'
import { readJson, writeJson, type Owner } from '../util/fs.js'

/** workbuddy / qoder / trae，多账号时是 <家>:<账号>（checkin/accounts.ts） */
export type CheckinId = string

export interface CheckinItem {
  id: CheckinId
  label: string
  /**
   * waiting：这家的每日活动还没开放（见 CHECKIN_WINDOWS），到点自动签，不算失败
   * none：这个账号现在没有签到活动（豆包把「每日签到」从任务面板拿掉了，§14.48），当天不再试，不算失败
   */
  state: 'signed' | 'already' | 'failed' | 'waiting' | 'none'
  /** 这次签到送的积分 */
  credit?: number
  message?: string
  at: string
}

export interface CheckinFile {
  /** 自动签到：没设置过就是打开 */
  auto?: boolean
  /** results 属于哪一天（北京时间 YYYY-MM-DD） */
  date?: string
  results: CheckinItem[]
  /**
   * 不再签的账号（§14.60）：本机自动读到、卡片里没有「删除」的那些（Trae 账号、本机 App 的登录）。
   * key 不随排序变：Trae 是 trae:<账号 id 或来源>，本机 App 是它的 id。label 留着给「恢复」那一行显示。
   */
  ignored?: { key: string; label: string }[]
  /** 当天自动签到的随机延后分钟数（避开整点、免得所有人同一刻请求） */
  jitter?: { date: string; minutes: number }
}

/**
 * 登录过期时怎么重新登录（签到卡片里失败项旁边的按钮，设计 §14.60）：
 * app：打开本机的这个 App 重新登录（Trae 桌面版等，凭据从 App 里读）；cli：在终端运行这条命令；
 * 其余的是签到卡片里已有的添加对话框（重新添加会换成新的登录）。
 */
export type CheckinRelogin =
  | { action: 'app'; app: string; openable?: boolean }
  | { action: 'cli'; command: string; from?: string }
  | { action: 'workbuddy'; region?: 'cn' | 'intl' }
  | { action: 'lobsterai' | 'minimax' | 'codearts' | 'officeace' | 'doubao' | 'qoder' | 'source' }
  | { action: 'manual'; kind: string; accountId?: string }

/** 一家能签到的产品 */
export interface Checker {
  id: CheckinId
  label: string
  relogin?: CheckinRelogin
  /** 不管什么失败都给「重新登录」（如 MiniMax：失败可能是账号没有签到资格，换号重新登录才能解决） */
  reloginOnFailure?: boolean
  /** 能「不再签这个账号」时的 key（见 CheckinFile.ignored）；有自己的「删除」的账号没有 */
  ignoreKey?: string
  run(): Promise<{ state: 'signed' | 'already' | 'none'; credit?: number; message?: string }>
}

export const checkinPath = (home: string) => join(home, 'checkin.json')

/**
 * 各家每日签到活动的开放时刻（北京时间，开放后 1 分钟，单位：当天第几分钟）。设计 §14.33。
 * 开放前去签只会拿到「现在没有可领取的活动」：以前记成失败、每小时重试、页面一上午红字。
 * 只登记实测过的：Qoder（国内版、国际版）每天 10:00 开放。
 */
export const CHECKIN_WINDOWS: Record<string, number> = {
  qoder: 10 * 60 + 1,
}

/** 这个签到项（qoder / qoder:2 …）的开放时刻；没有就是 0 点 */
export const windowOf = (id: CheckinId): number => CHECKIN_WINDOWS[id.split(':')[0]!] ?? 0

/** 当天第几分钟 → "10:01" */
export const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** 北京时间的日期与时刻 */
export function beijingNow(now = new Date()): { date: string; minutes: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]))
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) }
}

export async function loadCheckin(home: string): Promise<CheckinFile> {
  return (await readJson<CheckinFile>(checkinPath(home))) ?? { results: [] }
}

/** 今天的结果（换天了就是空的） */
export function todayResults(file: CheckinFile, now = new Date()): CheckinItem[] {
  return file.date === beijingNow(now).date ? file.results : []
}

/** 这条失败是不是登录过期 / 失效 */
export const isAuthFailure = (message: string): boolean => /无效|失效|过期|到期|401|403|unauthor|expired|not able to authenticate|code 1001/i.test(message)

/** 这次失败要不要给「重新登录」：登录过期才给；登记了 reloginOnFailure 的（MiniMax）任何失败都给 */
export const shouldOfferRelogin = (message: string, checker?: Pick<Checker, 'relogin' | 'reloginOnFailure'>): boolean =>
  Boolean(checker?.relogin && (isAuthFailure(message) || checker.reloginOnFailure))

/** 失败原因 → 该怎么办（relogin：这个账号怎么重新登录，Trae 据此说出是哪个 App） */
export function checkinAdvice(itemId: CheckinId, message: string, relogin?: CheckinRelogin): string {
  const id = itemId.split(':')[0]
  if (isAuthFailure(message)) {
    if (id === 'trae' && relogin?.action === 'app') {
      const open = relogin.openable === false ? L(`打开「${relogin.app}」`, `Open "${relogin.app}"`) : L(`点「打开 ${relogin.app} 重新登录」`, `Click "Open ${relogin.app} to sign in"`)
      return L(`Trae 登录过期：这个账号是从本机「${relogin.app}」读到的。${open}，在里面重新登录（换成你现在用的账号也行，旧的就不再签了），再点「重新签到」`, `Trae sign-in expired: this account was read from "${relogin.app}" on this computer. ${open}, sign in there again (or with the account you use now; the old one then drops out), then click "Check in again"`)
    }
    if (id === 'trae' && relogin?.action === 'cli') {
      const from = relogin.from ?? 'Trae CLI'
      return L(`Trae 登录过期：这个账号是从本机 ${from} 读到的。在终端运行一次 ${relogin.command}，按提示重新登录（换成你现在用的账号也行，旧的就不再签了），再点「重新签到」`, `Trae sign-in expired: this account was read from ${from} on this computer. Run ${relogin.command} once in a terminal and sign in when asked (or with the account you use now; the old one then drops out), then click "Check in again"`)
    }
    if (id === 'doubao') return L('豆包登录过期：在豆包电脑版或浏览器里重新登录，再点签到卡片里的「+ 添加豆包 → 从本机自动读取」（会换成新的登录）', 'Doubao sign-in expired: sign in again in the Doubao app or a browser, then use "+ Add Doubao → Read from this computer" in the check-in card (it replaces the old sign-in)')
    if (id === 'trae') return L('Trae 登录过期：打开 Trae 重新登录一次；用的是 Trae CLI 的话，运行一次 trae-cli（它会自己续期）', 'Trae sign-in expired: open Trae and sign in again; with the Trae CLI, run trae-cli once (it renews the sign-in itself)')
    if (id === 'officeace') return L('OfficeAce（华为云）登录过期：在签到卡片里删掉它，再添加一次重新登录', 'The OfficeAce (Huawei Cloud) sign-in expired: remove it in the check-in card and add it again')
    if (id === 'lobsterai') return L('LobsterAI 登录过期：在签到卡片里点「重新登录」在浏览器里授权一次（本机装了桌面端的话，在桌面端重新登录后下次签到会自动用上）；也可以删掉旧的再手动填令牌', 'LobsterAI sign-in expired: click "Sign in again" in the check-in card to authorise in a browser (if the desktop app is installed here, signing in there works for the next check-in too); or remove the old account and paste a token')
    if (id === 'teleagent') return L('TeleAgent 的登录失效（网页上退出登录、或过期了）：点「重新登录」，在浏览器里重新登录 agent.teleai.com.cn，复制新的 x-token 填进去（只有一个账号时会替换掉旧的），再点「重新签到」', 'The TeleAgent sign-in expired (signed out on the web, or it timed out): click "Sign in again", sign in at agent.teleai.com.cn again, copy the new x-token and paste it (with a single account the old one is replaced), then click "Check in again"')
    if (id === 'codearts') return L('华为 CodeArts 登录过期：点「重新登录」在浏览器里重新授权一次（也可以手动填新的 AK/SK），再点「重新签到」', 'Huawei CodeArts sign-in expired: click "Sign in again" to authorise again in the browser (or paste new AK/SK), then click "Check in again"')
    if (id === 'xiaohuanxiong') return L('商汤小浣熊的登录失效（在别处退出登录、或太久没用）：点「重新登录」，在浏览器里重新登录 xiaohuanxiong.com，复制新的 xhx_token（30 天有效）填进去（只有一个账号时会替换掉旧的），再点「重新签到」', 'The SenseTime Raccoon sign-in expired (signed out elsewhere, or past its 30 days): click "Sign in again", sign in at xiaohuanxiong.com again, copy the new xhx_token (valid 30 days) and paste it (with a single account the old one is replaced), then click "Check in again"')
    if (id === 'minimax') return L('MiniMax Code 登录过期：点「重新登录」，在浏览器里用设备码登录一次（新的登录也会写回 MiniMax Code），登好了点「重新签到」', 'MiniMax Code sign-in expired: click "Sign in again" and sign in with a device code in the browser (the new sign-in is also saved back to MiniMax Code), then click "Check in again"')
    if (id === 'lingxi' || id === 'dumate' || id === 'astudio') {
      const app = { lingxi: L('WPS 灵犀', 'WPS Lingxi'), dumate: 'DuMate', astudio: 'AStudio' }[id]
      const open = relogin?.action === 'app' && relogin.openable === false ? L(`打开「${relogin.app}」`, `Open "${relogin.app}"`) : L(`点「打开 ${app} 重新登录」`, `Click "Open ${app} to sign in"`)
      return L(`${app} 登录过期：${open}，在里面重新登录一次（下次签到会自动用上），再点「重新签到」`, `${app} sign-in expired: ${open} and sign in there again (the next check-in picks it up), then click "Check in again"`)
    }
    if (id === 'qoder') return L('Qoder 个人访问令牌失效：在签到卡片里删掉它再添加一个新的', 'The Qoder access token no longer works: remove it in the check-in card and add a new one')
    if (id === 'tripo') return L('请确认 Tripo Studio 站点与账号匹配，重新登录后点「重新登录」填入新的 ory_kratos_session 值。', 'Check the Tripo Studio site, sign in there again, then click "Sign in again" to paste the new ory_kratos_session value.')
    if (relogin?.action === 'manual') return L('登录过期：点「重新登录」填一份新的凭据，再点「重新签到」', 'Sign-in expired: click "Sign in again" and paste new credentials, then click "Check in again"')
    if (id === 'workbuddy-ai') {
      return itemId.includes(':')
        ? L('这个 WorkBuddy 国际版签到账号的登录过期：点「重新登录」重新授权一次，再点「重新签到」', 'This WorkBuddy International check-in account has expired: click "Sign in again" to authorise it again, then click "Check in again"')
        : L('WorkBuddy 国际版登录过期：点「重新登录」重新授权一次（和来源里登录一样），再点「重新签到」', 'WorkBuddy International sign-in expired: click "Sign in again" to authorise it again (same as under Sources), then click "Check in again"')
    }
    return itemId.includes(':') ? L('这个 WorkBuddy 国内版签到账号的登录过期：点「重新登录」重新授权一次，再点「重新签到」', 'This WorkBuddy (China) check-in account has expired: click "Sign in again" to authorise it again, then click "Check in again"') : L('WorkBuddy 国内版登录过期：点「重新登录」重新授权一次（和来源里登录一样），再点「重新签到」', 'WorkBuddy (China) sign-in expired: click "Sign in again" to authorise it again (same as under Sources), then click "Check in again"')
  }
  if (/timeout|timed out|fetch failed|network|ECONN/i.test(message)) return L('网络不通：稍后会自动再试', 'Network problem: it will retry automatically')
  // MiniMax 的「Daily check-in Credits are currently unavailable for this account」不是登录过期，
  // 但多半是这个账号没有签到资格或本机登录的号不对：换一个号重新登录通常能解决
  if (id === 'minimax' && relogin?.action === 'minimax') {
    return L('MiniMax Code 没领到今天的积分：可能这个账号没有每日签到资格，或本机登录的账号不对。点「重新登录」换一个账号或重新授权一次（新的登录会写回 MiniMax Code），再点「重新签到」', 'MiniMax Code did not claim today\'s credits: this account may not be eligible for daily check-in, or the wrong account is signed in here. Click "Sign in again" to switch accounts or authorise again (the new sign-in is saved back to MiniMax Code), then click "Check in again"')
  }
  return L('稍后会自动再试', 'It will retry automatically')
}

/**
 * 签到。force：今天已经成功的也再问一遍（一键签到时用；各家都是幂等的，重复签只会返回"已签到"）。
 * 返回今天的全部结果。
 */
export async function runCheckin(home: string, checkers: Checker[], opts: { force?: boolean; owner?: Owner; now?: Date } = {}): Promise<CheckinItem[]> {
  const file = await loadCheckin(home)
  const { date, minutes } = beijingNow(opts.now)
  const results = new Map(todayResults(file, opts.now).map((r) => [r.id, r]))
  for (const c of checkers) {
    const prev = results.get(c.id)
    if (!opts.force && prev && prev.state !== 'failed' && prev.state !== 'waiting') continue
    const at = (opts.now ?? new Date()).toISOString()
    // 活动还没开放：不去请求（请求了也只会被记成失败），记「等开放」，到点由自动签到补上
    const win = windowOf(c.id)
    if (minutes < win) {
      if (!prev || prev.state === 'failed' || prev.state === 'waiting') results.set(c.id, { id: c.id, label: c.label, state: 'waiting', message: hhmm(win), at })
      continue
    }
    try {
      const r = await c.run()
      results.set(c.id, { id: c.id, label: c.label, state: r.state, ...(r.credit !== undefined ? { credit: r.credit } : {}), ...(r.message ? { message: r.message.slice(0, 200) } : {}), at })
    } catch (error) {
      const message = String((error as Error).message ?? error).slice(0, 200)
      results.set(c.id, { id: c.id, label: c.label, state: 'failed', message, at })
    }
  }
  // 签到要一阵子，这期间用户可能开关了自动签到、或定了今天的随机延后：以最新的文件为底，只换结果（§14.49）
  const latest = await loadCheckin(home)
  const next: CheckinFile = { ...latest, date, results: [...results.values()] }
  await writeJson(checkinPath(home), next, { owner: opts.owner })
  return next.results
}

/** 现在该不该自动签：打开了、过了今天的随机延后、有没签上的（失败的隔一小时再试） */
export function autoDue(file: CheckinFile, checkers: Checker[], now = new Date()): boolean {
  if (file.auto === false || !checkers.length) return false
  const { date, minutes } = beijingNow(now)
  const jitter = file.jitter?.date === date ? file.jitter.minutes : 0
  if (minutes < jitter) return false
  const today = new Map(todayResults(file, now).map((r) => [r.id, r]))
  return checkers.some((c) => {
    const r = today.get(c.id)
    // 还没到这家的开放时刻：不急（没有结果时也先签别家，这家会被记成「等开放」）
    if (minutes < windowOf(c.id)) return !r
    if (!r || r.state === 'waiting') return true
    return r.state === 'failed' && now.getTime() - Date.parse(r.at) > 60 * 60 * 1000
  })
}

/** 今天的随机延后（5–55 分钟），一天定一次 */
export async function ensureJitter(home: string, owner?: Owner): Promise<CheckinFile> {
  const file = await loadCheckin(home)
  const { date } = beijingNow()
  if (file.jitter?.date === date) return file
  const next = { ...file, jitter: { date, minutes: 5 + Math.floor(Math.random() * 50) } }
  await writeJson(checkinPath(home), next, { owner })
  return next
}

export async function setAuto(home: string, on: boolean, owner?: Owner): Promise<void> {
  const file = await loadCheckin(home)
  await writeJson(checkinPath(home), { ...file, auto: on }, { owner })
}

/** 不再签 / 恢复一个本机读到的账号（§14.60） */
export async function setIgnored(home: string, entry: { key: string; label: string }, ignore: boolean, owner?: Owner): Promise<void> {
  const file = await loadCheckin(home)
  const rest = (file.ignored ?? []).filter((x) => x.key !== entry.key)
  await writeJson(checkinPath(home), { ...file, ignored: ignore ? [...rest, entry] : rest }, { owner })
}

/** 今天已经签上（成功或已签过）的家：qoder:2 → qoder。免费池用它判断「要签到才有」的额度（§14.38） */
export async function checkedInKinds(home: string, now = new Date()): Promise<string[]> {
  const file = await loadCheckin(home)
  return [...new Set(todayResults(file, now).filter((r) => r.state === 'signed' || r.state === 'already').map((r) => r.id.split(':')[0]!))]
}
