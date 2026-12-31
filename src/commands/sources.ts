// commands/sources.ts — 来源开关与登录（CLI 版；dsh 插件页调同一套守护进程接口）
//   dsh-model sources
//   dsh-model source enable|disable|logout <来源> [--accept-risk]
//   dsh-model stats

import { createInterface } from 'node:readline'
import type { Ctx } from '../context.js'
import { control } from '../daemon/client.js'
import type { LoginSession, SourceState } from '../daemon/core.js'
import type { StatsSnapshot, WindowStats } from '../daemon/stats.js'
import { DshModelError } from '../errors.js'
import { L } from '../i18n.js'
import { bold, dim, green, info, isJsonMode, ok, printJson, red, table, warn, yellow } from '../util/output.js'
import { canPrompt } from '../util/prompt.js'

/** "2 小时 13 分后重置" */
function untilText(iso: string | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso) - Date.now()
  if (!(ms > 0)) return L('即将重置', 'resetting')
  const m = Math.round(ms / 60000)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const mm = m % 60
  const t = d ? L(`${d} 天 ${h} 小时`, `${d}d ${h}h`) : h ? L(`${h} 小时 ${mm} 分`, `${h}h ${mm}m`) : L(`${mm} 分`, `${mm}m`)
  return L(`${t}后重置`, `resets in ${t}`)
}

function bar(pct: number): string {
  const n = Math.max(0, Math.min(10, Math.round(pct / 10)))
  const s = '█'.repeat(n) + '░'.repeat(10 - n)
  return pct >= 90 ? red(s) : pct >= 70 ? yellow(s) : green(s)
}

/** 每个来源的用量行（设计 §14.6） */
export function usageLines(s: SourceState): string[] {
  const u = s.usage
  if (!u) return []
  if (u.noAccess) return [yellow(L(`    当前账号没有可用订阅（调用会被拒绝、不扣费），模型已在 dsh 中隐藏${s.subscribeUrl ? `；开通：${s.subscribeUrl}` : ''}`, `    No usable subscription on this account (calls refused, no charge); its models are hidden in dsh${s.subscribeUrl ? `; subscribe: ${s.subscribeUrl}` : ''}`))]
  if (u.unsupported) return [dim(L('    已实测可以调用；用量暂不支持查询', '    tested OK; usage not available yet'))]
  const out: string[] = []
  for (const w of u.windows) {
    const pct = w.usedPercent
    const amount = w.used !== undefined && w.limit !== undefined ? `  ${w.used}/${w.limit}` : ''
    out.push(`    ${w.label.padEnd(8)} ${pct !== undefined ? `${bar(pct)} ${Math.round(pct)}%` : ''}${amount}  ${dim(untilText(w.resetAt))}`)
  }
  if (u.credits) {
    const c = u.credits
    out.push(`    ${L('积分', 'credits')}     ${c.unlimited ? L('不限量', 'unlimited') : L(`剩余 ${c.remaining.toLocaleString()}${c.total ? ` / ${c.total.toLocaleString()}` : ''}`, `${c.remaining.toLocaleString()} left${c.total ? ` of ${c.total.toLocaleString()}` : ''}`)}`)
  }
  if (u.plan) out.unshift(dim(`    ${L('套餐', 'plan')}：${u.plan}`))
  if (u.error) out.push(yellow(L(`    用量暂不可用：${u.error}`, `    usage unavailable: ${u.error}`)))
  return out
}

export function pricingTag(s: SourceState): string {
  const t = s.pricing?.tier
  return t === 'free' ? green(L('免费', 'free')) : t === 'limited' ? yellow(L('免费·额度少', 'free·limited')) : t === 'paid' ? red(L('需付费', 'paid')) : '-'
}

export async function sources(ctx: Ctx, opts: { all?: boolean } = {}): Promise<number> {
  // 高风险来源（Claude、Antigravity）默认不列出；已登录的照常显示，方便退出登录
  const list = (await control<SourceState[]>(ctx, 'GET', '/sources?refresh=1')).filter((s) => opts.all || !s.risky || s.loggedIn)
  if (isJsonMode()) {
    printJson(list)
    return 0
  }
  info(
    table([
      [L('开关', 'On'), L('来源', 'Source'), L('费用', 'Cost'), L('状态', 'State'), L('账号', 'Account'), L('模型', 'Models')],
      ...list.map((s) => [
        s.enabled ? green('●') : dim('○'),
        s.id,
        pricingTag(s),
        s.loggedIn ? (s.usage?.noAccess ? yellow(L('已登录·无订阅', 'signed in · no plan')) : s.enabled ? green(L('已接入', 'connected')) : yellow(L('已登录·关闭', 'signed in · off'))) : dim(s.kind === 'local' ? L('未运行', 'not running') : L('未登录', 'signed out')),
        s.account ?? (s.detail ? dim(s.detail.slice(0, 40)) : '-'),
        s.models ? String(s.models) : '-',
      ]),
    ]),
  )
  const unpaid = list.filter((s) => !s.loggedIn && s.pricing)
  if (unpaid.length) {
    info(bold(L('\n费用说明', '\nCost')))
    for (const s of unpaid) info(`  ${s.id.padEnd(13)}${L(s.pricing.zh, s.pricing.en)}${s.subscribeUrl ? dim(`  ${s.subscribeUrl}`) : ''}`)
  }
  const withUsage = list.filter((s) => s.usage)
  if (withUsage.length) {
    info(bold(L('\n订阅用量', '\nSubscription usage')))
    for (const s of withUsage) {
      info(`  ${s.label}${s.account ? dim(`  ${s.account}`) : ''}`)
      for (const line of usageLines(s)) info(line)
    }
  }
  info(dim(L('\n打开：dsh-model source enable <来源>   关闭：dsh-model source disable <来源>   高风险来源（Claude、Antigravity）：dsh-model sources --all', '\nTurn on: dsh-model source enable <source>   off: dsh-model source disable <source>   High-risk sources (Claude, Antigravity): dsh-model sources --all')))
  return 0
}

