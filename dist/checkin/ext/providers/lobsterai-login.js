// checkin/ext/providers/lobsterai-login.js — 有道 LobsterAI 浏览器登录与令牌续期
//
// 拷自 dsh-checkin-all 的 lib/providers/lobsterai-login.js（同作者，MIT），逻辑未改。
//
// 流程照 LobsterAI 桌面端（开源仓库 netease-youdao/LobsterAI，src/main/libs/authBrowserLogin.ts、
// authLocalCallbackServer.ts、main.ts 的 AuthIpcChannel.Exchange / Refresh）：
//
//   1. 本地起一个回调服务器 http://127.0.0.1:<随机端口>/auth/callback，带随机 state
//   2. 打开门户登录页 https://lobsterai.youdao.com/portal#/login?source=electron&redirect_uri=…&state=…
//      （参数和桌面端一样拼在 # 后面的查询串里）
//   3. 用户在页面里用网易系账号登录后，门户把 code 和 state 回调到本地
//   4. POST https://lobsterai-server.youdao.com/api/auth/exchange  { authCode } → { accessToken, refreshToken, user }
//   5. 过期了用 POST /api/auth/refresh { refreshToken } 换新的（返回新的 accessToken / refreshToken）
//
// 令牌是 JWT：access 30 天、refresh 180 天；旧 refreshToken 换完还能继续用，不做一次性作废。
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
export const LOBSTERAI_BASE = 'https://lobsterai-server.youdao.com';
export const LOBSTERAI_PORTAL_LOGIN = 'https://lobsterai.youdao.com/portal#/login';
const CALLBACK_PATH = '/auth/callback';
const REQUEST_TIMEOUT_MS = 20_000;
export const LOGIN_TIMEOUT_MS = 300_000;
export class LobsteraiError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'LobsteraiError';
        this.code = code;
    }
}
/** 把参数拼到地址上：有 # 路由时拼在 # 后面的查询串里（和桌面端 appendLoginParams 一致） */
export function appendLoginParams(baseUrl, params) {
    const parsed = new URL(baseUrl);
    if (parsed.hash) {
        const hash = parsed.hash.slice(1);
        const queryStart = hash.indexOf('?');
        const hashPath = queryStart >= 0 ? hash.slice(0, queryStart) : hash;
        const hashQuery = queryStart >= 0 ? hash.slice(queryStart + 1) : '';
        const hashParams = new URLSearchParams(hashQuery);
        for (const [key, value] of Object.entries(params))
            hashParams.set(key, value);
        const nextQuery = hashParams.toString();
        parsed.hash = nextQuery ? `${hashPath}?${nextQuery}` : hashPath;
        return parsed.toString();
    }
    for (const [key, value] of Object.entries(params))
        parsed.searchParams.set(key, value);
    return parsed.toString();
}
/** 门户登录地址（redirect_uri 指回本地回调，return_to 让浏览器登完回到门户的成功页） */
export function buildLoginUrl(redirectUri, state) {
    const returnTo = appendLoginParams(LOBSTERAI_PORTAL_LOGIN, { source: 'electron', electronLogin: 'success' });
    const callback = new URL(redirectUri);
    callback.searchParams.set('return_to', returnTo);
    return appendLoginParams(LOBSTERAI_PORTAL_LOGIN, {
        source: 'electron',
        redirect_uri: callback.toString(),
        state,
    });
}
async function postJson(url, body, { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    let response;
    try {
        response = await fetchImpl(url, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            body: JSON.stringify(body),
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
function pickUser(user) {
    const u = user && typeof user === 'object' ? user : {};
    const id = u.id ?? u.userId ?? u.uid ?? '';
    return {
        ...(id !== '' && id !== null && id !== undefined ? { userId: String(id) } : {}),
        ...(typeof u.nickname === 'string' && u.nickname ? { nickname: u.nickname } : {}),
        ...(typeof u.yid === 'string' && u.yid ? { yid: u.yid } : {}),
    };
}
/** 用登录回调里的授权码换令牌 */
export async function exchangeAuthCode(authCode, { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const r = await postJson(`${LOBSTERAI_BASE}/api/auth/exchange`, { authCode }, { fetchImpl, timeoutMs });
    const json = r.json;
    const code = Number(json && json.code);
    if (!r.ok || !json || code !== 0 || !json.data || typeof json.data.accessToken !== 'string' || !json.data.accessToken) {
        const message = (json && json.message) || `HTTP ${r.status}`;
        throw new LobsteraiError('LOBSTERAI_LOGIN_EXCHANGE', `用授权码换令牌失败：${message}`);
    }
    const data = json.data;
    return {
        accessToken: data.accessToken,
        ...(typeof data.refreshToken === 'string' && data.refreshToken ? { refreshToken: data.refreshToken } : {}),
        ...pickUser(data.user || { id: data.userId, yid: data.yid }),
    };
}
/** 用 refreshToken 换新的 accessToken / refreshToken */
export async function refreshAccessToken(refreshToken, { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    if (!refreshToken)
        throw new LobsteraiError('LOBSTERAI_REFRESH_REJECTED', '没有 refreshToken，无法续期');
    const r = await postJson(`${LOBSTERAI_BASE}/api/auth/refresh`, { refreshToken }, { fetchImpl, timeoutMs });
    const json = r.json;
    const code = Number(json && json.code);
    if (r.status === 401 || code === 40100 || code === 40101) {
        throw new LobsteraiError('LOBSTERAI_REFRESH_REJECTED', (json && json.message) || '登录已过期，请重新登录');
    }
    if (!r.ok || !json || code !== 0 || !json.data || typeof json.data.accessToken !== 'string' || !json.data.accessToken) {
        throw new LobsteraiError('LOBSTERAI_REFRESH_FAILED', (json && json.message) || `刷新令牌失败（HTTP ${r.status}）`);
    }
    return {
        accessToken: json.data.accessToken,
        ...(typeof json.data.refreshToken === 'string' && json.data.refreshToken ? { refreshToken: json.data.refreshToken } : {}),
        ...(json.data.userId !== undefined && json.data.userId !== null ? { userId: String(json.data.userId) } : {}),
        ...(typeof json.data.yid === 'string' && json.data.yid ? { yid: json.data.yid } : {}),
    };
}
/**
 * 从用户粘贴的内容里取授权码和 state（远程 / VPS 登录用）：
 *   - 整条回调地址：http://127.0.0.1:<端口>/auth/callback?code=…&state=…（或带 return_to）
 *   - 只有查询串：?code=…&state=… 或 code=…&state=…
 *   - 只有授权码：一串 code
 * 返回 { code, state, invalid? }；invalid=true 表示看着像地址但里面没有 code（比如贴成了登录页地址）。
 */
export function parseCallbackInput(input) {
    const text = String(input || '').trim();
    if (!text)
        return { code: '', state: '' };
    const looksUrl = /^https?:\/\//i.test(text);
    const looksQuery = /(?:^|[?&])(?:code|state)=/.test(text);
    if (looksUrl || looksQuery) {
        let params;
        try {
            params = looksUrl ? new URL(text).searchParams : new URLSearchParams(text.replace(/^\?/, ''));
        }
        catch {
            params = new URLSearchParams(text.replace(/^\?/, ''));
        }
        const code = (params.get('code') || '').trim();
        const state = (params.get('state') || '').trim();
        if (code)
            return { code, state };
        return { code: '', state, invalid: true };
    }
    // 裸授权码（不带空白）
    if (/^[A-Za-z0-9._~-]+$/.test(text))
        return { code: text, state: '' };
    return { code: '', state: '', invalid: true };
}
const escapeHtml = (value) => String(value).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
function callbackHtml(ok, message, returnTo) {
    const safeReturn = returnTo && /^https?:\/\//i.test(returnTo) ? returnTo : '';
    const redirect = safeReturn
        ? `<p style="color:#999;font-size:13px">页面将自动返回 LobsterAI 登录页。</p><script>setTimeout(function(){window.location.replace(${JSON.stringify(safeReturn)});},900);</script>`
        : '';
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>LobsterAI 登录</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f7f7f4;color:#14120b;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
<div style="background:#fff;border:1px solid rgba(20,18,11,.08);border-radius:10px;padding:30px 34px;max-width:420px;box-shadow:0 18px 50px rgba(20,18,11,.08)">
<h1 style="color:${ok ? '#16a34a' : '#dc2626'};font-size:20px;margin:0 0 10px">${ok ? '登录成功' : '登录失败'}</h1>
<p style="color:#666;font-size:14px;line-height:1.6;margin:0">${escapeHtml(message)}</p>${redirect}</div></body></html>`;
}
/**
 * 起本地回调服务器等门户把 code 带回来。
 * 返回 { redirectUri, state, done, close }，done resolve { code, returnTo }。
 */
export async function startLoginCallback({ timeoutMs = LOGIN_TIMEOUT_MS, returnTo = '' } = {}) {
    const state = randomBytes(24).toString('base64url');
    let settle;
    let settled = false;
    const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    // 调用方还没 await 时超时 reject 不能变成 unhandled rejection
    done.catch(() => { });
    const resolveDone = (value) => { if (settled)
        return; settled = true; settle.resolve(value); };
    const rejectDone = (error) => { if (settled)
        return; settled = true; settle.reject(error); };
    let timer = null;
    let closed = false;
    const server = createServer((req, res) => {
        let parsed;
        try {
            parsed = new URL(req.url || '/', `http://127.0.0.1:${req.socket.localPort}`);
        }
        catch {
            res.writeHead(400).end('Bad request');
            return;
        }
        if (parsed.pathname !== CALLBACK_PATH) {
            res.writeHead(404).end('Not found');
            return;
        }
        if (req.method !== 'GET') {
            res.writeHead(405).end('Method not allowed');
            return;
        }
        const code = (parsed.searchParams.get('code') || '').trim();
        const returnedState = (parsed.searchParams.get('state') || '').trim();
        const rawReturn = parsed.searchParams.get('return_to') || '';
        const safeReturn = /^https?:\/\//i.test(rawReturn) ? rawReturn : returnTo;
        if (!code) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(callbackHtml(false, '登录回调缺少授权码，请回到面板重试。', ''));
            rejectDone(new LobsteraiError('LOBSTERAI_LOGIN_STATE', '登录回调缺少授权码，请再试一次'));
            return;
        }
        if (returnedState !== state) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(callbackHtml(false, '登录状态校验失败，请回到面板重试。', ''));
            rejectDone(new LobsteraiError('LOBSTERAI_LOGIN_STATE', '登录状态校验失败（state 不匹配），请再试一次'));
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(callbackHtml(true, '登录已完成，可以关闭这个页面回到面板查看结果。', safeReturn));
        resolveDone({ code, returnTo: safeReturn });
    });
    const close = () => new Promise((resolve) => {
        if (closed)
            return resolve();
        closed = true;
        if (timer)
            clearTimeout(timer);
        try {
            server.close(() => resolve());
        }
        catch {
            resolve();
        }
    });
    timer = setTimeout(() => {
        rejectDone(new LobsteraiError('LOBSTERAI_LOGIN_TIMEOUT', '等登录超时（5 分钟内没在浏览器里完成登录），再试一次'));
        void close();
    }, timeoutMs);
    timer.unref?.();
    await new Promise((resolve, reject) => {
        const onError = (error) => { server.removeListener('listening', onOk); reject(error); };
        const onOk = () => { server.removeListener('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onOk);
        server.listen(0, '127.0.0.1');
    }).catch((error) => {
        if (timer)
            clearTimeout(timer);
        throw new LobsteraiError('LOBSTERAI_NO_PORT', `本地登录回调端口起不来：${error.message}`);
    });
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    if (!port) {
        await close();
        throw new LobsteraiError('LOBSTERAI_NO_PORT', '本地登录回调端口起不来');
    }
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    // 收尾放在 done 的两条分支上（不能用 done.finally，会多出一个没人 catch 的 Promise）
    done.then(() => close(), () => close());
    /** 用户取消登录：让还在等的 loginWait 立刻结束，不用干等到超时 */
    const cancel = () => {
        rejectDone(new LobsteraiError('LOBSTERAI_LOGIN_CANCELLED', '登录已取消'));
        return close();
    };
    /**
     * 手动提交授权码：浏览器跑在另一台电脑上（VPS / 远程）时，
     * 回调地址 http://127.0.0.1:<端口> 在那边打不开，用户把地址栏里的 code 贴回来走这里。
     */
    const complete = (code, returnTo = '') => {
        if (settled)
            return false;
        const clean = String(code || '').trim();
        if (!clean)
            return false;
        resolveDone({ code: clean, returnTo });
        return true;
    };
    return {
        redirectUri,
        state,
        loginUrl: buildLoginUrl(redirectUri, state),
        done,
        close,
        cancel,
        complete,
    };
}
/** 生成一个幂等键（领取接口要求 1~64 位，字母数字 . _ : -） */
export function newIdempotencyKey() {
    return `lobsterai-${randomUUID()}`.slice(0, 64);
}
