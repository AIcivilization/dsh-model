// A separate loopback origin for the official CLIProxyAPI UI. No engine admin
// password in the DSH page, clipboard, URLs, API responses or browser storage.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import YAML from 'yaml';
import { loadBridgeConfig } from '../bridge/runtime.js';
import { DshModelError } from '../errors.js';
import { L } from '../i18n.js';
import { activeKeys, loadKeys } from '../keys.js';
import { loadConfig, withLock } from '../state.js';
import { atomicWrite, exists, sha256 } from '../util/fs.js';
import { PKG_ROOT } from '../util/pkg.js';
import { baseUrl } from './client.js';
import { ensureManagedBaseline } from './config.js';
import { panelMarker } from './merge.js';
import { loadMgmt } from './mgmt.js';
const PREFIX = '/v8/management';
const TTL = 30 * 60_000;
const maxBytes = 16 * 1024 * 1024;
const digest = '63930daf9177d0796772922d5192db6db75cada7b6415b529a4a21c0fb5e675a';
const protectedFields = [
    'server/host', 'server/port', 'server/tls', 'management/allow-remote', 'management/secret-key',
    'management/disable-control-panel', 'oauth/auth-dir', 'config-version',
];
function object(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function field(root, path) {
    return path.split('/').reduce((v, k) => object(v) && Object.hasOwn(v, k) ? v[k] : undefined, root);
}
// The bridge also serves /control. Never hand its long-lived bearer to the
// browser. Only restore a placeholder at the original local upstream and key.
const bridgeMask = 'dsh-model-internal-bridge-key';
function restoreBridgeKeys(current, path, body, secret) {
    const raw = path === '/config.yaml';
    const value = raw ? YAML.parse(body) : JSON.parse(body);
    const providers = field(current, 'api-keys/openai-compatibility');
    const target = raw ? [] : path.split('/').slice(2).map(decodeURIComponent);
    const section = ['api-keys', 'openai-compatibility'];
    if (!Array.isArray(providers) || target.some((p, i) => p !== section[i]))
        return null;
    const entries = target.length === section.length ? value : field(value, section.slice(target.length).join('/'));
    if (!Array.isArray(entries))
        return null;
    let count = 0;
    for (const p of entries) {
        if (!object(p) || !Array.isArray(p.keys))
            continue;
        const old = providers.find(o => o.name === p.name && o['base-url'] === p['base-url']);
        if (!Array.isArray(old?.keys))
            continue;
        for (const k of p.keys) {
            if (object(k) && k['api-key'] === bridgeMask && k['proxy-url'] === 'direct' &&
                old.keys.some((v) => v['api-key'] === secret && v['proxy-url'] === 'direct'))
                count++;
        }
    }
    if (count !== body.split(bridgeMask).length - 1)
        return null;
    return body.replaceAll(bridgeMask, secret);
}
// Reject incompatible changes before saving, rather than silently reverting a
// successful save later. Other fields in server, oauth and management stay editable.
export function acceptsPanelChange(current, path, method, body, required) {
    const raw = path === '/config.yaml';
    const parts = raw ? [] : path.split('/').slice(2).map(decodeURIComponent);
    const target = parts.join('/');
    const value = method === 'DELETE' ? undefined : raw ? YAML.parse(body) : JSON.parse(body);
    if (parts.some(p => !p || p === '.' || p === '..' || /[/\\]/.test(p)))
        return false;
    if (!target && !object(value))
        return false;
    for (const key of [...protectedFields, 'access/api-keys']) {
        if (target.startsWith(key + '/'))
            return false;
        if (target && target !== key && !key.startsWith(target + '/'))
            continue;
        const subpath = target ? key.slice(target.length + 1) : key;
        let candidate = value;
        let omitted = false;
        for (const part of subpath ? subpath.split('/') : []) {
            if (method === 'PATCH' && object(candidate) && !Object.hasOwn(candidate, part)) {
                omitted = true;
                break;
            }
            candidate = field(candidate, part);
        }
        if (omitted)
            continue;
        if (key === 'access/api-keys') {
            if (!Array.isArray(candidate) || !candidate.length || !required.every(k => candidate.includes(k)))
                return false;
        }
        else if (!isDeepStrictEqual(candidate, field(current, key)))
            return false;
    }
    return true;
}
function reply(res, status, message) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: message, message }));
}
export class EnginePanel {
    ctx;
    changed;
    stopSession;
    sessionPort;
    constructor(ctx, changed) {
        this.ctx = ctx;
        this.changed = changed;
    }
    close(port) {
        if (port !== undefined && port !== this.sessionPort)
            return;
        this.stopSession?.();
        this.stopSession = undefined;
        this.sessionPort = undefined;
    }
    async open() {
        const ctx = this.ctx;
        const { port } = await loadConfig(ctx);
        const secret = (await loadMgmt(ctx))?.secret;
        const bridgeKey = (await loadBridgeConfig(ctx.paths.home))?.secret;
        const headers = { Authorization: 'Bearer ' + secret };
        const engine = baseUrl(port) + PREFIX;
        const check = secret && await fetch(engine + '/config', {
            headers, redirect: 'error', signal: AbortSignal.timeout(4000),
        }).catch(() => null);
        if (!secret || !check || !check.ok)
            throw new DshModelError('panel_unavailable', L('无法连接本机引擎管理接口，请先启动引擎或执行 dsh-model repair。', 'Start the local engine or run dsh-model repair before opening the panel.'));
        const managementKey = secret;
        await check.body?.cancel();
        const asset = await readFile(join(PKG_ROOT, 'assets', 'cliproxyapi', 'management.html.gz'));
        if (sha256(gunzipSync(asset)) !== digest)
            throw new DshModelError('panel_invalid', L('管理面板文件校验失败', 'Management panel integrity check failed'));
        const code = randomBytes(24).toString('base64url');
        const expected = Buffer.from('Bearer ' + code);
        const server = createServer((req, res) => {
            void handle(req, res).catch(() => {
                if (!res.headersSent)
                    reply(res, 502, 'CLIProxyAPI is unavailable or busy. Please retry.');
                else
                    res.end();
            });
        });
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => resolve());
        });
        const listenPort = server.address().port;
        const host = '127.0.0.1:' + listenPort;
        const expiresAt = Date.now() + TTL;
        const changed = this.changed;
        const timer = setTimeout(() => stop(), TTL);
        const stop = () => {
            clearTimeout(timer);
            server.close();
            server.closeAllConnections();
            if (this.stopSession === stop)
                this.stopSession = undefined;
        };
        this.close();
        this.sessionPort = listenPort;
        this.stopSession = stop;
        return { port: listenPort, code, expiresAt };
        async function handle(req, res) {
            res.setHeader('cache-control', 'no-store');
            res.setHeader('referrer-policy', 'no-referrer');
            res.setHeader('x-content-type-options', 'nosniff');
            res.setHeader('x-frame-options', 'DENY');
            res.setHeader('cross-origin-opener-policy', 'same-origin');
            if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
                return reply(res, 403, 'Local panel only');
            }
            const url = new URL(req.url || '/', 'http://' + host);
            if (url.origin !== 'http://' + host)
                return reply(res, 403, 'Local panel only');
            if (req.method === 'GET' && url.pathname === '/management.html') {
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip',
                    'content-security-policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; connect-src 'self'; form-action 'self'" });
                res.end(asset);
                return;
            }
            const method = req.method || '';
            // Dashboard uses its selected client API key, never the management key.
            if (method === 'GET' && url.pathname === '/v1/models') {
                const upstream = await fetch(baseUrl(port) + '/v1/models', {
                    headers: { authorization: req.headers.authorization ?? '' }, redirect: 'error', signal: AbortSignal.timeout(5000),
                });
                res.writeHead(upstream.status, { 'content-type': 'application/json' });
                res.end(Buffer.from(await upstream.arrayBuffer()));
                return;
            }
            if (!url.pathname.startsWith(PREFIX + '/') || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
                return reply(res, 404, 'Not found');
            const token = Buffer.from(req.headers.authorization ?? '');
            if (Date.now() >= expiresAt || token.length !== expected.length || !timingSafeEqual(token, expected))
                return reply(res, 401, 'Invalid or expired panel code');
            const path = url.pathname.slice(PREFIX.length);
            if (!/^\/[a-z0-9.-]+(?:\/|$)/.test(path) || /%(2f|5c|2e|25|00)/i.test(path))
                return reply(res, 400, 'Invalid path');
            const chunks = [];
            let size = 0;
            for await (const part of req) {
                size += part.length;
                if (size > maxBytes)
                    return reply(res, 413, 'Request too large');
                chunks.push(part);
            }
            let body = Buffer.concat(chunks);
            const mutation = method !== 'GET';
            const config = /^\/config(?:\.yaml|\/|$)/.test(path);
            // Device login can complete out of band with only GETs to the panel.
            const trackModels = (mutation && path !== '/api-call') || path.startsWith('/oauth/');
            const forward = async () => {
                if (mutation && config) {
                    const current = YAML.parse(await readFile(ctx.paths.engineYaml, 'utf8'));
                    const store = await loadKeys(ctx);
                    const keys = activeKeys(store).map(k => k.key);
                    let valid = false;
                    try {
                        if (bridgeKey && body.includes(bridgeMask)) {
                            const restored = restoreBridgeKeys(current, path, body.toString(), bridgeKey);
                            if (restored === null)
                                return reply(res, 409, 'Please keep the local dsh-model bridge address and key together.');
                            body = Buffer.from(restored);
                        }
                        valid = acceptsPanelChange(current, path, method, body.toString(), keys);
                    }
                    catch { /* invalid config */ }
                    if (!valid)
                        return reply(res, 409, '请保留 dsh-model 的监听地址、管理鉴权、凭据目录和访问密钥。Keep the dsh-model connection and keys intact.');
                    await ensureManagedBaseline(ctx, store, managementKey);
                }
                if (trackModels && !await exists(panelMarker(ctx)))
                    await atomicWrite(panelMarker(ctx), '1\n', { owner: ctx.owner });
                // The native provider editor requires the exact config ETag it read.
                // Pass preconditions through so concurrent edits cannot overwrite it.
                const upstreamHeaders = new Headers(headers);
                for (const key of ['content-type', 'if-match', 'if-none-match', 'accept']) {
                    const value = req.headers[key];
                    if (typeof value === 'string')
                        upstreamHeaders.set(key, value);
                }
                const upstream = await fetch(engine + path + url.search, {
                    method, headers: upstreamHeaders,
                    body: body.length ? body : undefined,
                    redirect: 'error', signal: AbortSignal.timeout(60_000),
                });
                let data = Buffer.from(await upstream.arrayBuffer());
                if (data.includes(managementKey))
                    return reply(res, 502, 'Engine credentials are not available to the panel');
                if (bridgeKey && data.includes(bridgeKey))
                    data = Buffer.from(data.toString().replaceAll(bridgeKey, bridgeMask));
                for (const key of ['content-type', 'content-disposition', 'etag', 'x-cpa-version', 'x-cpa-commit', 'x-cpa-build-date', 'x-cpa-server-id', 'x-cpa-support-plugin']) {
                    const value = upstream.headers.get(key);
                    if (value)
                        res.setHeader(key, value);
                }
                res.writeHead(upstream.status);
                res.end(data);
            };
            if (mutation && config)
                await withLock(ctx, forward);
            else
                await forward();
            if (trackModels && res.statusCode >= 200 && res.statusCode < 300)
                changed();
        }
    }
}
