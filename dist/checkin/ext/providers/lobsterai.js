// checkin/ext/providers/lobsterai.js — 有道 LobsterAI 每日签到（每日积分礼，每天 100 积分）
//
// 拷自 dsh-checkin-all 的 lib/providers/lobsterai.js（同作者，MIT）；dsh-model 改动：
//   - 不从后台进程自动打开浏览器（链接交给管理页去开，同 WorkBuddy / OfficeAce / CodeArts）
//   - 手动填的令牌也从 JWT 里读 userId / yid（dsh-model 的手动凭据表单只有两个字段）
//   - 日志前缀 dsh-model checkin；凭据仍存在 dsh-model 自己的 secrets.json 的 checkin.manual 下
//
// 接口来自开源桌面端 netease-youdao/LobsterAI（src/main/libs/activity/activityClient.ts、
// src/main/ipcHandlers/activity/handlers.ts、src/main/main.ts）：
//
//   GET  /api/client-activities/slot?placement=desktop_sidebar&clientVersion=<版本>&containerApiVersion=2&platform=darwin
//        → { slotState: 'available', activity: { activityCode, configRevision, ... } }
//   GET  /api/client-activities/<activityCode>/context?configRevision=<n>
//        → { lifecycleState, authenticated, state: { claimedToday, completed, rewardCredits,
//            claimedDays, claimedCredits, timezone, ... }, actions: ['check_in'], serverTime }
//   POST /api/client-activities/<activityCode>/actions/check_in
//        body: { configRevision, idempotencyKey, payload: {} }
//        → { replayed, result: { creditsGranted, claimedAt, expiresAt, ... }, context }
//
// 服务端：https://lobsterai-server.youdao.com（桌面端正式环境）
// 认证：Authorization: Bearer <accessToken>；accessToken 30 天、refreshToken 180 天（JWT），
//       过期用 POST /api/auth/refresh { refreshToken } 换新。
//
// 凭据来源（两路，都支持多账号）：
//   1. 本机 LobsterAI 桌面端已登录的账号：只读它的 SQLite 库
//      （macOS ~/Library/Application Support/LobsterAI/lobsterai.sqlite，Windows %APPDATA%\LobsterAI\…，
//        Linux ~/.config/LobsterAI/…）里 kv 表的 auth_tokens / auth_user
//   2. 面板/CLI 添加的账号：secrets.json → manual.lobsterai.accounts[]（浏览器登录或手动粘贴）
//      manual.lobsterai.localRefreshed 存本机账号续期后的令牌，下次优先用新的
//
// 「今天」按北京时间算（活动时区 Asia/Shanghai）。
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { addAccount, editManual, getManual, listAccounts, patchAccount } from '../checkin-secrets.js';
import { OUTCOME, isReadOnly, mergeAccountResults } from './base.js';
import { CHECKIN_TZ, beijingDayKey } from '../tz.js';
import { LOBSTERAI_BASE, LOGIN_TIMEOUT_MS, LobsteraiError, exchangeAuthCode, newIdempotencyKey, parseCallbackInput, refreshAccessToken, startLoginCallback, } from './lobsterai-login.js';
const execFileAsync = promisify(execFile);
const TIMEOUT_MS = 20_000;
const DEFAULT_CLIENT_VERSION = '2026.12.17';
export const LOBSTERAI_TZ = CHECKIN_TZ;
export { LobsteraiError };
/** 本机 LobsterAI 的数据目录 */
export function lobsteraiDataDir(env = process.env) {
    const override = (env.LOBSTERAI_DATA_DIR || '').trim();
    if (override)
        return override;
    const home = env.HOME || env.USERPROFILE || homedir();
    const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
    const candidates = [
        join(home, 'Library', 'Application Support', 'LobsterAI'),
        join(appData, 'LobsterAI'),
        join(home, '.config', 'LobsterAI'),
    ];
    for (const dir of candidates)
        if (existsSync(dir))
            return dir;
    if (process.platform === 'win32')
        return candidates[1];
    if (process.platform === 'linux')
        return candidates[2];
    return candidates[0];
}
export function lobsteraiDbPath(env = process.env) {
    return join(lobsteraiDataDir(env), 'lobsterai.sqlite');
}
/** 桌面端上报的版本号（和实际客户端一致，读不到就用默认值） */
export async function detectClientVersion(env = process.env) {
    const fromEnv = (env.LOBSTERAI_VERSION || '').trim();
    if (fromEnv)
        return fromEnv;
    const home = env.HOME || homedir();
    const plists = [
        '/Applications/LobsterAI.app/Contents/Info.plist',
        join(home, 'Applications', 'LobsterAI.app', 'Contents', 'Info.plist'),
    ];
    for (const plist of plists) {
        try {
            const xml = await readFile(plist, 'utf8');
            const m = xml.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
            if (m && m[1].trim())
                return m[1].trim();
        }
        catch { /* 换下一个位置 */ }
    }
    return DEFAULT_CLIENT_VERSION;
}
function platformOf(env = process.env) {
    const p = env.LOBSTERAI_PLATFORM || process.platform;
    return p === 'win32' ? 'win32' : p === 'darwin' ? 'darwin' : 'linux';
}
async function sqliteValue(dbPath, key) {
    let DatabaseSync = null;
    try {
        // node:sqlite 还是实验特性，导入时会打 ExperimentalWarning；这里静音一次（和 lingxi.js 一样）
        const orig = process.emitWarning;
        process.emitWarning = (warning, ...rest) => {
            const text = typeof warning === 'string' ? warning : (warning && warning.message) || '';
            if (/SQLite is an experimental feature/i.test(text))
                return;
            return orig.call(process, warning, ...rest);
        };
        try {
            ({ DatabaseSync } = await import('node:sqlite'));
        }
        finally {
            process.emitWarning = orig;
        }
    }
    catch {
        DatabaseSync = null;
    }
    if (DatabaseSync) {
        let db;
        try {
            db = new DatabaseSync(dbPath, { readOnly: true });
            const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
            return row && typeof row.value === 'string' ? row.value : null;
        }
        catch {
            return null;
        }
        finally {
            try {
                db?.close();
            }
            catch { /* 已经关了 */ }
        }
    }
    // 退回系统 sqlite3（Node 20 没有 node:sqlite；macOS / Linux 自带 sqlite3）
    try {
        const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', dbPath, `SELECT value FROM kv WHERE key = '${String(key).replace(/'/g, "''")}'`], { timeout: 10_000 });
        const rows = JSON.parse(stdout || '[]');
        return rows[0] && typeof rows[0].value === 'string' ? rows[0].value : null;
    }
    catch {
        return null;
    }
}
/**
 * 读本机 LobsterAI 桌面端已登录的令牌（只读 SQLite，不写 App 数据）。
 * 没装 / 没登录 / 读不出来都返回 null。
 */
export async function readLocalLogin(env = process.env) {
    const dbPath = lobsteraiDbPath(env);
    if (!existsSync(dbPath))
        return null;
    const tokensRaw = await sqliteValue(dbPath, 'auth_tokens');
    if (!tokensRaw)
        return null;
    let tokens;
    try {
        tokens = JSON.parse(tokensRaw);
    }
    catch {
        return null;
    }
    if (!tokens || typeof tokens.accessToken !== 'string' || !tokens.accessToken)
        return null;
    let user = null;
    const userRaw = await sqliteValue(dbPath, 'auth_user');
    if (userRaw) {
        try {
            user = JSON.parse(userRaw);
        }
        catch { /* 忽略 */ }
    }
    return {
        local: true,
        key: 'local',
        accessToken: tokens.accessToken,
        ...(typeof tokens.refreshToken === 'string' && tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        ...(user && user.id !== undefined && user.id !== null ? { userId: String(user.id) } : {}),
        ...(user && typeof user.nickname === 'string' && user.nickname ? { nickname: user.nickname } : {}),
        ...(user && typeof user.yid === 'string' && user.yid ? { yid: user.yid } : {}),
    };
}
/** JWT 载荷（只解 base64，不验签）；解不开返回 null */
export function jwtPayload(token) {
    try {
        const part = String(token || '').split('.')[1];
        if (!part)
            return null;
        return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    }
    catch {
        return null;
    }
}
const jwtIatMs = (token) => {
    const iat = Number(jwtPayload(token)?.iat);
    return Number.isFinite(iat) && iat > 0 ? iat * 1000 : 0;
};
const manualEntryToAccount = (a) => {
    const accessToken = String(a.accessToken);
    // 面板/CLI 粘贴时没带 userId 的话从 JWT 里读（sub / yid）；解不开也不拦着，服务端会判
    const claims = jwtPayload(accessToken) || {};
    const userId = a.userId ? String(a.userId) : claims.sub !== undefined && claims.sub !== null && claims.sub !== '' ? String(claims.sub) : '';
    const yid = a.yid ? String(a.yid) : typeof claims.yid === 'string' && claims.yid ? claims.yid : '';
    return {
        id: String(a.id),
        accessToken,
        ...(a.refreshToken ? { refreshToken: String(a.refreshToken) } : {}),
        ...(userId ? { userId } : {}),
        ...(a.nickname ? { nickname: String(a.nickname) } : {}),
        ...(yid ? { yid } : {}),
        label: String(a.name || a.nickname || `#${a.id}`),
        detail: String(a.nickname || a.yid || `账号 #${a.id}`),
    };
};
/**
 * 所有可用账号：本机桌面端登录 + 手动添加的账号。
 * - 手动账号里如果有和本机同一个 userId 的，以手动那条为准（不重复签）
 * - 本机账号续期后的令牌存在 manual.lobsterai.localRefreshed，比库里的新就用它
 */
export async function loadAccounts(env = process.env) {
    const manual = (await getManual('lobsterai', env)) || {};
    const list = Array.isArray(manual.accounts) ? manual.accounts : [];
    const manualAccounts = list
        .filter((a) => a && typeof a === 'object' && a.accessToken)
        .map(manualEntryToAccount);
    const local = await readLocalLogin(env).catch(() => null);
    const out = [];
    if (local) {
        const refreshed = manual.localRefreshed && typeof manual.localRefreshed === 'object' ? manual.localRefreshed : null;
        if (refreshed && refreshed.accessToken && String(refreshed.userId || '') === String(local.userId || '')
            && jwtIatMs(refreshed.accessToken) >= jwtIatMs(local.accessToken)) {
            local.accessToken = String(refreshed.accessToken);
            if (refreshed.refreshToken)
                local.refreshToken = String(refreshed.refreshToken);
        }
        const overridden = local.userId && manualAccounts.some((a) => a.userId && a.userId === local.userId);
        if (!overridden) {
            out.push({
                ...local,
                label: `本机 LobsterAI${local.nickname ? `（${local.nickname}）` : ''}`,
                detail: `本机 LobsterAI${local.nickname ? ` · ${local.nickname}` : local.yid ? ` · ${local.yid}` : ''}`,
            });
        }
    }
    out.push(...manualAccounts);
    return out;
}
/** 续期后的令牌存起来：手动账号改那条；本机账号记到 localRefreshed（只读模式不写） */
async function persistRefreshed(env, account, fresh) {
    if (isReadOnly(env))
        return;
    const accessToken = fresh.accessToken;
    const refreshToken = fresh.refreshToken || account.refreshToken || '';
    if (account.id) {
        await patchAccount('lobsterai', account.id, {
            accessToken,
            ...(refreshToken ? { refreshToken } : {}),
            savedAt: new Date().toISOString(),
        }, env).catch(() => { });
        return;
    }
    await editManual('lobsterai', (m) => {
        m.localRefreshed = {
            userId: account.userId || fresh.userId || '',
            accessToken,
            ...(refreshToken ? { refreshToken } : {}),
            updatedAt: new Date().toISOString(),
        };
    }, env).catch(() => { });
}
function apiHeaders(accessToken, { json = false } = {}) {
    return {
        Accept: 'application/json',
        'Cache-Control': 'no-store',
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    };
}
async function apiRequest(path, { accessToken = '', method = 'GET', body, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
    let response;
    try {
        response = await fetchImpl(`${LOBSTERAI_BASE}${path}`, {
            method,
            headers: apiHeaders(accessToken, { json: method === 'POST' }),
            ...(method === 'POST' ? { body: JSON.stringify(body === undefined ? {} : body) } : {}),
            signal: AbortSignal.timeout(timeoutMs),
        });
    }
    catch (error) {
        throw new LobsteraiError('LOBSTERAI_NETWORK', `连不上 lobsterai-server.youdao.com：${error.message}`);
    }
    const text = await response.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    }
    catch { /* 非 JSON */ }
    return { status: response.status, ok: response.ok, json, text };
}
/** 活动位：当前有没有每日签到活动 */
export async function fetchActivitySlot({ env = process.env, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
    const clientVersion = await detectClientVersion(env);
    const query = new URLSearchParams({
        placement: 'desktop_sidebar',
        clientVersion,
        containerApiVersion: '2',
        platform: platformOf(env),
    });
    const r = await apiRequest(`/api/client-activities/slot?${query.toString()}`, { fetchImpl, timeoutMs });
    if (!r.ok || !r.json || Number(r.json.code) !== 0) {
        throw new LobsteraiError('LOBSTERAI_API', (r.json && r.json.message) || `读取活动列表失败（HTTP ${r.status}）`);
    }
    const data = r.json.data || {};
    return {
        slotState: data.slotState || '',
        activity: data.activity && typeof data.activity === 'object' ? data.activity : null,
    };
}
function fetchContext(accessToken, activity, { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
    const code = encodeURIComponent(String(activity.activityCode));
    const rev = encodeURIComponent(String(activity.configRevision));
    return apiRequest(`/api/client-activities/${code}/context?configRevision=${rev}`, { accessToken, fetchImpl, timeoutMs });
}
function claimActivity(accessToken, activity, { configRevision, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
    const code = encodeURIComponent(String(activity.activityCode));
    return apiRequest(`/api/client-activities/${code}/actions/check_in`, {
        accessToken,
        method: 'POST',
        body: {
            configRevision: Number(configRevision ?? activity.configRevision),
            idempotencyKey: newIdempotencyKey(),
            payload: {},
        },
        fetchImpl,
        timeoutMs,
    });
}
/** 服务端业务码 */
export const LOBSTERAI_CODES = {
    NOT_FOUND: 51100,
    NOT_ACTIVE: 51101,
    LOGIN_REQUIRED: 51102,
    ACTION_INVALID: 51103,
    ALREADY_CLAIMED: 51104,
    CONFIG_INVALID: 51105,
    REVISION_MISMATCH: 51106,
};
const isAuthFailure = (r) => r.status === 401 || Number(r.json && r.json.code) === 40100;
const isUnauthenticatedBody = (r) => Boolean(r.json && r.json.data && r.json.data.authenticated === false);
export function createLobsteraiProvider({ log = () => { }, env = process.env, opener = () => false, fetchImpl = fetch } = {}) {
    /** 正在进行的浏览器登录 */
    let pending = null;
    /** 已经被 loginWait 接手的登录（等回调中）：取消时要找它，不能只看 pending */
    let active = null;
    /** 带自动续期的请求：令牌过期（HTTP 401 / authenticated=false）就用 refreshToken 换新再试一次 */
    async function withAuth(account, action) {
        let accessToken = account.accessToken;
        let refreshToken = account.refreshToken;
        const once = async () => {
            const r = await action(accessToken);
            return { r, authFail: isAuthFailure(r) || isUnauthenticatedBody(r) };
        };
        let out = await once();
        if (out.authFail) {
            if (!refreshToken || isReadOnly(env)) {
                throw new LobsteraiError('LOBSTERAI_NEEDS_LOGIN', 'LobsterAI 登录已过期，请重新登录');
            }
            let fresh;
            try {
                fresh = await refreshAccessToken(refreshToken, { fetchImpl });
            }
            catch (error) {
                if (error instanceof LobsteraiError && error.code === 'LOBSTERAI_REFRESH_REJECTED') {
                    throw new LobsteraiError('LOBSTERAI_NEEDS_LOGIN', 'LobsterAI 登录已过期，请重新登录');
                }
                throw error;
            }
            accessToken = fresh.accessToken;
            refreshToken = fresh.refreshToken || refreshToken;
            account.accessToken = accessToken;
            account.refreshToken = refreshToken;
            await persistRefreshed(env, account, { ...fresh, refreshToken });
            out = await once();
            if (out.authFail)
                throw new LobsteraiError('LOBSTERAI_NEEDS_LOGIN', 'LobsterAI 登录已过期，请重新登录');
        }
        return out.r;
    }
    const apiData = (r, what) => {
        const code = Number(r.json && r.json.code);
        if (r.status >= 400 || !r.json || code !== 0 || !r.json.data) {
            const msg = (r.json && r.json.message) || `HTTP ${r.status}`;
            throw new LobsteraiError('LOBSTERAI_API', `${what}失败：${msg}`);
        }
        return r.json.data;
    };
    async function runOne(account, { trigger = 'manual', dryRun = false, activity } = {}) {
        const day = beijingDayKey();
        const base = { provider: 'lobsterai', trigger, timeZone: LOBSTERAI_TZ, day };
        if (dryRun) {
            return { ...base, ok: true, outcome: OUTCOME.DRY, points: 0, message: '干跑，不真签' };
        }
        const ctxRes = await withAuth(account, (token) => fetchContext(token, activity, { fetchImpl }));
        const ctx = apiData(ctxRes, '读取签到状态');
        const state = ctx.state && typeof ctx.state === 'object' ? ctx.state : {};
        const reward = Number(state.rewardCredits) || 0;
        const claimedDays = Number(state.claimedDays) || 0;
        const make = (ok, outcome, message, points = 0) => ({ ...base, ok, outcome, points, message });
        if (ctx.lifecycleState === 'not_started')
            return make(true, OUTCOME.NOT_YET, '今天这轮签到还没开始，稍后再试');
        if (ctx.lifecycleState && ctx.lifecycleState !== 'active') {
            return make(true, OUTCOME.NO_TASK, '当前没有进行中的签到活动');
        }
        if (state.claimedToday) {
            return make(true, OUTCOME.ALREADY, `今天已签${claimedDays ? `（累计 ${claimedDays} 天）` : ''}`);
        }
        if (state.completed)
            return make(true, OUTCOME.ALREADY, '活动已完成');
        if (Array.isArray(ctx.actions) && !ctx.actions.includes('check_in')) {
            return make(true, OUTCOME.NOT_YET, '今天暂时还不能领，稍后再试');
        }
        const claimRes = await withAuth(account, (token) => claimActivity(token, activity, {
            configRevision: ctx.configRevision ?? activity.configRevision,
            fetchImpl,
        }));
        const code = Number(claimRes.json && claimRes.json.code);
        const body = claimRes.json || {};
        if (code === LOBSTERAI_CODES.ALREADY_CLAIMED || (body.data && body.data.replayed === true)) {
            return make(true, OUTCOME.ALREADY, '今天已签');
        }
        if (code === LOBSTERAI_CODES.LOGIN_REQUIRED || claimRes.status === 401) {
            throw new LobsteraiError('LOBSTERAI_NEEDS_LOGIN', 'LobsterAI 登录已过期，请重新登录');
        }
        if (code === LOBSTERAI_CODES.NOT_ACTIVE || code === LOBSTERAI_CODES.NOT_FOUND) {
            return make(true, OUTCOME.NO_TASK, body.message || '当前没有进行中的签到活动');
        }
        if (claimRes.status >= 400 || code !== 0 || !body.data) {
            throw new LobsteraiError('LOBSTERAI_API', `签到失败：${body.message || `HTTP ${claimRes.status}`}`);
        }
        const result = body.data.result && typeof body.data.result === 'object' ? body.data.result : {};
        const credits = Number(result.creditsGranted ?? reward) || 0;
        const days = Number(result.claimedDays) || claimedDays + 1;
        return make(true, OUTCOME.CLAIMED, `+${credits} 积分${days ? `（累计 ${days} 天）` : ''}`, credits);
    }
    const provider = {
        id: 'lobsterai',
        name: '有道 LobsterAI',
        short: 'LobsterAI',
        color: '#F26522',
        unit: '积分',
        timeZoneMode: 'fixed',
        timeZone: LOBSTERAI_TZ,
        async account() {
            const accounts = await loadAccounts(env);
            if (!accounts.length) {
                return {
                    loggedIn: false,
                    label: '未登录',
                    detail: '打开 LobsterAI 登录，或点上面「登录」在浏览器里授权一次',
                    code: 'LOBSTERAI_NOT_CONFIGURED',
                };
            }
            return {
                loggedIn: true,
                label: accounts.length > 1 ? `已登录 ${accounts.length} 个账号` : '已登录',
                detail: accounts.length === 1 ? (accounts[0].detail || accounts[0].label) : accounts.map((a) => a.label).join('、'),
                accounts: accounts.length,
            };
        },
        async needsLogin() {
            return !(await loadAccounts(env)).length;
        },
        async panel() {
            const accounts = await loadAccounts(env);
            const day = beijingDayKey();
            const row = (status, points = 0) => ({ dayNo: 1, date: day, points, bonusPoints: 0, status, isToday: true });
            if (!accounts.length) {
                const today = row(1);
                return {
                    style: 'daily', days: [today], today, claimable: false, claimedDays: 0, totalPoints: 0,
                    accounts: 0, timeZone: LOBSTERAI_TZ,
                    description: '还没登录 LobsterAI：打开 LobsterAI 登录，或点上面「登录」在浏览器里授权一次',
                };
            }
            let status = 1;
            let description = '';
            let points = 0;
            let claimedDays = 0;
            let accountCredits;
            try {
                const slot = await fetchActivitySlot({ env, fetchImpl });
                if (slot.slotState !== 'available' || !slot.activity) {
                    status = 4;
                    description = '当前没有进行中的签到活动';
                }
                else {
                    const ctxRes = await withAuth(accounts[0], (token) => fetchContext(token, slot.activity, { fetchImpl }));
                    const ctx = apiData(ctxRes, '读取签到状态');
                    const state = ctx.state && typeof ctx.state === 'object' ? ctx.state : {};
                    points = Number(state.rewardCredits) || 0;
                    claimedDays = Number(state.claimedDays) || 0;
                    const total = Number(state.claimedCredits);
                    if (Number.isFinite(total) && total > 0)
                        accountCredits = total;
                    if (ctx.lifecycleState === 'not_started') {
                        status = 1;
                        description = '今天的签到还没开始';
                    }
                    else if (ctx.lifecycleState && ctx.lifecycleState !== 'active') {
                        status = 4;
                        description = '当前没有进行中的签到活动';
                    }
                    else if (state.claimedToday) {
                        status = 3;
                        description = `今天已签${claimedDays ? `（累计 ${claimedDays} 天）` : ''}`;
                    }
                    else if (state.completed) {
                        status = 3;
                        description = '活动已完成';
                    }
                    else if (!Array.isArray(ctx.actions) || ctx.actions.includes('check_in')) {
                        status = 2;
                        description = `今天可以领 ${points} 积分`;
                    }
                    else {
                        status = 1;
                        description = '今天暂时还不能领';
                    }
                }
            }
            catch (error) {
                status = 4;
                description = error instanceof LobsteraiError && error.code === 'LOBSTERAI_NEEDS_LOGIN'
                    ? '登录已过期，请重新登录'
                    : `查询失败：${error.message.slice(0, 60)}`;
            }
            const today = row(status, status === 3 ? points : 0);
            return {
                style: 'daily',
                days: [today],
                today,
                claimable: status === 2,
                claimedDays: status === 3 ? (claimedDays || 1) : claimedDays,
                totalPoints: 0,
                ...(accountCredits !== undefined ? { accountCredits } : {}),
                accounts: accounts.length,
                timeZone: LOBSTERAI_TZ,
                description,
            };
        },
        async run({ trigger = 'manual', dryRun = false } = {}) {
            const accounts = await loadAccounts(env);
            if (!accounts.length) {
                throw new LobsteraiError('LOBSTERAI_NOT_CONFIGURED', 'LobsterAI 还没登录：打开 LobsterAI 登录，或点面板上的「登录」在浏览器里授权一次');
            }
            const day = beijingDayKey();
            if (dryRun) {
                return {
                    ok: true, outcome: OUTCOME.DRY, provider: 'lobsterai', trigger, timeZone: LOBSTERAI_TZ,
                    points: 0, day, message: `${accounts.length} 个 LobsterAI 账号（干跑，不真签）`,
                };
            }
            const slot = await fetchActivitySlot({ env, fetchImpl });
            if (slot.slotState !== 'available' || !slot.activity) {
                return {
                    ok: true, outcome: OUTCOME.NO_TASK, provider: 'lobsterai', trigger, timeZone: LOBSTERAI_TZ,
                    points: 0, day, accounts: accounts.length, message: '当前没有进行中的签到活动',
                };
            }
            const activity = slot.activity;
            const results = [];
            for (const a of accounts) {
                const label = a.label;
                const key = a.id ? `m:${a.id}` : 'local';
                try {
                    results.push({ ok: true, key, label, result: await runOne(a, { trigger, dryRun, activity }) });
                }
                catch (error) {
                    if (error instanceof LobsteraiError && error.code === 'LOBSTERAI_NEEDS_LOGIN') {
                        results.push({
                            ok: true,
                            key,
                            label,
                            result: {
                                ok: false, outcome: OUTCOME.NEEDS_LOGIN, provider: 'lobsterai', trigger, timeZone: LOBSTERAI_TZ,
                                points: 0, day, message: `${label}：登录已过期，请重新登录`,
                            },
                        });
                    }
                    else {
                        results.push({ ok: false, key, label, error: error.message, code: error.code });
                    }
                }
            }
            const merged = mergeAccountResults('lobsterai', results, { trigger, dryRun, unit: '积分', tz: LOBSTERAI_TZ });
            // 所有账号都需要重新登录：别算成普通失败，面板要据此显示「已过期」
            if (merged.outcome === OUTCOME.FAILED && merged.perAccount.length
                && merged.perAccount.every((p) => p.outcome === OUTCOME.NEEDS_LOGIN)) {
                merged.outcome = OUTCOME.NEEDS_LOGIN;
                merged.ok = false;
            }
            const message = merged.message;
            const result = { ...merged, day, message };
            log(`dsh-model checkin: [LobsterAI] ${result.message}`);
            return result;
        },
        /** 浏览器登录：打开门户登录页，本地回调接授权码，再换令牌 */
        async loginStart() {
            if (pending) {
                await (typeof pending.cancel === 'function' ? pending.cancel() : pending.close()).catch(() => { });
                pending = null;
            }
            if (active) {
                await (typeof active.cancel === 'function' ? active.cancel() : active.close()).catch(() => { });
                active = null;
            }
            const callback = await startLoginCallback({ timeoutMs: LOGIN_TIMEOUT_MS });
            // dsh-model：不从后台进程开浏览器，链接交给管理页的「打开授权页」按钮
            const opened = opener ? Boolean(opener(callback.loginUrl)) : false;
            pending = { ...callback, abort: false };
            return {
                userCode: '',
                verificationUri: callback.loginUrl,
                verificationUriComplete: callback.loginUrl,
                expiresInSec: Math.round(LOGIN_TIMEOUT_MS / 1000),
                opened,
                product: 'LobsterAI',
                // 回调是 127.0.0.1 本地地址：VPS / 远程登录时浏览器打不开，面板/CLI 可让用户把回调地址贴回来
                remote: true,
                callbackUri: callback.redirectUri,
            };
        },
        async loginWait({ timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
            if (!pending) {
                throw new LobsteraiError('LOBSTERAI_NO_PENDING_LOGIN', '没有正在进行的 LobsterAI 登录，先点一次「登录」');
            }
            const current = pending;
            pending = null;
            active = current;
            let timer = null;
            let callbackResult;
            try {
                callbackResult = await Promise.race([
                    current.done,
                    new Promise((_, reject) => {
                        timer = setTimeout(() => {
                            reject(new LobsteraiError('LOBSTERAI_LOGIN_TIMEOUT', '等登录超时（5 分钟内没在浏览器里完成登录），再试一次'));
                        }, timeoutMs);
                        timer.unref?.();
                    }),
                ]);
            }
            finally {
                if (timer)
                    clearTimeout(timer);
                if (active === current)
                    active = null;
                await current.close().catch(() => { });
            }
            const exchanged = await exchangeAuthCode(callbackResult.code, { fetchImpl });
            const entry = {
                accessToken: exchanged.accessToken,
                ...(exchanged.refreshToken ? { refreshToken: exchanged.refreshToken } : {}),
                ...(exchanged.userId ? { userId: exchanged.userId } : {}),
                ...(exchanged.nickname ? { nickname: exchanged.nickname } : {}),
                ...(exchanged.yid ? { yid: exchanged.yid } : {}),
            };
            // 同一个账号再登录 = 更新那条，不多出一个
            const same = exchanged.userId
                ? (await listAccounts('lobsterai', env)).find((a) => a.userId && String(a.userId) === String(exchanged.userId))
                : null;
            const record = await addAccount('lobsterai', {
                ...(same ? { id: same.id } : {}),
                ...entry,
                ...(same && same.name ? { name: same.name } : exchanged.nickname ? { name: exchanged.nickname } : {}),
            }, env);
            log(`dsh-model checkin: [LobsterAI] 登录成功，账号 #${record.id} 已保存`);
            return {
                ok: true,
                userCode: '',
                product: 'LobsterAI',
                account: record.name || exchanged.nickname || `#${record.id}`,
            };
        },
        /**
         * 手动提交登录回调（远程 / VPS 用）：用户在浏览器里登录完，回调到 127.0.0.1 打不开，
         * 把地址栏里那一整条地址（含 code、state）贴回来，这里校验 state 后交给正在等的 loginWait 换令牌。
         */
        async loginSubmit(input) {
            const current = pending || active;
            if (!current) {
                throw new LobsteraiError('LOBSTERAI_NO_PENDING_LOGIN', '没有正在进行的 LobsterAI 登录，先点一次「登录」');
            }
            const parsed = parseCallbackInput(input);
            if (!parsed.code) {
                throw new LobsteraiError('LOBSTERAI_LOGIN_STATE', parsed.invalid
                    ? '粘贴的内容里没有授权码 code：请复制浏览器登录完成后地址栏里的那一整条地址（http://127.0.0.1:…/auth/callback?code=…）'
                    : '请粘贴浏览器登录完成后地址栏里的完整回调地址');
            }
            if (parsed.state && parsed.state !== current.state) {
                throw new LobsteraiError('LOBSTERAI_LOGIN_STATE', '这个回调地址不是本次登录的（state 对不上），请重新点一次「登录」再试');
            }
            const ok = typeof current.complete === 'function' && current.complete(parsed.code);
            if (!ok)
                throw new LobsteraiError('LOBSTERAI_LOGIN_STATE', '这次登录已经结束了，请重新点一次「登录」');
            return { ok: true, message: '已收到授权码，正在完成登录…' };
        },
        cancelLogin() {
            const current = pending || active;
            if (!current)
                return;
            if (pending === current)
                pending = null;
            current.abort = true;
            if (typeof current.cancel === 'function')
                void current.cancel().catch(() => { });
            else
                void current.close().catch(() => { });
        },
    };
    return provider;
}