export async function source(ctx: Ctx, sub: string | undefined, id: string | undefined, opts: { acceptRisk?: boolean; base?: string }): Promise<number> {
  if (!sub || !id || !['enable', 'disable', 'logout', 'on', 'off', 'base'].includes(sub)) {
    throw new DshModelError('usage', L('用法：dsh-model source enable|disable|logout <来源>，或 source base ollama|lmstudio <地址|default>', 'Usage: dsh-model source enable|disable|logout <source>, or source base ollama|lmstudio <address|default>'))
  }
  if (sub === 'base') {
    // 本机模型服务改地址（§14.51）：default / 不写 = 恢复本机
    const raw = opts.base && opts.base !== 'default' ? opts.base : null
    const s = (await control(ctx, 'POST', `/sources/${id}/base`, { base: raw })) as { label: string; base?: string; loggedIn: boolean; models: number; detail?: string }
    ok(L(`${s.label} 的地址：${s.base}`, `${s.label} address: ${s.base}`))
    if (s.loggedIn) ok(L(`连上了，${s.models} 个模型`, `Connected, ${s.models} models`))
    else warn(s.detail ?? L('还没连上', 'Not reachable yet'))
    return 0
  }
  if (sub === 'disable' || sub === 'off') {
    await control(ctx, 'POST', `/sources/${id}/disable`)
    ok(L(`${id} 已关闭（登录保留）`, `${id} turned off (sign-in kept)`))
    return 0
  }
  if (sub === 'logout') {
    await control(ctx, 'POST', `/sources/${id}/logout`)
    ok(L(`${id} 已退出登录`, `${id} signed out`))
    return 0
  }
  return enableInteractive(ctx, id, opts)
}

/** 打开一个来源；需要登录就在终端里完成（打印链接 / 码，回调式等你贴回地址） */
export async function enableInteractive(ctx: Ctx, id: string, opts: { acceptRisk?: boolean } = {}): Promise<number> {
  const r = await control<{ enabled: boolean; login?: LoginSession; riskNotice?: string }>(ctx, 'POST', `/sources/${id}/enable`, { acceptRisk: Boolean(opts.acceptRisk) })
  if (r.riskNotice) {
    info(r.riskNotice)
    return 2
  }
  if (r.enabled) {
    ok(L(`${id} 已接入`, `${id} connected`))
    return 0
  }
  if (!r.login) throw new DshModelError('enable_failed', L(`${id} 没能打开`, `Could not turn on ${id}`))
  return runLogin(ctx, id, r.login)
}

async function runLogin(ctx: Ctx, id: string, s: LoginSession): Promise<number> {
  info('')
  info(bold(L('在任意设备的浏览器里打开下面的链接并授权：', 'Open this link in a browser on any device and approve:')))
  info(`\n  ${s.url}\n`)
  if (s.userCode) info(L(`  授权页要求输入的码：${bold(s.userCode)}\n`, `  Code to enter on that page: ${bold(s.userCode)}\n`))
  let rl: ReturnType<typeof createInterface> | undefined
  if (s.needsPaste) {
    info(L('授权后浏览器会跳到一个打不开的 localhost 地址——把地址栏里的完整地址粘贴到这里，回车。', 'After approving, the browser lands on a localhost address that will not load — paste that full address here and press Enter.'))
    if (canPrompt()) {
      rl = createInterface({ input: process.stdin, output: process.stdout })
      rl.question(L('跳转地址：', 'Redirected address: '), (answer) => {
        const url = answer.trim()
        if (url) {
          void control(ctx, 'POST', `/login/${s.id}/callback`, { redirectUrl: url }).catch((e: unknown) => warn(String((e as Error).message)))
        }
      })
    }
  } else {
    info(L('等待授权中（Ctrl+C 取消）…', 'Waiting for approval (Ctrl+C to cancel)…'))
  }
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000))
      const st = await control<LoginSession>(ctx, 'GET', `/login/${s.id}`)
      if (st.status === 'ok') {
        ok(L(`${id} 已登录并接入`, `${id} signed in and connected`))
        return 0
      }
      if (st.status === 'error' || st.status === 'cancelled') {
        warn(L(`登录没有完成：${st.error ?? st.status}`, `Login did not complete: ${st.error ?? st.status}`))
        return 1
      }
    }
  } finally {
    rl?.close()
  }
}

const pct = (w: WindowStats) => (w.successRate == null ? '-' : `${Math.round(w.successRate * 100)}%`)
const ms = (w: WindowStats) => (w.avgLatencyMs == null ? '-' : w.avgLatencyMs >= 1000 ? `${(w.avgLatencyMs / 1000).toFixed(1)}s` : `${w.avgLatencyMs}ms`)
const tps = (w: WindowStats) => (w.tokensPerSec == null ? '-' : `${w.tokensPerSec}`)
const rate = (w: WindowStats) => {
  const p = w.successRate
  const s = pct(w)
  return p == null ? s : p >= 0.98 ? green(s) : p >= 0.9 ? yellow(s) : red(s)
}

export async function stats(ctx: Ctx): Promise<number> {
  const snap = await control<StatsSnapshot>(ctx, 'GET', '/stats')
  if (isJsonMode()) {
    printJson(snap)
    return 0
  }
  const rows = (title: string, m: Record<string, { h1: WindowStats; d1: WindowStats }>) => {
    const entries = Object.entries(m).sort((a, b) => b[1].d1.requests - a[1].d1.requests)
    if (!entries.length) return
    info(bold(`\n${title}`))
    info(
      table([
        ['', L('请求(1h/24h)', 'Req (1h/24h)'), L('成功率', 'Success'), L('平均延迟', 'Avg latency'), 'tokens/s', L('最近失败', 'Last failure')],
        ...entries.map(([k, v]) => [k, `${v.h1.requests}/${v.d1.requests}`, rate(v.d1), ms(v.d1), tps(v.d1), v.d1.lastFailureAt ? v.d1.lastFailureAt.slice(5, 16).replace('T', ' ') : '-']),
      ]),
    )
  }
  rows(L('按 key', 'By key'), snap.byKey)
  rows(L('按来源', 'By source'), snap.bySource)
  rows(L('按模型', 'By model'), snap.byModel)
  if (!Object.keys(snap.byKey).length) info(dim(L('还没有请求记录', 'No requests recorded yet')))
  return 0
}

/** dsh-model failures：最近 24 小时失败的请求和建议 */
export async function failures(ctx: Ctx): Promise<number> {
  const list = await control<import('../daemon/failures.js').Failure[]>(ctx, 'GET', '/failures')
  if (isJsonMode()) {
    printJson(list)
    return 0
  }
  if (!list.length) {
    ok(L('最近 24 小时没有失败的请求', 'No failed requests in the last 24 hours'))
    return 0
  }
  for (const f of list) {
    info(`${dim(f.at.replace('T', ' ').slice(0, 19))}  ${bold(f.model || '-')}  HTTP ${f.status}`)
    info(`  ${f.kind === 'rate' || f.kind === 'upstream' ? yellow(f.advice) : red(f.advice)}`)
    if (f.message) info(dim(`  ${f.message}`))
  }
  return 0
}

/** dsh-model checkin：现在签到一次（WorkBuddy 国内版、Qoder），显示每家的结果 */
export async function checkin(ctx: Ctx): Promise<number> {
  const st = await control<{ auto: boolean; date: string; results: { id: string; label: string; state: string; credit?: number; message?: string; advice?: string }[]; available: { label: string }[] }>(ctx, 'POST', '/checkin', {}, 120_000)
  if (isJsonMode()) {
    printJson(st)
    return 0
  }
  if (!st.available.length) {
    warn(L('没有能签到的：登录 WorkBuddy 国内版，或在 dsh 管理页的签到卡片里添加 Qoder', 'Nothing to check in: sign in to WorkBuddy (China), or add Qoder in the check-in card of the dsh page'))
    return 1
  }
  let failed = 0
  for (const r of st.results) {
    if (r.state === 'failed') {
      failed++
      warn(`${r.label}：${L('失败', 'failed')}：${r.message ?? ''}${r.advice ? ` — ${r.advice}` : ''}`)
    } else if (r.state === 'waiting') info(`${r.label}：${L(`活动北京时间 ${r.message} 开放，到点自动签`, `opens at ${r.message} Beijing time; checked in automatically then`)}`)
    else if (r.state === 'none') info(`${r.label}：${r.message || L('今天没有签到活动', 'No check-in available today')}`)
    else ok(`${r.label}：${r.state === 'signed' ? L(`签到成功${r.credit ? ` +${r.credit} 积分` : ''}`, `checked in${r.credit ? ` +${r.credit} credits` : ''}`) : L('今天已签过', 'already checked in today')}`)
  }
  info(dim(L(`自动签到：${st.auto ? '开' : '关'}（北京时间 ${st.date}）`, `Auto check-in: ${st.auto ? 'on' : 'off'} (Beijing date ${st.date})`)))
  return failed ? 1 : 0
}
