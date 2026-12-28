// daemon/core.ts — dsh-model 守护进程的核心（设计 §14）
//
// 跑在 bridge 服务进程里（com.dsh-model.bridge / dsh-model-bridge.service），所有操作都不需要 root：
// 引擎配置与 dsh 配置在 vps 模式下归 dsh 用户，引擎热重载，dsh 热加载。
// 职责：来源状态与开关、登录会话（引擎 OAuth / WorkBuddy 自有登录 / OpenCode key）、key 管理、用量统计。
// CLI 与 dsh 插件都只通过 /control/* 调这里，逻辑只有一份。
import { spawn } from 'node:child_process';
import { readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { latestVersion, selfJobLog } from '../commands/self.js';
import { loadLocalCatalog, localServers, normalizeLocalBase, refreshLocalCatalog, setLocalBase } from '../integrations/local.js';
import { loadKeyCatalog, refreshKeyCatalogs, removeApiKey, setApiKey } from '../integrations/apikeys.js';
import { adminInstalled, adminRequestPath } from '../service/admin.js';
import { atomicWrite, exists } from '../util/fs.js';
import { lang } from '../i18n.js';
import { which } from '../util/exec.js';
import { spawnDetached } from '../util/detach.js';
import { canOpenApps, openLocalApp } from '../util/open-app.js';
import { classify, recentFailures } from './failures.js';
import { autoDue, beijingNow, checkedInKinds, checkinAdvice, ensureJitter, loadCheckin, runCheckin, setAuto, setIgnored, shouldOfferRelogin, todayResults } from '../checkin/index.js';
import { QODER_REGIONS, exchangePat, qoderCheckin } from '../checkin/qoder.js';
import { loadProductMetrics, productMetricsSummary, recordBalanceDropAlerts, recordCheckinAttempts, recordDshRequests, recordFreeRequest } from './product-metrics.js';
import { findTraeCredentials, traeAppInstalled, traeCheckin } from '../checkin/trae.js';
import { DoubaoAuthError, doubaoCheckin, doubaoStatus, normalizeCookie } from '../checkin/doubao.js';
import { CookieAccessDenied, findDoubaoLogins, readDoubaoCookie } from '../checkin/browser-cookies.js';
import { exchangeOfficeAceCode, officeAceClaim, officeAceExpiring, pollOfficeAceCode, refreshOfficeAce, startOfficeAceLogin } from '../checkin/officeace.js';
import { exportCheckin, importCheckin } from '../checkin/transfer.js';
import { addManualAccount, codeartsProvider, deleteCustom, extCheckers, extMissing, importCustom, listCustom, lobsteraiProvider, manualKinds, minimaxProvider, removeManualAccount } from '../checkin/ext.js';
import { accountTag, addDoubao, addOfficeAce, loadOfficeAces, removeOfficeAce, updateOfficeAce, checkinKind, cookieValue, addQoder, listWorkbuddyAccounts, loadDoubaos, loadQoders, removeDoubao, removeQoder, removeWorkbuddyAccount, workbuddyAccountStore, workbuddyAccountsDirFor } from '../checkin/accounts.js';
import { AI_VARIANT, CN_VARIANT } from '../bridge/workbuddy/variants.js';
import { PKG_ROOT, pkgVersion, RUNNING_VERSION } from '../util/pkg.js';
import { randomBytes } from 'node:crypto';
import { currentBinary } from '../engine/install.js';
import { EnginePanel } from '../engine/panel.js';
import { panelMarker } from '../engine/merge.js';
import { listModels } from '../engine/client.js';
import { buildRuntime, availableVariants, refreshCatalog, loadCatalogs } from '../bridge/runtime.js';
import { workbuddyLogin, workbuddyLogout } from '../bridge/login.js';
import { WORKBUDDY_VARIANTS } from '../bridge/workbuddy/variants.js';
import { tightenAuthPerms } from '../engine/auth.js';
import { Mgmt } from '../engine/mgmt.js';
import { DshModelError, isDshModelError } from '../errors.js';
import { L } from '../i18n.js';
import { refreshOpencodeModels, removeOpencodeKey, saveOpencodeKey, validateKeyShape, verifyOpencodeKey } from '../integrations/opencode.js';
import { blockedNotice as workbuddyBlockedNotice, riskNotice as workbuddyRiskNotice } from '../integrations/workbuddy.js';
import { DSH_KEY_NAME, addKey, findActive, loadKeys, revokeKey, rotateKey, saveKeys } from '../keys.js';
import { applyKeyChange, dshCandidates, dshKey, loadAll, saveAll, syncAll, syncModels } from '../ops.js';
import { isPaidCost, safePick } from '../dsh/pick.js';
import { loadSecrets } from '../secrets.js';
import { SOURCES, credsFor, findSource, paymentRequired } from '../sources.js';
import { withLock } from '../state.js';
import { riskNotice as upstreamRiskNotice } from '../upstreams.js';
import { getUpstream } from '../upstreams.js';
import { redactKey } from '../util/redact.js';
import { Stats } from './stats.js';
import { USAGE_UNSUPPORTED, probeEngineSource, fetchEngineUsage, fetchWorkbuddyUsage, usageFilePath } from './usage.js';
import { writeJson } from '../util/fs.js';
import { comboId, normalizeCombo, runCombo } from '../combo.js';
import { compatModelIndex } from '../engine/compat.js';
import { FreePool, parseCap, tierOf } from '../free/service.js';
import { activeEntries, loadRawCatalog } from '../free/catalog.js';
import { checkLivePrices } from '../free/live-price.js';
import { learnAll, learnOne, loadModelHealth, REASONING_PROBE_PROMPT, reasoningDue, reasoningWorks, saveModelHealth, thinkingAmount } from './model-health.js';
import { stableJson } from '../dsh/patch.js';
import { loadCompatUpstreams } from '../engine/compat.js';
import { customId, isCustomId, keyProvider } from '../integrations/apikeys.js';
import { customSourceDef } from '../sources.js';
const LOGIN_POLL_MS = 2000;
const LOGIN_TIMEOUT_MS = 15 * 60 * 1000;
const USAGE_POLL_MS = 5000;
const STATS_SAVE_MS = 60_000;
const CATALOG_REFRESH_MS = 30 * 60 * 1000;
const RESYNC_RETRY_MS = 60_000;
const USAGE_REFRESH_MS = 5 * 60 * 1000;
/** 查不了用量的来源多久重新实测一次 */
const PROBE_MS = 6 * 60 * 60 * 1000;
const log_ = (m) => log(m);
const keyLabel = (id) => keyProvider(id)?.label ?? id;
/** 进程还在不在（signal 0 只做检查） */
const alive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
};
const log = (m) => console.error(`[${new Date().toISOString()}] ${m}`);
export class Daemon {
    ctx;
    runtimes = [];
    sessions = new Map();
    stats;
    timers = [];
    resyncTimer;
    panel;
    panelTimer;
    panelModels;
    checkingPanel = false;
    keyNames = new Map();
    usageCache = new Map();
    usageInflight;
    free;
    /** 免费池和组合最近的请求：试了谁、谁回答的（设计 §14.35，只在内存里，不记对话内容） */
    routes = [];
    constructor(ctx) {
        this.ctx = ctx;
        this.stats = new Stats(Stats.path(ctx.paths.home), ctx.owner);
        this.free = new FreePool(ctx);
        this.panel = new EnginePanel(ctx, () => {
            clearTimeout(this.panelTimer);
            this.panelModels = undefined;
            this.panelTimer = setTimeout(() => void this.syncPanelModels(), 1000);
        });
    }
    // —— 生命周期 ——
    async start() {
        for (const v of await availableVariants(this.ctx.paths.home))
            this.runtimes.push(buildRuntime(v, this.ctx.paths.home));
        await this.stats.load();
        await this.reloadKeyNames();
        // OAuth 回调和引擎热重载可能晚于保存响应；重启后也要接上之前的面板配置。
        void this.syncPanelModels();
        this.timers.push(setInterval(() => void this.syncPanelModels(), 15_000));
        if (await this.refreshCatalogs())
            void this.resync();
        this.timers.push(setInterval(() => void this.refreshCatalogs().then((c) => (c ? this.resync() : undefined)), CATALOG_REFRESH_MS));
        // 每日签到：每 15 分钟看一眼该不该签（到点、有没签上的）；启动一分钟后先看一次（错过的补签）
        this.timers.push(setInterval(() => void this.autoCheckin().catch(() => { }), 15 * 60 * 1000));
        setTimeout(() => void this.autoCheckin().catch(() => { }), 60_000);
        // 本机模型服务（Ollama、LM Studio）随时可能启动或退出：两分钟问一次，变了就同步
        this.timers.push(setInterval(() => void refreshLocalCatalog(this.ctx.paths.home, this.ctx.owner).then((c) => (c ? this.resync() : undefined), () => { }), 2 * 60 * 1000));
        this.timers.push(setInterval(() => void this.pollUsage(), USAGE_POLL_MS));
        this.timers.push(setInterval(() => void this.stats.save().catch(() => { }), STATS_SAVE_MS));
        this.timers.push(setInterval(() => void this.reloadKeyNames(), STATS_SAVE_MS));
        this.timers.push(setInterval(() => void this.refreshUsage(), USAGE_REFRESH_MS));
        setTimeout(() => void this.refreshUsage(), 3000);
        // 探测新额度（设计 §14.27）：每 6 小时看一眼，距上次拉远程目录超过一天才拉
        this.timers.push(setInterval(() => void this.discoverFree().catch(() => { }), 6 * 60 * 60 * 1000));
        // 从真实请求学会哪些模型在 dsh 里用不了（§14.42）：每 5 分钟读一遍失败日志
        this.timers.push(setInterval(() => void this.learnModelHealth().catch(() => false), 5 * 60_000));
        // 每天全面体检一次（§14.43）：启动 10 分钟后先测一次，之后每 24 小时
        setTimeout(() => void this.sweepModels().catch(() => { }), 10 * 60_000);
        this.timers.push(setInterval(() => void this.sweepModels().catch(() => { }), 24 * 60 * 60_000));
        setTimeout(() => void this.learnModelHealth().catch(() => false), 30_000);
        // 余额兜底（§14.34）：能查充值余额的来源每 30 分钟看一次，变少了就移出免费池并提醒
        this.timers.push(setInterval(() => void this.checkFreeBalances().catch(() => { }), 30 * 60 * 1000));
        setTimeout(() => void this.checkFreeBalances().catch(() => { }), 2 * 60_000);
        // 免费名单的实时价格兜底（§14.55）：每 12 小时看一次价格页，名单里不再免费的拿掉（只减不加）
        this.timers.push(setInterval(() => void this.checkLivePrices().catch(() => { }), 12 * 60 * 60_000));
        setTimeout(() => void this.checkLivePrices().catch(() => { }), 3 * 60_000);
        setTimeout(() => void this.discoverFree().catch(() => { }), 90_000);
        // 包被换成新版（npm install -g、插件市场、别的途径）但没人重启我：自己退出，让系统服务用新代码拉起来（设计 §14.29）
        this.timers.push(setInterval(() => this.restartIfUpgraded(), 60_000));
    }
    seenNewVersion;
    /** 磁盘上的版本变了：连续两次（隔一分钟）看到同一个新版本才退出，免得 npm 还没装完就重启 */
    restartIfUpgraded(disk = pkgVersion(), exit = (c) => process.exit(c)) {
        if (disk === RUNNING_VERSION || disk === '0.0.0') {
            this.seenNewVersion = undefined;
            return false;
        }
        if (this.seenNewVersion !== disk) {
            this.seenNewVersion = disk;
            return false;
        }
        log_(`daemon: dsh-model on disk is ${disk}, running ${RUNNING_VERSION}; restarting to load the new version`);
        void this.stats.save().catch(() => { }).finally(() => exit(75));
        return true;
    }
    async stop() {
        for (const t of this.timers)
            clearInterval(t);
        clearTimeout(this.resyncTimer);
        clearTimeout(this.panelTimer);
        this.panel.close();
        for (const s of this.sessions.values())
            s.abort?.abort();
        await this.stats.save().catch(() => { });
    }
    async mgmt() {
        const all = await loadAll(this.ctx);
        return Mgmt.forCtx(this.ctx, all.config.port);
    }
    /** 只从引擎读取实际可用的模型，面板保存后不反向写 engine.yaml。 */
    async syncPanelModels() {
        if (this.checkingPanel)
            return;
        this.checkingPanel = true;
        try {
            if (!await exists(panelMarker(this.ctx)))
                return;
            const all = await loadAll(this.ctx);
            const models = await listModels(all.config.port, dshKey(all.keys));
            const signature = (ids) => JSON.stringify(ids.sort());
            if (signature(models.map(m => m.id)) === this.panelModels)
                return;
            await withLock(this.ctx, async () => {
                const ids = await syncModels(this.ctx, await loadAll(this.ctx), { quiet: true });
                this.panelModels = signature(ids);
            });
        }
        catch {
            // 引擎重载、CLI 正持锁或 dsh 暂不可用时，下次轮询重试。
        }
        finally {
            this.checkingPanel = false;
        }
    }
    /** 全量同步（引擎配置 + dsh）。CLI 正持锁时稍后重试 */
    async resync() {
        try {
            await withLock(this.ctx, async () => {
                const all = await loadAll(this.ctx);
                await syncAll(this.ctx, all, { quiet: true });
            });
            log('daemon: engine + dsh synced');
        }
        catch (error) {
            log(`daemon: sync deferred: ${isDshModelError(error) ? error.code : String(error)}`);
            clearTimeout(this.resyncTimer);
            this.resyncTimer = setTimeout(() => void this.resync(), RESYNC_RETRY_MS);
        }
    }
    async refreshCatalogs() {
        let changed = await refreshLocalCatalog(this.ctx.paths.home, this.ctx.owner).catch(() => false);
        const proxy = (await loadAll(this.ctx).catch(() => null))?.config.proxy;
        if (await refreshKeyCatalogs(this.ctx, proxy).catch(() => false)) {
            changed = true;
            // 模型目录变了：看看有没有新的免费模型（不拉远程目录）
            void this.free.discover({ keyCat: await loadKeyCatalog(this.ctx.paths.home) }, { remote: false }).catch(() => 0);
        }
        for (const rt of this.runtimes) {
            try {
                if (await refreshCatalog(this.ctx.paths.home, rt, this.ctx.owner))
                    changed = true;
            }
            catch (error) {
                log(`daemon: ${rt.label} refresh failed: ${String(error)}`);
            }
        }
        return changed;
    }
    // —— 用量统计 ——
    async reloadKeyNames() {
        const keys = await loadKeys(this.ctx).catch(() => ({ keys: [] }));
        this.keyNames = new Map(keys.keys.map((k) => [k.key, k.name]));
    }
    async pollUsage() {
        try {
            const batch = await (await this.mgmt()).usageQueue(1000);
            if (batch.length) {
                const names = (k) => (k ? (this.keyNames.get(k) ?? 'unknown') : 'unknown');
                void recordDshRequests(this.ctx.paths.home, batch.filter((r) => names(r.api_key) === 'dsh').map((r) => ({ failed: Boolean(r.failed), at: r.timestamp })), this.ctx.owner).catch(() => { });
                this.stats.add(batch, names);
                const optIn = (await loadAll(this.ctx)).config.freePool?.optIn;
                await this.free.recordUsage(batch, optIn);
            }
        }
        catch {
            // 引擎重启中 / 还没配管理接口：下一轮再取
        }
    }
    statsSnapshot() {
        return this.stats.snapshot();
    }
    // —— 来源 ——
    async sources() {
        const list = (await this.sourcesRaw()).map((s) => {
            const u = this.usageCache.get(s.id);
            // 引擎来源：实测结果出来前不显示用量行；OpenCode 的 key 设置时已实测
            if (USAGE_UNSUPPORTED.has(s.id) && s.loggedIn) {
                const stub = s.kind !== 'opencode' ? undefined : { source: s.id, windows: [], fetchedAt: new Date().toISOString(), unsupported: true };
                const usage = u ?? stub;
                return usage ? { ...s, usage } : s;
            }
            return u && s.loggedIn ? { ...s, usage: u } : s;
        });
        // 排序：可用（已接入）→ 已登录但关闭 → 已登录但没有订阅 → 未登录；同档保持注册顺序
        const rank = (s) => (s.loggedIn && s.enabled && !s.usage?.noAccess ? 0 : s.loggedIn && !s.enabled ? 1 : s.loggedIn ? 2 : 3);
        return list.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s);
    }
    async sourcesRaw() {
        const all = await loadAll(this.ctx);
        const disabled = new Set(all.config.disabledSources ?? []);
        let creds = [];
        try {
            creds = await (await this.mgmt()).credentials();
        }
        catch {
            // 引擎没起来：引擎来源一律显示未登录
        }
        const cats = await loadCatalogs(this.ctx.paths.home);
        const secrets = await loadSecrets(this.ctx);
        const local = await loadLocalCatalog(this.ctx.paths.home);
        const servers = await localServers(this.ctx.paths.home);
        const keyCat = await loadKeyCatalog(this.ctx.paths.home);
        const badKeys = (await loadModelHealth(this.ctx.paths.home)).badKeys;
        // 订阅来源能服务的模型数：管理接口按凭据列模型（只数没停用的）
        const engineModels = new Map();
        try {
            const m = await this.mgmt();
            for (const def of SOURCES.filter((d) => d.kind === 'engine')) {
                const ids = new Set();
                for (const c of credsFor(creds, def).filter((x) => !x.disabled))
                    for (const mm of await m.credentialModels(c.name).catch(() => []))
                        ids.add(mm.id);
                if (ids.size)
                    engineModels.set(def.id, ids.size);
            }
        }
        catch {
            // 引擎没起来
        }
        const snap = this.stats.snapshot();
        const modelCount = (prefix) => Object.entries(snap.byModel).filter(([m]) => m.startsWith(`${prefix}/`)).length;
        const customDefs = Object.entries(secrets.apikeys ?? {})
            .filter(([id]) => isCustomId(id))
            .map(([id, v]) => customSourceDef(id, v.label, v.free));
        return [...SOURCES, ...customDefs].map((def) => {
            const base = { id: def.id, label: def.label, kind: def.kind, login: def.login, riskAck: Boolean(def.riskAck), risky: Boolean(def.risky), stage: def.stage ?? 'stable', requests24h: snap.bySource[def.id]?.d1.requests ?? 0, pricing: def.pricing, ...(def.subscribeUrl ? { subscribeUrl: def.subscribeUrl } : {}) };
            if (def.kind === 'engine') {
                const mine = credsFor(creds, def);
                const active = mine.filter((c) => !c.disabled);
                const first = mine[0];
                return {
                    ...base,
                    loggedIn: mine.length > 0,
                    enabled: active.length > 0,
                    ...(first ? { account: accountOf(first) } : {}),
                    ...(first?.status_message ? { detail: String(first.status_message) } : {}),
                    ...(active.length && active.every(paymentRequired) ? { detail: L('引擎收到 403 payment_required：当前账号没有可用订阅', 'Engine got 403 payment_required: this account has no usable subscription') } : {}),
                    models: engineModels.get(def.id) ?? 0,
                };
            }
            if (def.kind === 'workbuddy') {
                const c = cats.find((x) => x.prefix === def.variant);
                return {
                    ...base,
                    loggedIn: Boolean(c?.signedIn),
                    ...(c?.signedIn && c.updatedAt ? { lastVerifiedAt: c.updatedAt } : {}),
                    enabled: Boolean(c?.signedIn) && !disabled.has(def.id),
                    ...(c?.nickname ? { account: c.nickname } : {}),
                    ...(c?.error && !c.signedIn ? { detail: c.error } : {}),
                    models: c?.signedIn ? c.models.length : 0,
                };
            }
            if (def.kind === 'apikey') {
                const has = Boolean(secrets.apikeys?.[def.id]?.key);
                const models = keyCat[def.id]?.models ?? [];
                const free = models.filter((m) => m.free).length;
                return {
                    ...base,
                    loggedIn: has,
                    ...(secrets.apikeys?.[def.id]?.verifiedAt ? { lastVerifiedAt: secrets.apikeys[def.id].verifiedAt } : keyCat[def.id]?.updatedAt ? { lastVerifiedAt: keyCat[def.id].updatedAt } : {}),
                    enabled: has && !disabled.has(def.id),
                    ...(has ? { account: def.id === 'custom' || isCustomId(def.id) ? (secrets.apikeys?.[def.id]?.base ?? '') : redactKey(secrets.apikeys[def.id].key) } : {}),
                    ...(has && free ? { detail: L(`其中 ${free} 个免费`, `${free} of them free`) } : {}),
                    // key 被拒（§14.42）：说清楚，模型已先去掉
                    ...(has && (keyCat[def.id]?.keyInvalid || badKeys[def.id]) ? { detail: L('这把 key 不对（请求被拒），它的模型已从 dsh 里去掉：点「填 key」重新填一把', 'This key was rejected; its models were taken out of dsh. Enter a new key') } : {}),
                    models: has ? models.length : 0,
                };
            }
            if (def.kind === 'local') {
                const st = local[def.id];
                const srv = servers.find((x) => x.id === def.id);
                // 地址刚改、还没问过新地址：不算在运行
                const up = Boolean(st?.reachable) && (!st?.base || st.base === srv.base);
                return {
                    ...base,
                    base: srv.base,
                    customBase: srv.custom,
                    loggedIn: up,
                    ...(up && st?.updatedAt ? { lastVerifiedAt: st.updatedAt } : {}),
                    enabled: up && (st?.models.length ?? 0) > 0 && !disabled.has(def.id),
                    ...(up ? { account: srv.base.replace(/\/v1$/, '') } : { detail: L(`没检测到 ${srv.label} 在运行（${srv.base.replace(/\/v1$/, '')}）`, `${srv.label} is not running (${srv.base.replace(/\/v1$/, '')})`) }),
                    ...(up && !st?.models.length ? { detail: L('在运行，但还没有模型', 'Running, but has no models yet') } : {}),
                    models: st?.models.length ?? 0,
                };
            }
            const has = Boolean(secrets.opencode?.key);
            return { ...base, ...(secrets.opencode?.verifiedAt ? { lastVerifiedAt: secrets.opencode.verifiedAt } : {}), loggedIn: has, enabled: has && !disabled.has('opencode'), models: has ? modelCount('opencode') : 0 };
        });
    }
    /** 改本机模型服务的地址（别的机器上的 LM Studio / Ollama，§14.51）；null = 恢复默认 */
    async setLocalSourceBase(id, raw) {
        const def = mustSource(id);
        if (def.kind !== 'local')
            throw new DshModelError('not_local', L(`${def.label} 不是本机模型服务，没有地址可改`, `${def.label} is not a local model server`));
        let base = null;
        if (raw !== null && raw !== undefined && String(raw).trim()) {
            try {
                base = normalizeLocalBase(String(raw));
            }
            catch {
                throw new DshModelError('invalid_base_url', L('地址不对：写成 http://192.168.1.20:1234 这样（http 或 https，主机加端口）', 'That address is not valid: write it like http://192.168.1.20:1234 (http or https, host and port)'));
            }
        }
        await setLocalBase(this.ctx.paths.home, def.id, base, this.ctx.owner);
        // 马上问一次新地址，变了就同步进引擎和 dsh
        if (await refreshLocalCatalog(this.ctx.paths.home, this.ctx.owner).catch(() => false))
            await this.resync();
        return (await this.sources()).find((s) => s.id === def.id);
    }
    async setSourceDisabled(id, off) {
        await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            const set = new Set(all.config.disabledSources ?? []);
            if (off)
                set.add(id);
            else
                set.delete(id);
            all.config.disabledSources = [...set];
            await saveAll(this.ctx, all);
        });
    }
    /**
     * 打开：已登录就启用；没登录就开始登录，返回登录会话（界面据此弹窗）。
     * acceptRisk：claude / antigravity 首次开启要确认风险。
     */
    async enable(id, opts = {}) {
        const def = mustSource(id);
        const state = (await this.sources()).find((s) => s.id === def.id);
        if (def.kind === 'local') {
            await refreshLocalCatalog(this.ctx.paths.home, this.ctx.owner);
            const now = (await this.sourcesRaw()).find((s) => s.id === def.id);
            if (!now.loggedIn || !now.models) {
                const remote = now.customBase;
                const hint = remote
                    ? def.id === 'lmstudio'
                        ? L('在那台机器的 LM Studio 里打开「Developer → Start Server」并勾上「Serve on Local Network」，防火墙放行端口；或点「改地址」检查地址', 'On that machine, start the server in LM Studio (Developer → Start Server) with "Serve on Local Network" on, and allow the port through the firewall; or check the address with "Change address"')
                        : L('在那台机器上用 OLLAMA_HOST=0.0.0.0 启动 Ollama，防火墙放行 11434 端口；或点「改地址」检查地址', 'On that machine, start Ollama with OLLAMA_HOST=0.0.0.0 and allow port 11434 through the firewall; or check the address with "Change address"')
                    : L(`先装好并启动它：${def.subscribeUrl}；装在别的机器上的话点「改地址」`, `Install and start it first: ${def.subscribeUrl}; if it runs on another machine, use "Change address"`);
                throw new DshModelError('local_not_running', now.detail ?? L(`${def.label} 没在运行`, `${def.label} is not running`), hint);
            }
        }
        if (def.kind === 'apikey' && !state.loggedIn) {
            throw new DshModelError('needs_key', L(`${def.label} 需要先填 API key`, `${def.label} needs an API key first`), def.subscribeUrl ? L(`在 ${def.subscribeUrl} 创建`, `Create one at ${def.subscribeUrl}`) : undefined);
        }
        if (def.kind === 'opencode' && !state.loggedIn) {
            throw new DshModelError('needs_key', L('OpenCode Zen 需要 API key：用 opencode/key 提交', 'OpenCode Zen needs an API key: submit it via opencode/key'));
        }
        if (!state.loggedIn) {
            if (def.riskAck && !opts.acceptRisk)
                return { enabled: false, riskNotice: upstreamRiskNotice(getUpstream(def.id)) };
            return { enabled: false, login: await this.startLogin(def) };
        }
        // WorkBuddy 会拦 dsh 的对话：从关着打开时先提醒一次
        if (def.kind === 'workbuddy' && !state.enabled && !opts.acceptRisk)
            return { enabled: false, riskNotice: workbuddyBlockedNotice() };
        if (def.kind === 'engine') {
            const m = await this.mgmt();
            for (const c of credsFor(await m.credentials(), def))
                if (c.disabled)
                    await m.setDisabled(c.name, false);
            this.forgetProbe(def.id);
        }
        else {
            await this.setSourceDisabled(def.id, false);
        }
        await this.resync();
        void this.refreshUsage();
        return { enabled: true };
    }
    /** 关闭：只停用，登录保留 */
    async disable(id) {
        const def = mustSource(id);
        if (def.kind === 'engine') {
            const m = await this.mgmt();
            for (const c of credsFor(await m.credentials(), def))
                if (!c.disabled)
                    await m.setDisabled(c.name, true);
        }
        else {
            await this.setSourceDisabled(def.id, true);
        }
        await this.resync();
    }
    /** 退出登录：删掉 dsh-model 保存的凭据（桌面 App 自己的登录不动） */
    async logout(id) {
        const def = mustSource(id);
        if (def.kind === 'engine') {
            const m = await this.mgmt();
            for (const c of credsFor(await m.credentials(), def))
                await m.deleteCredential(c.name);
        }
        else if (def.kind === 'apikey') {
            await removeApiKey(this.ctx, def.id);
        }
        else if (def.kind === 'local') {
            throw new DshModelError('no_logout', L(`${def.label} 不需要登录；不想用就关掉开关`, `${def.label} has no sign-in; turn the switch off instead`));
        }
        else if (def.kind === 'workbuddy') {
            const v = WORKBUDDY_VARIANTS.find((x) => x.id === def.variant);
            await workbuddyLogout(v, this.ctx.paths.home);
            await this.refreshCatalogs();
        }
        else {
            await removeOpencodeKey(this.ctx);
        }
        await this.resync();
    }
    /** 自带 API key 的来源：实测（拉模型列表）通过才保存，并打开它 */
    async setSourceKey(id, key, baseUrl) {
        const def = mustSource(id);
        if (def.kind !== 'apikey')
            throw new DshModelError('not_key_source', L(`${def.label} 不用 API key`, `${def.label} does not take an API key`));
        const all = await loadAll(this.ctx);
        const r = await setApiKey(this.ctx, def.id, key.trim(), baseUrl, all.config.proxy);
        // 新 key 验过了：之前记的「key 不对」作废
        const h = await loadModelHealth(this.ctx.paths.home);
        if (h.badKeys[def.id]) {
            delete h.badKeys[def.id];
            await saveModelHealth(this.ctx.paths.home, h, this.ctx.owner);
        }
        // 填了 key 当场体检这一家（§14.43）：哪些模型在 dsh 里用不了，不用等撞上
        setTimeout(() => void this.sweepModels(def.id).catch(() => { }), 3000);
        await this.setSourceDisabled(def.id, false);
        await this.resync();
        return r;
    }
    async setOpencodeKey(key, opts = {}) {
        validateKeyShape(key);
        const all = await loadAll(this.ctx);
        let model;
        if (!opts.skipVerify) {
            const v = await verifyOpencodeKey(key, all.config.proxy);
            if (!v.ok)
                throw new DshModelError('opencode_key_rejected', L(`实测失败（${v.model ?? '-'}）：${v.detail}`, `Test failed (${v.model ?? '-'}): ${v.detail}`));
            model = v.model;
        }
        await saveOpencodeKey(this.ctx, key, model);
        await refreshOpencodeModels(this.ctx, all.config.proxy);
        await this.setSourceDisabled('opencode', false);
        await this.resync();
        return { ...(model ? { model } : {}) };
    }
    // —— 订阅用量 ——
    /** 刷新所有已登录且已打开来源的用量（单飞：并发调用共用一次） */
    refreshUsage() {
        this.usageInflight ??= this.doRefreshUsage().finally(() => (this.usageInflight = undefined));
        return this.usageInflight;
    }
    async doRefreshUsage() {
        const before = [...this.usageCache.values()].filter((u) => u.noAccess).map((u) => u.source).sort().join(',');
        await this.doRefreshUsageInner();
        await writeJson(usageFilePath(this.ctx.paths.home), [...this.usageCache.values()], { owner: this.ctx.owner }).catch(() => { });
        const after = [...this.usageCache.values()].filter((u) => u.noAccess).map((u) => u.source).sort().join(',');
        // 某个来源"有没有可用订阅"变了：重新同步，dsh 里相应地隐藏 / 恢复它的模型
        if (before !== after)
            void this.resync();
    }
    async doRefreshUsageInner() {
        const states = await this.sourcesRaw().catch(() => []);
        let creds = [];
        try {
            creds = await (await this.mgmt()).credentials();
        }
        catch {
            // 引擎没起来
        }
        await Promise.all(states.map(async (s) => {
            const def = findSource(s.id);
            if (!s.loggedIn || (USAGE_UNSUPPORTED.has(s.id) && def.kind !== 'engine')) {
                this.usageCache.delete(s.id);
                return;
            }
            if (USAGE_UNSUPPORTED.has(s.id)) {
                await this.probe(s, def, creds);
                return;
            }
            const fetchedAt = new Date().toISOString();
            try {
                let u;
                if (def.kind === 'workbuddy') {
                    const rt = this.runtimes.find((r) => r.variant.id === def.variant);
                    if (!rt)
                        return;
                    u = await fetchWorkbuddyUsage(rt);
                }
                else if (def.kind === 'engine') {
                    const cred = credsFor(creds, def)[0];
                    if (!cred)
                        return;
                    u = await fetchEngineUsage(this.ctx, def, cred);
                }
                else
                    return;
                this.usageCache.set(s.id, { source: s.id, fetchedAt, ...u });
            }
            catch (error) {
                const prev = this.usageCache.get(s.id);
                // 失败保留上次的读数，标上错误
                this.usageCache.set(s.id, { ...(prev ?? { windows: [] }), source: s.id, fetchedAt: prev?.fetchedAt ?? fetchedAt, error: String(error.message ?? error).slice(0, 200) });
            }
        }));
    }
    /** 查不了用量的引擎来源：实测一次能不能调（每 6 小时；登录 / 重新打开后立即） */
    async probe(s, def, creds) {
        const prev = this.usageCache.get(s.id);
        if (!s.enabled)
            return;
        if (prev && Date.now() - Date.parse(prev.fetchedAt) < PROBE_MS)
            return;
        const fetchedAt = new Date().toISOString();
        try {
            const cred = credsFor(creds, def).find((c) => !c.disabled);
            if (!cred)
                return;
            // 引擎已经因 403 payment_required 冷却了它：不用再发请求（冷却期内引擎只回 503 auth_unavailable）
            if (paymentRequired(cred)) {
                this.usageCache.set(s.id, { source: s.id, windows: [], fetchedAt, unsupported: true, noAccess: true, plan: 'none', error: 'payment_required' });
                log(`daemon: probe ${def.id} → denied (engine cooldown: payment_required)`);
                return;
            }
            const model = def.probeModel ?? (await (await this.mgmt()).credentialModels(cred.name))[0]?.id;
            if (!model)
                return;
            const all = await loadAll(this.ctx);
            const r = await probeEngineSource(all.config.port, dshKey(all.keys), model);
            this.usageCache.set(s.id, { source: s.id, windows: [], fetchedAt, unsupported: true, ...(r.ok ? {} : { noAccess: true, plan: 'none', error: r.reason }) });
            log(`daemon: probe ${def.id} (${model}) → ${r.ok ? 'ok' : `denied: ${r.reason}`}`);
        }
        catch (error) {
            // 网络 / 限流：不下结论，下一轮再试
            if (prev)
                this.usageCache.set(s.id, { ...prev, fetchedAt: new Date(Date.now() - PROBE_MS + 10 * 60 * 1000).toISOString() });
            log(`daemon: probe ${def.id} inconclusive: ${String(error.message ?? error)}`);
        }
    }
    /** 让某个来源下一轮重新实测 */
    forgetProbe(id) {
        if (USAGE_UNSUPPORTED.has(id))
            this.usageCache.delete(id);
    }
    async usage(refresh = false) {
        if (refresh)
            await this.refreshUsage();
        // 带上来源名：dsh 里的额度提醒直接显示
        return [...this.usageCache.values()].map((u) => ({ ...u, ...(findSource(u.source) ? { label: findSource(u.source).label } : {}) }));
    }
    // —— 登录会话 ——
    session(id) {
        const s = this.sessions.get(id);
        return s ? publicSession(s) : undefined;
    }
    async startLogin(def) {
        // 同一来源只留一个进行中的会话
        for (const s of this.sessions.values())
            if (s.source === def.id && s.status === 'pending')
                this.cancelSession(s.id);
        if (def.kind === 'engine')
            return this.startEngineLogin(def);
        if (def.kind === 'workbuddy')
            return this.startWorkbuddyLogin(def);
        throw new DshModelError('no_login', L(`${def.label} 不需要登录`, `${def.label} has no login`));
    }
    /** 用引擎自带的 device code 登录（如 -codex-device-login）：打印网址和码，引擎自己轮询并写凭据 */
    async startCliDeviceLogin(def) {
        const m = await this.mgmt();
        const before = credsFor(await m.credentials(), def).map((c) => c.name);
        const abort = new AbortController();
        const child = spawn(currentBinary(this.ctx), ['-config', this.ctx.paths.engineYaml, def.deviceCliFlag, '-no-browser'], { cwd: this.ctx.paths.home, stdio: ['ignore', 'pipe', 'pipe'], signal: abort.signal, windowsHide: true });
        let out = '';
        const s = {
            id: randomBytes(12).toString('hex'),
            source: def.id,
            kind: 'device',
            status: 'pending',
            expiresAt: new Date(Date.now() + LOGIN_TIMEOUT_MS).toISOString(),
            needsPaste: false,
            startedAt: new Date().toISOString(),
            provider: def.engineProvider,
            before,
            abort,
        };
        const ready = new Promise((resolve, reject) => {
            const onData = (b) => {
                out = (out + b.toString()).slice(-4000);
                const url = /device URL:\s*(\S+)/i.exec(out)?.[1];
                const code = /device code:\s*(\S+)/i.exec(out)?.[1];
                if (url && code) {
                    s.url = url;
                    s.userCode = code;
                    resolve();
                }
            };
            child.stdout.on('data', onData);
            child.stderr.on('data', onData);
            child.on('error', (e) => reject(e));
            child.on('exit', () => reject(new Error(out.trim().split('\n').slice(-3).join(' ') || 'login process exited')));
            setTimeout(() => reject(new Error(L('30 秒内没拿到登录码', 'No device code within 30s'))), 30_000);
        });
        child.on('exit', (code) => {
            if (s.status !== 'pending')
                return;
            if (code === 0)
                void this.finishEngineLogin(s, def);
            else {
                s.status = 'error';
                s.error = out.trim().split('\n').filter((l) => !/^CLIProxyAPI Version/.test(l)).slice(-2).join(' ') || `exit ${code}`;
            }
        });
        try {
            await ready;
        }
        catch (error) {
            abort.abort();
            throw new DshModelError('login_failed', L(`${def.label} 登录没能开始：${error.message}`, `Could not start ${def.label} sign-in: ${error.message}`));
        }
        this.sessions.set(s.id, s);
        return publicSession(s);
    }
    async startEngineLogin(def) {
        if (def.deviceCliFlag)
            return this.startCliDeviceLogin(def);
        const m = await this.mgmt();
        const before = credsFor(await m.credentials(), def).map((c) => c.name);
        const r = await m.authUrl(def.engineProvider);
        const device = r.flow === 'device';
        const s = {
            id: r.state,
            source: def.id,
            kind: device ? 'device' : def.login,
            status: 'pending',
            url: r.url,
            ...(r.user_code ? { userCode: r.user_code } : {}),
            expiresAt: new Date(Date.now() + (r.expires_in ? r.expires_in * 1000 : LOGIN_TIMEOUT_MS)).toISOString(),
            needsPaste: !device,
            startedAt: new Date().toISOString(),
            engineState: r.state,
            provider: def.engineProvider,
            before,
        };
        this.sessions.set(s.id, s);
        void this.pollEngineLogin(s, def);
        return publicSession(s);
    }
    async pollEngineLogin(s, def) {
        const deadline = Date.parse(s.expiresAt ?? '') || Date.now() + LOGIN_TIMEOUT_MS;
        while (s.status === 'pending' && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, LOGIN_POLL_MS));
            if (s.status !== 'pending')
                return;
            try {
                const st = await (await this.mgmt()).oauthStatus(s.engineState);
                if (st.status === 'ok') {
                    await this.finishEngineLogin(s, def);
                    return;
                }
                if (st.status === 'error' && st.error && !/unknown or expired state/i.test(st.error)) {
                    s.status = 'error';
                    s.error = st.error;
                    return;
                }
            }
            catch {
                // 引擎抖动：继续等
            }
        }
        if (s.status === 'pending') {
            s.status = 'error';
            s.error = L('等待授权超时', 'Timed out waiting for authorization');
        }
    }
    /** 登录成功：只留新账号（单账号原则），收紧权限，确保启用，同步 */
    async finishEngineLogin(s, def) {
        try {
            const m = await this.mgmt();
            const now = credsFor(await m.credentials(), def);
            const fresh = now.filter((c) => !(s.before ?? []).includes(c.name));
            if (fresh.length)
                for (const c of now)
                    if (!fresh.includes(c))
                        await m.deleteCredential(c.name);
            for (const c of fresh.length ? fresh : now)
                if (c.disabled)
                    await m.setDisabled(c.name, false);
            await tightenAuthPerms(this.ctx);
            s.status = 'ok';
            log(`daemon: ${def.label} signed in`);
            this.forgetProbe(def.id);
            await this.resync();
            void this.refreshUsage();
        }
        catch (error) {
            s.status = 'error';
            s.error = String(error.message ?? error);
        }
    }
    async startWorkbuddyLogin(def) {
        const variant = WORKBUDDY_VARIANTS.find((v) => v.id === def.variant);
        const all = await loadAll(this.ctx);
        if (!all.config.bridge?.riskNoticeAt) {
            all.config.bridge = { port: all.config.bridge?.port ?? 0, ...all.config.bridge, riskNoticeAt: new Date().toISOString() };
            await saveAll(this.ctx, all);
            log(workbuddyRiskNotice());
        }
        const s = {
            id: `wb-${randomBytes(8).toString('hex')}`,
            source: def.id,
            kind: 'link',
            status: 'pending',
            needsPaste: false,
            startedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            abort: new AbortController(),
        };
        this.sessions.set(s.id, s);
        let urlReady;
        const ready = new Promise((r) => (urlReady = r));
        void workbuddyLogin(variant, this.ctx.paths.home, {
            proxy: all.config.proxy,
            owner: this.ctx.owner,
            signal: s.abort.signal,
            onUrl: (url) => {
                s.url = url;
                urlReady();
            },
        })
            .then(async () => {
            s.status = 'ok';
            if (!this.runtimes.some((r) => r.variant.id === variant.id))
                this.runtimes.push(buildRuntime(variant, this.ctx.paths.home));
            await this.setSourceDisabled(def.id, false);
            await this.refreshCatalogs();
            await this.resync();
        })
            .catch((error) => {
            if (s.status === 'pending') {
                s.status = 'error';
                s.error = String(error.message ?? error);
            }
            urlReady();
        });
        // 等拿到授权链接（或失败）再返回，界面才有东西可显示
        await Promise.race([ready, new Promise((r) => setTimeout(r, 30_000))]);
        if (s.status === 'error')
            throw new DshModelError('login_failed', s.error ?? 'login failed');
        return publicSession(s);
    }
    /** 回调式登录：用户贴回浏览器跳转到的地址 */
    async submitPaste(sessionId, redirectUrl) {
        const s = this.sessions.get(sessionId);
        if (!s || (!s.provider && !s.onPaste))
            throw new DshModelError('no_session', L('登录会话不存在或已结束', 'Login session not found or finished'));
        if (s.onPaste) {
            try {
                await s.onPaste(redirectUrl.trim());
            }
            catch (error) {
                throw new DshModelError('callback_rejected', String(error.message ?? error));
            }
            return publicSession(s);
        }
        const r = await (await this.mgmt()).oauthCallback(s.provider, redirectUrl.trim());
        if (r.status !== 'ok')
            throw new DshModelError('callback_rejected', r.error ?? 'callback rejected');
        return publicSession(s);
    }
    cancelSession(sessionId) {
        const s = this.sessions.get(sessionId);
        if (!s || s.status !== 'pending')
            return false;
        s.status = 'cancelled';
        s.abort?.abort();
        if (s.engineState)
            void this.mgmt().then((m) => m.cancel(s.engineState)).catch(() => { });
        return true;
    }
    // —— key ——
    async keys() {
        const store = await loadKeys(this.ctx);
        const snap = this.stats.snapshot();
        return store.keys
            .filter((k) => !k.revokedAt)
            .map((k) => ({ name: k.name, key: redactKey(k.key), createdAt: k.createdAt, ...(snap.byKey[k.name] ? { stats: snap.byKey[k.name] } : {}) }));
    }
    // —— 每日签到 ——
    /** 现在能签到的：WorkBuddy 国内版（已登录）、Qoder（填了个人访问令牌） */
    /**
     * 能签到的每个账号（设计 §14.19）：WorkBuddy 主账号 + 多加的签到账号、每个 Qoder 令牌、本机每个 Trae 账号。
     * 第一个账号的 id 沿用 workbuddy / qoder / trae（旧结果照常认），多出来的是 <家>:<账号>。同一个账号只签一次。
     */
    async checkers() {
        const out = [];
        const home = this.ctx.paths.home;
        // 用户点过「不再签」的账号（§14.60、§14.61）：每一家都能停，最后统一去掉
        const ignored = new Set(((await loadCheckin(home)).ignored ?? []).map((x) => x.key));
        const extraCn = await listWorkbuddyAccounts(home, 'workbuddy');
        const extraAi = await listWorkbuddyAccounts(home, 'workbuddy-ai');
        const seenCn = new Set();
        const seenAi = new Set();
        for (const rt of this.runtimes) {
            if (rt.variant.id !== 'workbuddy' && rt.variant.id !== 'workbuddy-ai')
                continue;
            const isAi = rt.variant.id === 'workbuddy-ai';
            const st = await rt.wbStore.status().catch(() => null);
            if (st?.state !== 'signed-in')
                continue;
            const uid = (await rt.wbStore.resolve().catch(() => null))?.uid;
            if (uid)
                (isAi ? seenAi : seenCn).add(uid);
            const extra = isAi ? extraAi : extraCn;
            const tag = extra.length ? `（${accountTag(st.nickname, uid ?? '')}）` : '';
            const id = isAi ? 'workbuddy-ai' : 'workbuddy';
            const label = isAi ? L('WorkBuddy 国际版', 'WorkBuddy International') : L('WorkBuddy 国内版', 'WorkBuddy (China)');
            out.push({ id, label: `${label}${tag}`, relogin: { action: 'source' }, ignoreKey: id, run: async () => rt.wbClient.dailyCheckin(await rt.wbStore.resolve()) });
        }
        for (const a of extraCn) {
            if (seenCn.has(a.uid))
                continue;
            seenCn.add(a.uid);
            const { store, client } = workbuddyAccountStore(home, a.file, 'workbuddy');
            out.push({ id: `workbuddy:${a.uid}`, label: L(`WorkBuddy 国内版（${accountTag(a.nickname, a.uid)}）`, `WorkBuddy (China) (${accountTag(a.nickname, a.uid)})`), relogin: { action: 'workbuddy', region: 'cn' }, ignoreKey: `workbuddy:${a.uid}`, run: async () => client.dailyCheckin(await store.resolve()) });
        }
        for (const a of extraAi) {
            if (seenAi.has(a.uid))
                continue;
            seenAi.add(a.uid);
            const { store, client } = workbuddyAccountStore(home, a.file, 'workbuddy-ai');
            out.push({ id: `workbuddy-ai:${a.uid}`, label: L(`WorkBuddy 国际版（${accountTag(a.nickname, a.uid)}）`, `WorkBuddy International (${accountTag(a.nickname, a.uid)})`), relogin: { action: 'workbuddy', region: 'intl' }, ignoreKey: `workbuddy-ai:${a.uid}`, run: async () => client.dailyCheckin(await store.resolve()) });
        }
        const qoders = await loadQoders(this.ctx);
        qoders.forEach((q, i) => {
            // 一个令牌：「Qoder（国内版）」；几个：带上名字（没起名就用编号），如「Qoder（小号 · 国内版）」
            const region = q.region === 'cn' ? L('国内版', 'China') : '';
            const tag = q.name || (qoders.length > 1 ? `#${q.id}` : '');
            const label = tag ? `Qoder（${[tag, region].filter(Boolean).join(' · ')}）` : QODER_REGIONS[q.region].label;
            out.push({ id: i === 0 ? 'qoder' : `qoder:${q.id}`, label, relogin: { action: 'qoder' }, ignoreKey: `qoder:${q.id}`, run: () => qoderCheckin(q.pat, q.region) });
        });
        // 豆包：用户粘贴的 Cookie，每个账号一个
        const doubaos = await loadDoubaos(this.ctx);
        doubaos.forEach((d, i) => {
            const tag = d.name || (doubaos.length > 1 ? `#${d.id}` : '');
            out.push({ id: i === 0 ? 'doubao' : `doubao:${d.id}`, label: tag ? L(`豆包（${tag}）`, `Doubao (${tag})`) : L('豆包', 'Doubao'), relogin: { action: 'doubao' }, ignoreKey: `doubao:${d.id}`, run: () => doubaoCheckin(d.cookie, d.seed) });
        });
        // OfficeAce（华为云）：浏览器登录过的账号；临时密钥快到期先续期（续期令牌只能用一次，换完马上存）
        const officeaces = await loadOfficeAces(this.ctx);
        officeaces.forEach((o, i) => {
            const tag = o.name || (officeaces.length > 1 ? `#${o.id}` : '');
            out.push({
                id: i === 0 ? 'officeace' : `officeace:${o.id}`,
                label: tag ? `OfficeAce（${tag}）` : 'OfficeAce',
                relogin: { action: 'officeace' },
                ignoreKey: `officeace:${o.id}`,
                run: async () => {
                    let cred = ((await loadOfficeAces(this.ctx)).find((x) => x.id === o.id) ?? o).cred;
                    if (officeAceExpiring(cred)) {
                        cred = await refreshOfficeAce(cred);
                        await updateOfficeAce(this.ctx, o.id, cred);
                    }
                    return officeAceClaim(cred);
                },
            });
        });
        // Trae：本机装了并登录过 Trae 才有（读它自己的登录信息，不需要另外设置；VPS 上一般没有）。每个账号签一次
        // Trae 先去掉停掉的再排 id，剩下的第一个照旧叫 trae
        const traes = (await findTraeCredentials().catch(() => [])).filter((t) => !ignored.has(`trae:${t.accountId ?? t.source}`));
        traes.forEach((t, i) => {
            const id = i === 0 ? 'trae' : `trae:${t.accountId ?? t.source}`;
            out.push({
                id,
                label: traes.length > 1 ? `Trae（${t.accountId ? `…${t.accountId.slice(-4)}` : t.source}）` : 'Trae',
                // 登录是从哪读到的，就去哪重新登录：桌面 App 打开它，CLI 运行一次（§14.60）
                ignoreKey: `trae:${t.accountId ?? t.source}`,
                relogin: !t.source.startsWith('~') && t.source !== 'Trae CLI' ? { action: 'app', app: t.source } : { action: 'cli', command: 'trae-cli', from: t.source.startsWith('~') ? `${t.source}/trae-jwt-token` : t.source },
                run: async () => traeCheckin((await findTraeCredentials()).find((x) => (x.accountId ?? x.source) === (t.accountId ?? t.source)) ?? t),
            });
        });
        // MiniMax Code、WPS 灵犀、DuMate、AStudio（移植自 dsh-checkin-all，设计 §14.28）：本机 App 登录着就签
        out.push(...(await extCheckers(log_, ignored).catch(() => [])));
        return out.filter((c) => !c.ignoreKey || !ignored.has(c.ignoreKey));
    }
    async checkinStatus() {
        const file = await loadCheckin(this.ctx.paths.home);
        const checkers = await this.checkers();
        const hints = await this.checkinHints();
        const qoders = await loadQoders(this.ctx);
        const extra = await listWorkbuddyAccounts(this.ctx.paths.home, 'workbuddy');
        const extraAi = await listWorkbuddyAccounts(this.ctx.paths.home, 'workbuddy-ai');
        const ids = new Set(checkers.map((c) => c.id));
        return {
            auto: file.auto !== false,
            date: beijingNow().date,
            // 删掉的账号今天的结果不再显示
            // 失败的带上怎么办；登录过期的再带上怎么重新登录（签到卡片据此给按钮，§14.60）
            results: await Promise.all(todayResults(file).filter((r) => ids.has(r.id)).map(async (r) => {
                if (r.state !== 'failed')
                    return r;
                const checker = checkers.find((c) => c.id === r.id);
                const found = checker?.relogin;
                // 「打开 App」按钮：能替用户打开（macOS / Windows）才给；Trae 还要求这个 App 确实装着（卸载后留下的旧登录不给按钮）
                const relogin = found?.action === 'app' ? { ...found, openable: canOpenApps() && (r.id.startsWith('trae') ? (await traeAppInstalled(found.app)) !== false : true) } : found;
                const offer = shouldOfferRelogin(r.message ?? '', checker);
                return { ...r, advice: checkinAdvice(r.id, r.message ?? '', relogin), ...(offer ? { relogin } : {}) };
            })),
            available: checkers.map((c) => ({ id: c.id, label: c.label, ...(c.ignoreKey ? { ignorable: true } : {}) })),
            ignored: file.ignored ?? [],
            qoder: { configured: qoders.length > 0, ...(qoders[0] ? { region: qoders[0].region } : {}) },
            accounts: {
                workbuddy: extra.map((a) => ({ uid: a.uid, label: L(`WorkBuddy 国内版（${accountTag(a.nickname, a.uid)}）`, `WorkBuddy (China) (${accountTag(a.nickname, a.uid)})`) })),
                'workbuddy-ai': extraAi.map((a) => ({ uid: a.uid, label: L(`WorkBuddy 国际版（${accountTag(a.nickname, a.uid)}）`, `WorkBuddy International (${accountTag(a.nickname, a.uid)})`) })),
                qoder: qoders.map((q, i) => ({ id: q.id, label: checkers.find((c) => c.id === (i === 0 ? 'qoder' : `qoder:${q.id}`))?.label ?? q.id, region: q.region })),
                doubao: (await loadDoubaos(this.ctx)).map((d, i) => ({ id: d.id, label: checkers.find((c) => c.id === (i === 0 ? 'doubao' : `doubao:${d.id}`))?.label ?? d.id })),
                officeace: (await loadOfficeAces(this.ctx)).map((o, i) => ({ id: o.id, label: checkers.find((c) => c.id === (i === 0 ? 'officeace' : `officeace:${o.id}`))?.label ?? o.id })),
            },
            // 能不能从本机的豆包电脑版 / 浏览器读登录（看守护进程所在的机器，不是看浏览器）
            localRead: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : null,
            // 支持、但这台还没设置的（签到卡片里列出来，旁边就是「添加」）
            missing: [
                ...(checkers.some((c) => checkinKind(c.id) === 'workbuddy') ? [] : [{ id: 'workbuddy', label: L('WorkBuddy 国内版', 'WorkBuddy (China)'), action: 'workbuddy' }]),
                ...(checkers.some((c) => checkinKind(c.id) === 'workbuddy-ai') ? [] : [{ id: 'workbuddy-ai', label: L('WorkBuddy 国际版', 'WorkBuddy International'), action: 'workbuddy-ai' }]),
                ...(checkers.some((c) => checkinKind(c.id) === 'qoder') ? [] : [{ id: 'qoder', label: 'Qoder', action: 'qoder' }]),
                // 本机豆包电脑版 / 浏览器登录着豆包：说出来，点「添加」就能自动读（只看有没有登录，不解密）
                ...(checkers.some((c) => checkinKind(c.id) === 'doubao') ? [] : [{ id: 'doubao', label: L('豆包', 'Doubao'), action: 'doubao', found: (await findDoubaoLogins().catch(() => [])).map((f) => f.label) }]),
                ...(checkers.some((c) => checkinKind(c.id) === 'officeace') ? [] : [{ id: 'officeace', label: L('OfficeAce（华为云）', 'OfficeAce (Huawei Cloud)'), action: 'officeace' }]),
                // 点过「不再签」的不算「这台还能签」（不然停掉的又被列出来）
                ...(checkers.some((c) => checkinKind(c.id) === 'trae') || (file.ignored ?? []).some((x) => checkinKind(x.key) === 'trae') ? [] : [{ id: 'trae', label: 'Trae', reason: L('这台没装 Trae：要在装了 Trae 的电脑上签', 'Trae is not installed here: it is checked in on a computer with Trae') }]),
                ...extMissing(new Set([...checkers.map((c) => checkinKind(c.id)), ...(file.ignored ?? []).map((x) => checkinKind(x.key))])),
            ]
                // 停掉的家不再列成「这台还能签」（不然刚停又被催着加回来）
                .filter((m) => !(file.ignored ?? []).some((x) => checkinKind(x.key) === m.id))
                .map((m) => ({ ...m, ...(hints.get(m.id) ? { hint: hints.get(m.id) } : {}) })),
        };
    }
    /**
     * 签到和免费池互相提示（§14.38）：签到项 → 一句话。
     * 免费池里有额度要每天签到才有（needsCheckin）→「免费池里的 X 要每天签到才有额度」；
     * 接入了同一家公司的 API → 「你接入了同一家的 X」。
     */
    async checkinHints() {
        const out = new Map();
        try {
            const entries = (await this.free.catalog()).entries;
            const secrets = await loadSecrets(this.ctx);
            const connected = new Set(Object.keys(secrets.apikeys ?? {}));
            for (const e of entries) {
                if (e.kind === 'api' && e.needsCheckin && e.source && connected.has(e.source))
                    out.set(e.needsCheckin, L(`免费池里的「${e.name}」要每天签到才有额度`, `"${e.nameEn ?? e.name}" in the free pool needs a daily check-in`));
            }
            for (const c of entries.filter((e) => e.kind === 'checkin' && e.brand && e.checkin)) {
                if (out.has(c.checkin))
                    continue;
                const api = entries.find((e) => e.kind === 'api' && e.brand === c.brand && e.source && connected.has(e.source));
                if (api)
                    out.set(c.checkin, L(`你接入了同一家的「${keyLabel(api.source)}」；签到另送积分，只能在它自己的软件里用`, `You connected "${keyLabel(api.source)}" from the same company; check-in credits are extra and only work in its own app`));
            }
        }
        catch {
            // 目录读不到：不提示
        }
        return out;
    }
    checkinInflight;
    /** 一键签到（force：今天已成功的也再确认一遍） */
    async checkinNow(force = true) {
        // 先占位再 await：以前先 await checkers() 再赋值，自动签到和手动点同时来会跑两遍签到（§14.49）
        this.checkinInflight ??= (async () => {
            const startedAt = Date.now();
            const result = await runCheckin(this.ctx.paths.home, await this.checkers(), { force, ...(this.ctx.owner ? { owner: this.ctx.owner } : {}) });
            void recordCheckinAttempts(this.ctx.paths.home, result.filter((r) => Date.parse(r.at) >= startedAt && (r.state === 'signed' || r.state === 'already' || r.state === 'failed')).map((r) => ({ state: r.state, at: r.at })), this.ctx.owner).catch(() => { });
            return result;
        })().finally(() => (this.checkinInflight = undefined));
        await this.checkinInflight;
        // 有的免费额度要当天签上才算（§14.38）：签完重新同步，免费池和模型名跟着变
        void this.resync();
        return this.checkinStatus();
    }
    /** 自动签到：到点且有没签上的就签 */
    async autoCheckin() {
        const file = await ensureJitter(this.ctx.paths.home, this.ctx.owner).catch(() => null);
        if (!file)
            return;
        const checkers = await this.checkers();
        if (!autoDue(file, checkers))
            return;
        const results = await this.checkinNow(false).catch(() => null);
        if (results)
            log_(`daemon: auto check-in ${results.results.map((r) => `${r.id}=${r.state}`).join(' ')}`);
    }
    /** 加一个 Qoder 令牌（同一个令牌再加 = 改名字 / 区域） */
    async addQoderPat(pat, region, name) {
        if (!pat || /\s/.test(pat) || pat.length < 8)
            throw new DshModelError('invalid_key', L('这看起来不是 Qoder 的个人访问令牌', 'That does not look like a Qoder access token'));
        await exchangePat(pat, region); // 换得到短期 token 才算可用
        await addQoder(this.ctx, { pat, region, ...(name ? { name } : {}) });
    }
    async removeQoderPat(id) {
        await removeQoder(this.ctx, id);
    }
    /** 加一个豆包账号：先用这份 Cookie 查一次签到任务，查得到才保存 */
    async addDoubaoCookie(raw, name) {
        const cookie = normalizeCookie(raw);
        if (cookie.length < 20 || !cookie.includes('='))
            throw new DshModelError('invalid_key', L('这看起来不是豆包的 Cookie：要从浏览器开发者工具里复制整串 Cookie（形如 a=1; b=2; …）', 'That does not look like a Doubao cookie: copy the whole Cookie string from the browser developer tools (like a=1; b=2; …)'));
        const seed = randomBytes(16).toString('hex');
        let st;
        try {
            st = await doubaoStatus(cookie, seed);
        }
        catch (error) {
            if (error instanceof DoubaoAuthError)
                throw new DshModelError('key_rejected', L('豆包说这份 Cookie 没有登录或已过期：在浏览器里登录 doubao.com 后重新复制', 'Doubao says this cookie is signed out or expired: sign in at doubao.com in the browser and copy it again'));
            throw new DshModelError('doubao_failed', String(error.message ?? error));
        }
        if (st.checkedIn === null)
            throw new DshModelError('doubao_no_task', L('这个豆包账号没有签到任务：只有个人账号能领每日额度，飞书企业账号不行。请换成个人账号登录后再复制 Cookie', 'This Doubao account has no check-in task: only personal accounts get the daily credits, not Feishu enterprise accounts. Sign in with a personal account and copy the cookie again'));
        await addDoubao(this.ctx, { cookie, seed, ...(name ? { name } : {}) });
    }
    /**
     * 从本机找豆包登录（豆包电脑版、Chrome、Edge、Brave），读出 Cookie 加成签到账号。
     * macOS 会弹窗问用户是否允许读钥匙串；同一个账号在几处都登录着只加一次，已加过的换成新的 Cookie。
     */
    async scanDoubao() {
        const logins = await findDoubaoLogins();
        if (!logins.length)
            throw new DshModelError('doubao_not_found', L('这台电脑上没找到登录着的豆包：先在豆包电脑版或浏览器里登录 doubao.com，或用下面的「手动粘贴 Cookie」', 'No signed-in Doubao found on this computer: sign in to doubao.com in the Doubao app or a browser first, or paste the cookie by hand below'));
        const added = [];
        const skipped = [];
        const seen = new Set();
        for (const login of logins) {
            let cookie;
            try {
                cookie = await readDoubaoCookie(login);
            }
            catch (error) {
                skipped.push({ label: login.label, reason: error instanceof CookieAccessDenied ? L('没有允许读取（钥匙串弹窗里点了拒绝）', 'access was not allowed in the keychain prompt') : String(error.message ?? error) });
                continue;
            }
            const uid = cookieValue(cookie, 'uid_tt') ?? cookie;
            if (seen.has(uid))
                continue;
            seen.add(uid);
            const existing = (await loadDoubaos(this.ctx)).find((d) => cookieValue(d.cookie, 'uid_tt') === uid);
            const seed = existing?.seed ?? randomBytes(16).toString('hex');
            try {
                const st = await doubaoStatus(cookie, seed);
                if (st.checkedIn === null) {
                    skipped.push({ label: login.label, reason: L('读到了登录，但豆包没给这个账号开「每日签到」：它的任务面板里只有一次性的新手任务（选工作领域、生成文档 / PPT 等，要在豆包里自己做）。飞书企业账号也是这样。打开豆包电脑版看看有没有「每日签到」，有的话告诉开发者', 'Signed in, but Doubao has not given this account a daily check-in: its task panel only has one-off starter tasks (pick a work field, make a document / slides…, done inside Doubao). Feishu enterprise accounts look like this too. Check whether the Doubao app shows a daily check-in, and tell the developer if it does') });
                    continue;
                }
            }
            catch (error) {
                skipped.push({ label: login.label, reason: error instanceof DoubaoAuthError ? L('登录已过期：在那里重新登录豆包', 'the sign-in expired: sign in to Doubao there again') : String(error.message ?? error) });
                continue;
            }
            await addDoubao(this.ctx, { cookie, seed, from: login.label, ...(existing?.name ? {} : { name: login.label }) });
            added.push(login.label);
        }
        return { added, skipped };
    }
    /**
     * 加一个 OfficeAce 签到账号：给出华为云登录链接，用户在浏览器里登录后，我们按 state 取回授权码换临时密钥。
     * 回调落在华为云自己的服务上，所以 VPS 上也能用（链接在哪台电脑的浏览器里打开都行）。
     */
    async startOfficeAceCheckinLogin() {
        const start = await startOfficeAceLogin().catch((error) => {
            throw new DshModelError('login_failed', String(error.message ?? error));
        });
        const s = {
            id: `oa-${randomBytes(8).toString('hex')}`,
            source: 'officeace-checkin',
            kind: 'link',
            status: 'pending',
            needsPaste: false,
            url: start.url,
            startedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            abort: new AbortController(),
        };
        this.sessions.set(s.id, s);
        void (async () => {
            const deadline = Date.parse(s.expiresAt);
            while (s.status === 'pending' && !s.abort.signal.aborted && Date.now() < deadline) {
                const code = await pollOfficeAceCode(start.state);
                if (code) {
                    try {
                        const cred = await exchangeOfficeAceCode(code, start.codeVerifier, start.dpopPrivateJwk);
                        await addOfficeAce(this.ctx, cred);
                        s.status = 'ok';
                        void this.checkinNow(false).catch(() => { });
                    }
                    catch (error) {
                        s.status = 'error';
                        s.error = String(error.message ?? error);
                    }
                    return;
                }
                await new Promise((r) => setTimeout(r, 2000));
            }
            if (s.status === 'pending') {
                s.status = 'error';
                s.error = L('等待登录超时：请重新点「添加」再登录一次', 'Timed out waiting for sign-in: click Add and sign in again');
            }
        })();
        return publicSession(s);
    }
    /**
     * 华为 CodeArts 签到：浏览器登录华为云换临时 AK/SK。回调在本机 127.0.0.1（照 dsh-checkin-all），
     * 所以浏览器要和 dsh-model 在同一台电脑上；VPS 上改为手动填 AK/SK。
     */
    async startCodeArtsLogin() {
        const p = codeartsProvider(log_);
        p.cancelLogin();
        const start = (await p.loginStart().catch((error) => {
            throw new DshModelError('login_failed', String(error.message ?? error));
        }));
        const s = {
            id: `ca-${randomBytes(8).toString('hex')}`,
            source: 'codearts-checkin',
            kind: 'link',
            status: 'pending',
            needsPaste: false,
            url: start.verificationUri,
            startedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + start.expiresInSec * 1000).toISOString(),
            abort: new AbortController(),
        };
        this.sessions.set(s.id, s);
        void p
            .loginWait({ timeoutMs: start.expiresInSec * 1000 })
            .then(() => {
            s.status = 'ok';
            void this.checkinNow(false).catch(() => { });
        })
            .catch((error) => {
            if (s.status === 'pending') {
                s.status = 'error';
                s.error = String(error.message ?? error);
            }
        });
        s.abort.signal.addEventListener('abort', () => p.cancelLogin());
        return publicSession(s);
    }
    /**
     * MiniMax Code 签到：设备码登录（和 App 里「登录」同一条 OAuth 链路）。
     * 浏览器打开验证链接 / 输入 userCode，授权完成后新凭据写回 MiniMax Code 的 auth 目录，下次签到自动用上。
     */
    async startMinimaxLogin() {
        // 同一家只留一个进行中的登录：旧的先取消，免得旧会话的取消把新会话一起关了
        for (const old of this.sessions.values())
            if (old.source === 'minimax-checkin' && old.status === 'pending')
                this.cancelSession(old.id);
        const p = minimaxProvider(log_);
        p.cancelLogin();
        const start = (await p.loginStart().catch((error) => {
            throw new DshModelError('login_failed', String(error.message ?? error));
        }));
        const s = {
            id: `mm-${randomBytes(8).toString('hex')}`,
            source: 'minimax-checkin',
            kind: 'device',
            status: 'pending',
            needsPaste: false,
            url: start.verificationUriComplete || start.verificationUri,
            userCode: start.userCode,
            startedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + start.expiresInSec * 1000).toISOString(),
            abort: new AbortController(),
        };
        this.sessions.set(s.id, s);
        void p
            .loginWait({ timeoutMs: start.expiresInSec * 1000 })
            .then(() => {
            s.status = 'ok';
            void this.checkinNow(false).catch(() => { });
        })
            .catch((error) => {
            if (s.status === 'pending') {
                s.status = 'error';
                s.error = String(error.message ?? error);
            }
        });
        s.abort.signal.addEventListener('abort', () => p.cancelLogin());
        return publicSession(s);
    }
    /**
     * 有道 LobsterAI 签到：浏览器打开门户登录页，授权码回调到本机 127.0.0.1 换令牌。
     * 和 dsh-checkin-all 一样：本机时回调自动完成；VPS / 远程时浏览器打不开 127.0.0.1，
     * 登录弹窗里把地址栏那一整条回调地址贴回来也能完成（校验 state 后换令牌）。
     */
    async startLobsteraiLogin() {
        // 同一家只留一个进行中的登录：旧的先取消，免得旧会话的取消把新会话一起关了
        for (const old of this.sessions.values())
            if (old.source === 'lobsterai-checkin' && old.status === 'pending')
                this.cancelSession(old.id);
        const p = lobsteraiProvider(log_);
        p.cancelLogin();
        const start = (await p.loginStart().catch((error) => {
            throw new DshModelError('login_failed', String(error.message ?? error));
        }));
        const s = {
            id: `lob-${randomBytes(8).toString('hex')}`,
            source: 'lobsterai-checkin',
            kind: 'link',
            status: 'pending',
            needsPaste: this.ctx.mode === 'vps',
            url: start.verificationUri,
            startedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + start.expiresInSec * 1000).toISOString(),
            abort: new AbortController(),
        };
        s.onPaste = async (input) => {
            const r = (await p.loginSubmit(input));
            if (!r?.ok)
                throw new Error(r?.message || 'callback rejected');
        };
        this.sessions.set(s.id, s);
        void p
            .loginWait({ timeoutMs: start.expiresInSec * 1000 })
            .then(() => {
            s.status = 'ok';
            void this.checkinNow(false).catch(() => { });
        })
            .catch((error) => {
            if (s.status === 'pending') {
                s.status = 'error';
                s.error = String(error.message ?? error);
            }
        });
        s.abort.signal.addEventListener('abort', () => p.cancelLogin());
        return publicSession(s);
    }
    /** 加一个 WorkBuddy 签到账号：打开链接授权（同来源登录一样），存成单独一份，只用来签到。国际版弹国际版授权页 */
    async startWorkbuddyCheckinLogin(region = 'cn') {
        const all = await loadAll(this.ctx);
        const home = this.ctx.paths.home;
        const intl = region === 'intl';
        const variant = intl ? AI_VARIANT : CN_VARIANT;
        const dir = workbuddyAccountsDirFor(home, intl ? 'workbuddy-ai' : 'workbuddy');
        const s = {
            id: `wbc-${randomBytes(8).toString('hex')}`,
            source: intl ? 'workbuddy-ai-checkin' : 'workbuddy-checkin',
            kind: 'link',
            status: 'pending',
            needsPaste: false,
            startedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            abort: new AbortController(),
        };
        this.sessions.set(s.id, s);
        const tmp = join(dir, `.pending-${s.id}.json`);
        let urlReady;
        const ready = new Promise((r) => (urlReady = r));
        void workbuddyLogin(variant, home, { proxy: all.config.proxy, owner: this.ctx.owner, signal: s.abort.signal, file: tmp, onUrl: (url) => { s.url = url; urlReady(); } })
            .then(async (cred) => {
            const uid = cred.uid || randomBytes(4).toString('hex');
            const primary = this.runtimes.find((r) => r.variant.id === variant.id);
            const primaryUid = primary ? (await primary.wbStore.resolve().catch(() => null))?.uid : undefined;
            if (primaryUid && primaryUid === uid) {
                await rm(tmp, { force: true });
                s.status = 'error';
                s.error = intl
                    ? L('这个账号就是来源里登录的 WorkBuddy 国际版，已经在签到了。请在浏览器里换另一个账号授权', 'This is the WorkBuddy International account already signed in under Sources, so it is checked in already. Authorise a different account')
                    : L('这个账号就是来源里登录的 WorkBuddy，已经在签到了。请在浏览器里换另一个账号授权', 'This is the WorkBuddy account already signed in under Sources, so it is checked in already. Authorise a different account');
                return;
            }
            await rename(tmp, join(dir, `${uid.replace(/[^A-Za-z0-9_-]/g, '_')}.json`));
            s.status = 'ok';
            void this.checkinNow(false).catch(() => { });
        })
            .catch(async (error) => {
            await rm(tmp, { force: true }).catch(() => { });
            if (s.status === 'pending') {
                s.status = 'error';
                s.error = String(error.message ?? error);
            }
            urlReady();
        });
        await Promise.race([ready, new Promise((r) => setTimeout(r, 30_000))]);
        if (s.status === 'error')
            throw new DshModelError('login_failed', s.error ?? 'login failed');
        return publicSession(s);
    }
    // —— 更新 / 卸载（管理页的按钮）——
    selfJob;
    /** 版本与能不能在页面上自管理（VPS 上要 root，只给命令） */
    async selfInfo() {
        const vps = this.ctx.mode === 'vps';
        let log = '';
        if (this.selfJob)
            log = await readFile(this.selfJob.log, 'utf8').catch(() => '');
        return {
            // 正在跑的版本（不是磁盘上的）：装了新版还没重启时两者不同，页面据此提示
            version: RUNNING_VERSION,
            ...(pkgVersion() !== RUNNING_VERSION ? { installed: pkgVersion() } : {}),
            latest: await latestVersion(),
            canManage: !vps || (await adminInstalled()),
            ...(this.selfJob ? { job: { action: this.selfJob.action, startedAt: this.selfJob.startedAt, log: log.replace(/\x1b\[[0-9;]*m/g, '').slice(-6000) } } : {}),
            commands: vps
                ? { update: 'sudo npm install -g dsh-model@latest && sudo dsh-model setup', uninstall: 'sudo dsh-model uninstall' }
                : { update: 'dsh-model update', uninstall: 'dsh-model uninstall' },
        };
    }
    /**
     * 在独立进程里跑 update / uninstall：两者都会重启或移除守护进程本身，所以不能在守护进程里做。
     * 用 detached 让它脱离守护进程的进程组（launchd 重启服务时不会被一起杀掉）。
     */
    async startSelfJob(action, opts = {}) {
        // 同一时间只跑一个（实测：连点两次会起两个更新、日志互相覆盖）
        if (this.selfJob && Date.now() - Date.parse(this.selfJob.startedAt) < 10 * 60 * 1000) {
            if (this.selfJob.pid && !alive(this.selfJob.pid))
                this.selfJob = undefined;
            else
                return { started: false, log: this.selfJob.log };
        }
        const log = selfJobLog(this.ctx, action);
        if (this.ctx.mode === 'vps') {
            // 守护进程是 dsh 用户：写请求单，由 dsh-model-admin（root）执行
            if (!(await adminInstalled()))
                throw new DshModelError('needs_root', L('服务器上要 root 权限，请在终端里执行命令（重跑一次 sudo dsh-model setup 之后就能在页面上点）', 'On the server this needs root; run the command in a terminal (after re-running sudo dsh-model setup, the buttons work here)'));
            const req = { action, keepAuth: opts.keepAuth === true, lang: lang() };
            await atomicWrite(adminRequestPath(this.ctx), JSON.stringify(req), { mode: 0o600 });
            this.selfJob = { action, startedAt: new Date().toISOString(), log };
            log_(`daemon: requested ${action} from dsh-model-admin`);
            return { started: true, log };
        }
        const args = action === 'update' ? ['update'] : ['uninstall', '--yes', '--remove-plugin', ...(opts.keepAuth ? ['--keep-auth'] : [])];
        const cmd = [process.execPath, join(PKG_ROOT, 'bin', 'dsh-model.js'), ...args, '--lang', lang()];
        const env = { ...process.env, NO_COLOR: '1', NODE_NO_WARNINGS: '1', ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) };
        let pid;
        if (this.ctx.platform === 'linux' && !this.ctx.detached && (await which('systemd-run'))) {
            // Linux 的 systemd --user 重启服务会杀掉整个 cgroup：交给 systemd-run 另起一个
            const keepEnv = ['PATH', 'HOME', 'LANG', 'DSH_HOME', 'DSH_MODEL_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'].filter((k) => process.env[k]).map((k) => `--setenv=${k}=${process.env[k]}`);
            const viaSystemd = ['--user', '--collect', '--quiet', ...keepEnv, '--setenv=NO_COLOR=1', '/bin/sh', '-c', 'log="$1"; shift; exec "$@" >"$log" 2>&1', 'sh', log, ...cmd];
            spawn('systemd-run', viaSystemd, { detached: true, stdio: 'ignore', env }).unref();
        }
        else {
            pid = spawnDetached(cmd[0], cmd.slice(1), { log, env });
        }
        this.selfJob = { action, startedAt: new Date().toISOString(), log, ...(pid ? { pid } : {}) };
        log_(`daemon: started ${action}${pid ? ` (pid ${pid})` : ''}`);
        return { started: true, log };
    }
    /** 「测一下」：经引擎发一句很短的话，看能不能用、多久回复（会用掉一点点额度） */
    async testModel(model, opts = {}) {
        if (!model || model.length > 200)
            throw new DshModelError('bad_model', L('model 不合法', 'invalid model'));
        const all = await loadAll(this.ctx);
        const started = Date.now();
        let res;
        try {
            res = await fetch(`http://127.0.0.1:${all.config.port}/v1/chat/completions`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${dshKey(all.keys)}`, 'Content-Type': 'application/json' },
                // 和 dsh 的真实请求一样带一个工具（§14.42）：dsh 每次都带工具，不支持工具调用的模型在 dsh 里用不了，测试要能测出来
                body: JSON.stringify({ model, max_tokens: 256, stream: false, messages: [{ role: 'user', content: L('只回复一个字：好', 'Reply with one word: ok') }], tools: [{ type: 'function', function: { name: 'noop', description: 'Does nothing. Do not call it.', parameters: { type: 'object', properties: {} } } }] }),
                signal: AbortSignal.timeout(90_000),
            });
        }
        catch (error) {
            return { ok: false, ms: Date.now() - started, advice: L('请求没有完成（超时或网络问题）', 'The request did not finish (timeout or network)'), message: String(error.message ?? error) };
        }
        const ms = Date.now() - started;
        const text = await res.text();
        if (res.ok) {
            let reply = '';
            try {
                const m = JSON.parse(text).choices?.[0]?.message;
                reply = (m?.content || (m?.reasoning_content ? L('（只返回了思考过程）', '(only reasoning returned)') : '')).trim().slice(0, 80);
            }
            catch {
                // 不是 JSON 也算通了
            }
            // 测试只发一句短话；WorkBuddy 会拦带 dsh 内置说明的真实对话（2026-10），通过不代表在 dsh 里能用
            const note = /^workbuddy(-ai)?\//.test(model) ? L('这只是一句短测试；WorkBuddy 会拦下 dsh 里的真实对话', 'Only a short test; WorkBuddy blocks real conversations from dsh') : undefined;
            // 按 dsh 的真实请求（带工具）测通了：记下时间（§14.43）
            const h = await loadModelHealth(this.ctx.paths.home);
            h.verified = { ...h.verified, [model]: new Date().toISOString() };
            await saveModelHealth(this.ctx.paths.home, h, this.ctx.owner);
            return { ok: true, ms, reply, ...(note ? { note } : {}) };
        }
        let message = text.slice(0, 300);
        let code;
        try {
            const e = JSON.parse(text).error ?? {};
            code = e.code;
            message = String(e.last_upstream_error || e.message || message).slice(0, 300);
        }
        catch {
            // 原样
        }
        const c = classify({ status: res.status, ...(code ? { code } : {}), message });
        const retryAt = c.kind === 'rate' || c.kind === 'quota' ? await this.retryAtOf(model, res.headers.get('retry-after')) : undefined;
        // 测出来是「dsh 用不了」的（不支持工具、模型没了、key 不对）：马上记下，从 dsh 模型列表里去掉
        const learned = await this.learnModelHealth([{ model, source: model.includes('/') ? model.split('/')[0] : '', status: res.status, message, at: new Date().toISOString() }], { resync: !opts.sweep });
        const why = learnOne({ model, source: '', status: res.status, message, at: '' });
        const advice = why?.kind === 'no_tools'
            ? L('这个模型不支持工具调用，而 dsh 每次都要用工具，所以在 dsh 里用不了。已从 dsh 的模型列表里去掉', 'This model does not support tool calls, which dsh always uses, so it cannot work in dsh. It was taken out of the dsh model list')
            : why?.kind === 'bad_key' ? L('这家的 key 不对：在「来源」里重新填一把。它的模型已先从 dsh 的模型列表里去掉', 'This provider rejected the key: enter a new one under Sources. Its models were taken out of the dsh model list for now')
                : why?.kind === 'max_tokens' ? L(`这个模型最多输出 ${why.maxTokens} token，已记下并告诉 dsh，再试一次就好`, `This model outputs at most ${why.maxTokens} tokens; dsh now knows, try again`)
                    : c.advice;
        return { ok: false, ms, status: res.status, advice, message, ...(retryAt ? { retryAt } : {}), ...(learned ? { learned: true } : {}) };
    }
    /**
     * 限流 / 额度用完的模型什么时候能再用（§14.35「说清楚」）：上游的 Retry-After → 免费池对这家的冷却 →
     * 这家套餐用量里用满了的窗口最晚的重置时间。都不知道就不说，不猜。
     */
    async retryAtOf(model, retryAfter) {
        if (retryAfter) {
            const n = Number(retryAfter);
            if (Number.isFinite(n) && n > 0)
                return new Date(Date.now() + n * 1000).toISOString();
            const t = Date.parse(retryAfter);
            if (Number.isFinite(t) && t > Date.now())
                return new Date(t).toISOString();
        }
        const source = model.includes('/') ? model.split('/')[0] : undefined;
        if (source) {
            const cd = (await this.free.loadState()).cooldown[source];
            if (cd && Date.parse(cd) > Date.now())
                return cd;
        }
        // 订阅模型的名字不带来源前缀：看所有已登录来源里用满了的窗口
        const candidates = source ? [this.usageCache.get(source)].filter(Boolean) : [...this.usageCache.values()];
        const resets = candidates.flatMap((u) => (u.windows ?? []).filter((w) => (w.usedPercent ?? 0) >= 100 && w.resetAt).map((w) => w.resetAt));
        return resets.length ? resets.sort().pop() : undefined;
    }
    /** 这个来源的全部模型，以及哪些显示在 dsh 里 */
    async sourceModels(id) {
        const def = mustSource(id);
        const all = await loadAll(this.ctx);
        const c = (await dshCandidates(this.ctx, all)).get(def.id);
        const list = (c?.models ?? []).map((m) => ({ id: m.id, name: m.name, rate: m.rate, cost: m.cost }));
        const chosen = all.config.dshModels?.[def.id];
        // 默认只勾不花钱的；收费的要用户亲手勾（§14.37）
        const picked = new Set(safePick(list, chosen));
        const rec = new Set(safePick(list, undefined));
        return { custom: chosen !== undefined, models: list.map((m) => ({ id: m.id, name: m.name, selected: picked.has(m.id), recommended: rec.has(m.id), paid: isPaidCost(m.cost) })) };
    }
    /** 保存勾选；null = 恢复默认挑选 */
    async setSourceModels(id, models) {
        const def = mustSource(id);
        if (models !== null && !(Array.isArray(models) && models.every((m) => typeof m === 'string' && m.length < 200))) {
            throw new DshModelError('bad_models', L('models 应是模型 id 列表', 'models must be a list of model ids'));
        }
        await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            const next = { ...all.config.dshModels };
            if (models === null)
                delete next[def.id];
            else
                next[def.id] = [...new Set(models)];
            all.config.dshModels = Object.keys(next).length ? next : undefined;
            await saveAll(this.ctx, all);
        });
        await this.resync();
        return { selected: models === null ? -1 : new Set(models).size };
    }
    /** 组合切换：现有组合，以及能放进组合的模型（按来源分组，顺序同 dsh 下拉框） */
    async combos() {
        const all = await loadAll(this.ctx);
        const cands = await dshCandidates(this.ctx, all);
        const models = [...cands.values()]
            .filter((c) => c.source !== 'combo')
            .flatMap((c) => c.models.map((m) => ({ id: m.id, name: m.name, group: c.source, groupLabel: c.label })));
        return { combos: all.config.combos ?? [], models };
    }
    /** 新建（id 为 null）或修改一个组合 */
    async saveCombo(id, input) {
        const { models: avail } = await this.combos();
        const c = normalizeCombo(input, avail.map((m) => m.id));
        const saved = await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            const list = [...(all.config.combos ?? [])];
            let combo;
            if (id) {
                const i = list.findIndex((x) => x.id === id);
                if (i < 0)
                    throw new DshModelError('no_combo', L(`没有这个组合：${id}`, `No such combo: ${id}`));
                combo = { id, ...c };
                list[i] = combo;
            }
            else {
                combo = { id: comboId(c.name, list.map((x) => x.id)), ...c };
                list.push(combo);
            }
            all.config.combos = list;
            await saveAll(this.ctx, all);
            return combo;
        });
        await this.resync();
        return saved;
    }
    async deleteCombo(id) {
        await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            const list = (all.config.combos ?? []).filter((x) => x.id !== id);
            if (list.length === (all.config.combos ?? []).length)
                throw new DshModelError('no_combo', L(`没有这个组合：${id}`, `No such combo: ${id}`));
            all.config.combos = list.length ? list : undefined;
            await saveAll(this.ctx, all);
        });
        await this.resync();
    }
    /** 引擎转来的 combo/<id> 请求：按顺序逐个试 */
    async runCombo(id, raw, res, signal, log) {
        const all = await loadAll(this.ctx);
        const tier = tierOf(id);
        const onDone = (r) => this.recordRoute(tier ? `free/${tier}` : `combo/${id}`, r);
        if (tier) {
            await this.free.run(tier, await this.poolInputs(), { port: all.config.port, key: dshKey(all.keys), raw, res, signal, ...(log ? { log } : {}), onDone });
            return true;
        }
        const combo = all.config.combos?.find((c) => c.id === id);
        if (!combo)
            return false;
        const meta = compatModelIndex(await loadCompatUpstreams(this.ctx));
        await runCombo({ port: all.config.port, key: dshKey(all.keys), combo, raw, res, signal, ...(log ? { log } : {}), onDone, maxTokensOf: (m) => meta.get(m)?.maxTokens });
        return true;
    }
    // —— 看得见：每次请求谁回答的、最近 24 小时花在哪（设计 §14.35） ——
    recordRoute(route, r) {
        this.routes.push({ at: new Date().toISOString(), route, ...r });
        if (route.startsWith('free/'))
            void recordFreeRequest(this.ctx.paths.home, Boolean(r.answered), this.ctx.owner).catch(() => { });
        if (this.routes.length > 200)
            this.routes = this.routes.slice(-200);
    }
    /** 最近的免费池 / 组合请求（新的在前） */
    recentRoutes(limit = 50) {
        return this.routes.slice(-limit).reverse();
    }
    /**
     * 最近 24 小时的账单：按花费类别（免费 / 扣积分 / 计费 / 订阅 / 本机）合计请求数和 token；
     * 计费的逐个模型列出来。free/、combo/ 是外壳（里面真正调用的模型会单独记一笔），不重复算。
     * model 给了就顺便回答这个模型的花费类别和用量（输入框读数用）。
     */
    /** dsh 的模型列表里只放免费的（§14.36） */
    async setFreeOnly(on) {
        await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            all.config.dshFreeOnly = on || undefined;
            await saveAll(this.ctx, all);
        });
        await this.resync();
    }
    async spend(model) {
        const index = compatModelIndex(await loadCompatUpstreams(this.ctx));
        const costOf = (alias) => index.get(alias)?.cost ?? 'subscription';
        const snap = this.stats.snapshot();
        const empty = () => ({ requests: 0, tokens: 0 });
        const classes = { free: empty(), credits: empty(), paid: empty(), local: empty(), mixed: empty(), subscription: empty() };
        const paid = [];
        for (const [alias, st] of Object.entries(snap.byModel)) {
            if (alias.startsWith('free/') || alias.startsWith('combo/'))
                continue;
            const c = costOf(alias);
            const tokens = st.d1.inputTokens + st.d1.outputTokens;
            classes[c].requests += st.d1.requests;
            classes[c].tokens += tokens;
            if (c === 'paid' || c === 'mixed')
                paid.push({ model: alias, requests: st.d1.requests, tokens });
        }
        paid.sort((a, b) => b.tokens - a.tokens);
        let one;
        if (model) {
            const st = snap.byModel[model]?.d1;
            const last = this.routes.slice().reverse().find((r) => r.route === model);
            const m = index.get(model);
            one = {
                id: model,
                cost: costOf(model),
                ...(m?.dshName ? { name: m.dshName } : {}),
                ...(m?.giftFirst ? { giftFirst: true } : {}),
                requests: st?.requests ?? 0,
                tokens: st ? st.inputTokens + st.outputTokens : 0,
                inputTokens: st?.inputTokens ?? 0,
                cachedTokens: st?.cachedTokens ?? 0,
                outputTokens: st?.outputTokens ?? 0,
                ...(last ? { last: { ...(last.answered ? { answered: last.answered } : {}), at: last.at, tried: last.tried.length } } : {}),
            };
        }
        return { window: '24h', freeOnly: (await loadAll(this.ctx)).config.dshFreeOnly === true, classes, paid, ...(one ? { model: one } : {}) };
    }
    // —— 免费额度（设计 §14.25–14.27） ——
    /** 免费池要的输入：配置、将要写进引擎的上游、secrets */
    async poolInputs() {
        const all = await loadAll(this.ctx);
        const checkers = await this.checkers().catch(() => []);
        return {
            config: { ...(all.config.freePool ?? {}), checkedIn: await checkedInKinds(this.ctx.paths.home).catch(() => []) },
            upstreams: await loadCompatUpstreams(this.ctx),
            secrets: await loadSecrets(this.ctx),
            disabled: new Set(all.config.disabledSources ?? []),
            keyCat: await loadKeyCatalog(this.ctx.paths.home),
            checkinKinds: new Set(checkers.map((c) => checkinKind(c.id))),
        };
    }
    async freeOverview() {
        return this.free.overview(await this.poolInputs());
    }
    /** 定时探测：距上次拉远程目录不到一天就只比对模型 */
    async discoverFree(force = false) {
        const st = await this.free.loadState();
        const stale = force || !st.catalogCheckedAt || Date.now() - Date.parse(st.catalogCheckedAt) > 24 * 60 * 60 * 1000;
        const n = await this.free.discover({ keyCat: await loadKeyCatalog(this.ctx.paths.home) }, { remote: stale });
        if (stale)
            void this.resync(); // 目录可能变了：免费池成员跟着变
        return n;
    }
    async updatePoolConfig(fn) {
        await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            const cfg = { ...(all.config.freePool ?? {}) };
            fn(cfg);
            all.config.freePool = cfg;
            await saveAll(this.ctx, all);
        });
        await this.resync();
    }
    /** 余额兜底：查一次，有新的「充值余额变少」就重新同步（把这家从免费池里拿掉） */
    async checkFreeBalances() {
        const inp = await this.poolInputs();
        const n = await this.free.checkBalances(inp);
        if (n) {
            void recordBalanceDropAlerts(this.ctx.paths.home, n, this.ctx.owner).catch(() => { });
            log_(`daemon: free pool: paid balance dropped on ${n} source(s); taken out of the pool until the user confirms`);
        }
        // 连续几天只有失败的来源：怀疑免费额度没了（§14.40）
        const m = await this.free.checkHealth(inp);
        if (m)
            log_(`daemon: free pool: ${m} source(s) had only failures for days; taken out until the user retries`);
        if (n || m)
            await this.resync();
        return n + m;
    }
    /** 看一遍免费名单的实时价格（§14.55）；有来源的结果变了就重新同步。返回变了的来源 */
    async checkLivePrices() {
        const cat = await loadRawCatalog(this.ctx.paths.home);
        const userModels = (await loadAll(this.ctx)).config.freePool?.include ?? [];
        const changed = await checkLivePrices(this.ctx.paths.home, activeEntries(cat), { ...(this.ctx.owner ? { owner: this.ctx.owner } : {}), log: log_, userModels });
        if (changed.length)
            await this.resync();
        return changed;
    }
    // —— 从真实请求学会「哪些模型在 dsh 里用不了」（§14.42） ——
    /** 把一批失败并进模型健康记录；有变化就重新同步（模型列表跟着变）。返回有没有变化 */
    async learnModelHealth(failures, opts = {}) {
        const list = failures ?? (await recentFailures(this.ctx.paths.logs, 200).catch(() => []));
        const h = await loadModelHealth(this.ctx.paths.home);
        if (!learnAll(h, list))
            return false;
        await saveModelHealth(this.ctx.paths.home, h, this.ctx.owner);
        if (opts.resync !== false) {
            log_(`daemon: model health learned from failures; resyncing`);
            void this.resync();
        }
        return true;
    }
    // —— 全面体检（§14.43）：不等用户撞上，主动按 dsh 的真实请求把已接入来源的模型测一遍 ——
    sweepInflight;
    sweepProgress;
    /**
     * 开始一次体检（已在跑就接着那次）。only：只测这一家（刚填 key 时）。
     * 只自动测「免费」的模型（免费池、标免费的、本机模型）；收费模型不自动测，免得替用户花钱，留给用户手动「测一下」。
     * 每家之间、每个模型之间隔开，最多 80 个，免得撞免费档的限速。测完一次性同步，不是每学到一个就同步。
     */
    sweepModels(only) {
        this.sweepInflight ??= this.doSweep(only).finally(() => {
            this.sweepInflight = undefined;
            this.sweepProgress = undefined;
        });
        return this.sweepInflight;
    }
    async doSweep(only) {
        const ups = await loadCompatUpstreams(this.ctx);
        const targets = [];
        let paidSkipped = 0;
        for (const u of ups) {
            if (['free', 'combo', 'opencode'].includes(u.name) || u.name.startsWith('workbuddy'))
                continue;
            if (only && u.name !== only)
                continue;
            for (const m of u.models) {
                if (m.alias !== `${u.name}/${m.name}` || m.broken)
                    continue;
                if (m.cost === 'free' || m.cost === 'local')
                    targets.push(m.alias);
                else
                    paidSkipped++;
            }
        }
        const list = targets.slice(0, 80);
        const h0 = await loadModelHealth(this.ctx.paths.home);
        let probes = 0;
        let reasoningChanged = false;
        this.sweepProgress = { startedAt: new Date().toISOString(), ...(only ? { source: only } : {}), total: list.length, done: 0 };
        let ok = 0;
        let broken = 0;
        let skipped = targets.length - list.length;
        let last = '';
        for (const alias of list) {
            const src = alias.split('/')[0];
            // 同一家连着测时多等一会儿（免费档常有每分钟次数限制）
            await new Promise((r) => setTimeout(r, src === last ? 3000 : 500));
            last = src;
            this.sweepProgress.current = alias;
            const r = await this.testModel(alias, { sweep: true }).catch(() => null);
            // 能用的模型顺便测推理档位（§14.56）：一个月测一次，每次体检最多测 20 个
            if (r?.ok && probes < 20 && reasoningDue(h0.reasoning?.[alias])) {
                probes++;
                await new Promise((res) => setTimeout(res, 3000));
                const p = await this.probeReasoning(alias).catch(() => null);
                if (p) {
                    const before = h0.reasoning?.[alias];
                    h0.reasoning = { ...h0.reasoning, [alias]: p };
                    if (before?.via !== p.via || stableJson(before?.levels ?? []) !== stableJson(p.levels ?? []))
                        reasoningChanged = true;
                }
            }
            this.sweepProgress.done++;
            if (r?.ok)
                ok++;
            else if (r?.learned || (r && /工具|tool/.test(r.advice ?? '')))
                broken++;
            else
                skipped++; // 限流、超时、上游出错：这次没测成，下次再测
        }
        const h = await loadModelHealth(this.ctx.paths.home);
        h.lastSweep = { at: new Date().toISOString(), checked: list.length, ok, broken, skipped, paidSkipped };
        // 推理档位只并进这次测过的（体检期间真实请求学到的「被拒」以最新的为准）
        for (const [alias, p] of Object.entries(h0.reasoning ?? {})) {
            const cur = h.reasoning?.[alias];
            if (!cur || cur.at <= p.at)
                h.reasoning = { ...h.reasoning, [alias]: p };
        }
        await saveModelHealth(this.ctx.paths.home, h, this.ctx.owner);
        log_(`daemon: model sweep${only ? ` (${only})` : ''}: ${list.length} checked, ${ok} ok, ${broken} not usable, ${skipped} skipped, ${paidSkipped} paid not tested${probes ? `, ${probes} reasoning probed` : ''}`);
        if (broken || reasoningChanged)
            await this.resync();
    }
    /**
     * 测一个模型认不认推理档位（§14.56）：同一道要想一想的题，用 low 和 high 各问一次（不带工具，经引擎，和 dsh 一样）。
     * high 想得明显更多（思考 token 至少 50，且是 low 的 1.5 倍以上，或 low 根本不想）才算认，声明 low / medium / high。
     * 上游明确拒绝推理参数 → rejected；能用但两档没区别 → none；限流、超时等没测成 → null（下次再测）。
     */
    async probeReasoning(alias) {
        const all = await loadAll(this.ctx);
        const at = () => new Date().toISOString();
        const ask = async (effort) => {
            const res = await fetch(`http://127.0.0.1:${all.config.port}/v1/chat/completions`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${dshKey(all.keys)}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: alias, stream: false, max_tokens: 4096, reasoning_effort: effort, messages: [{ role: 'user', content: REASONING_PROBE_PROMPT }] }),
                signal: AbortSignal.timeout(120_000),
            });
            const text = await res.text();
            if (!res.ok) {
                const learned = learnOne({ model: alias, source: alias.split('/')[0], status: res.status, message: text, at: '' });
                return learned?.kind === 'no_reasoning' ? { rejected: text.slice(0, 200) } : null;
            }
            return { think: thinkingAmount(text) };
        };
        const low = await ask('low');
        if (!low)
            return null;
        if ('rejected' in low)
            return { via: 'rejected', at: at(), detail: low.rejected };
        await new Promise((r) => setTimeout(r, 3000));
        const high = await ask('high');
        if (!high)
            return null;
        if ('rejected' in high)
            return { via: 'rejected', at: at(), detail: high.rejected };
        const detail = `low ${low.think} / high ${high.think}`;
        return reasoningWorks(low.think, high.think) ? { via: 'probed', levels: ['low', 'medium', 'high'], at: at(), detail } : { via: 'none', at: at(), detail };
    }
    /** 页面：用不了的模型、被拒的 key、学到的输出上限，以及「显示用不了的模型」开关 */
    async modelHealthView() {
        const h = await loadModelHealth(this.ctx.paths.home);
        // 推理档位（§14.56）：我们自动开了几个、用户自己设了几个；用户自己开的被上游拒了，只提醒（不替用户关）
        const dshState = (await loadAll(this.ctx)).state.dsh;
        const autoSet = new Set(Object.values(dshState?.autoReasoning ?? {}).flatMap((m) => Object.keys(m)));
        const userSet = new Set(Object.values(dshState?.userReasoning ?? {}).flat());
        const rejectedUser = Object.entries(h.reasoning ?? {}).filter(([m, p]) => p.via === 'rejected' && userSet.has(m)).map(([model, p]) => ({ model, at: p.at, ...(p.detail ? { detail: p.detail } : {}) }));
        const cat = await loadKeyCatalog(this.ctx.paths.home);
        const bad = { ...Object.fromEntries(Object.entries(cat).filter(([, c]) => c.keyInvalid).map(([id, c]) => [id, { message: c.keyInvalid, at: c.updatedAt }])), ...h.badKeys };
        return {
            showBroken: (await loadAll(this.ctx)).config.showBrokenModels === true,
            proof: this.stats.modelProofs('dsh'),
            broken: Object.entries(h.broken).map(([model, b]) => ({ model, ...b })),
            badKeys: Object.entries(bad).map(([source, b]) => ({ source, label: keyLabel(source), ...b })),
            maxTokens: Object.keys(h.maxTokens).length,
            verified: Object.keys(h.verified ?? {}).length,
            reasoning: { auto: autoSet.size, user: userSet.size, rejectedUser },
            ...(h.lastSweep ? { lastSweep: h.lastSweep } : {}),
            ...(this.sweepProgress ? { sweeping: this.sweepProgress } : {}),
        };
    }
    async restoreModel(model) {
        const h = await loadModelHealth(this.ctx.paths.home);
        delete h.broken[model];
        await saveModelHealth(this.ctx.paths.home, h, this.ctx.owner);
        await this.resync();
    }
    async setShowBroken(on) {
        await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            all.config.showBrokenModels = on || undefined;
            await saveAll(this.ctx, all);
        });
        await this.resync();
    }
    /** 用户点「再试一次」：把怀疑没了的额度放回免费池 */
    async freeRetry(source) {
        await this.free.retrySuspect(source);
        await this.free.clearCooldown(source);
        await this.resync();
    }
    /** 用户确认目录里那句话（如「这把 key 没开结算」）：确认后这家的免费额度才进池 */
    async freeConfirm(source, on) {
        mustSource(source);
        await this.updatePoolConfig((c) => {
            const set = new Set(c.confirmed ?? []);
            if (on)
                set.add(source);
            else
                set.delete(source);
            c.confirmed = set.size ? [...set] : undefined;
        });
    }
    /** 充值余额变少的提醒：keep 继续放在池里；exclude 这家一直不放进池 */
    async freeSpent(source, action) {
        await this.free.ackSpent(source);
        if (action === 'exclude')
            await this.freeExcludeSource(source, true);
        else
            await this.resync();
    }
    async freeExcludeSource(source, on) {
        await this.updatePoolConfig((c) => {
            const set = new Set(c.excludeSources ?? []);
            if (on)
                set.add(source);
            else
                set.delete(source);
            c.excludeSources = set.size ? [...set] : undefined;
        });
    }
    /** 会扣钱的额度：用户确认并给 token 上限后进池 */
    async freeOptIn(source, capTokens) {
        const cap = parseCap(capTokens);
        mustSource(source);
        await this.free.resetUsed(source);
        await this.updatePoolConfig((c) => {
            c.optIn = { ...(c.optIn ?? {}), [source]: { capTokens: cap } };
        });
    }
    async freeOptOut(source) {
        await this.updatePoolConfig((c) => {
            const o = { ...(c.optIn ?? {}) };
            delete o[source];
            c.optIn = Object.keys(o).length ? o : undefined;
        });
    }
    /** 先校验整批，再持锁改一次配置、同步一次。on=true 放回或点名加入。 */
    async freeToggleModel(model, on) {
        const aliases = new Set(Array.isArray(model) ? model : [model]);
        if (!aliases.size)
            throw new DshModelError('bad_model', L('请至少选择一个模型', 'Select at least one model'));
        for (const alias of aliases) {
            if (typeof alias !== 'string' || !/^[^/\s]+\/\S+$/.test(alias))
                throw new DshModelError('bad_model', L('模型名应为「来源/模型」', 'Expected a model name in source/model form'));
        }
        await this.updatePoolConfig((c) => {
            const ex = new Set(c.exclude ?? []);
            const inc = new Set(c.include ?? []);
            for (const alias of aliases) {
                if (on) {
                    ex.delete(alias);
                    inc.add(alias);
                }
                else {
                    ex.add(alias);
                    inc.delete(alias);
                }
            }
            c.exclude = ex.size ? [...ex] : undefined;
            c.include = inc.size ? [...inc] : undefined;
        });
    }
    /** 发现的条目：加入（新免费模型 → 放进池；新额度 → 页面去打开领取页）或忽略 */
    async freeDiscovery(id, accept) {
        const st = await this.free.loadState();
        const d = (st.discoveries ?? []).find((x) => x.id === id);
        if (!d)
            throw new DshModelError('no_discovery', L('这条已经处理过了', 'This one was already handled'));
        if (accept && d.kind === 'model' && d.source && d.model)
            await this.freeToggleModel(`${d.source}/${d.model}`, true);
        await this.free.dismiss(id);
    }
    /** 用户手动加一个 OpenAI 兼容来源（设计 §14.26） */
    async addCustomSource(b) {
        const name = String(b.name ?? '').trim();
        if (!name || name.length > 30)
            throw new DshModelError('bad_name', L('要起个名字（最多 30 个字）', 'Give it a name (up to 30 characters)'));
        const cycle = ['daily', 'monthly', 'forever', 'once'].includes(String(b.cycle)) ? String(b.cycle) : 'forever';
        const until = typeof b.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.until) ? b.until : undefined;
        const secrets = await loadSecrets(this.ctx);
        const id = customId(name, Object.keys(secrets.apikeys ?? {}));
        const all = await loadAll(this.ctx);
        const r = await setApiKey(this.ctx, id, String(b.key ?? '').trim(), String(b.baseUrl ?? ''), all.config.proxy, { label: name, free: b.free === true, cycle, ...(until ? { until } : {}) });
        await this.setSourceDisabled(id, false);
        await this.resync();
        setTimeout(() => void this.sweepModels(id).catch(() => { }), 3000);
        return { id, ...r };
    }
    /** 管理页"复制"用：取一把未吊销 key 的完整值（只经同源、带页面 token 的插件路由转发） */
    async revealKey(name) {
        const entry = (await loadKeys(this.ctx)).keys.find((k) => k.name === name && !k.revokedAt);
        if (!entry)
            throw new DshModelError('no_key', L(`没有这把 key：${name}`, `No such key: ${name}`));
        return { name: entry.name, key: entry.key };
    }
    /** 访问地址：本机地址总有；vps 开了对外端点时还有公网地址 */
    async endpoints() {
        const all = await loadAll(this.ctx);
        const pub = all.state.remote?.mode === 'caddy' ? all.state.remote.publicUrl : undefined;
        return { local: `http://127.0.0.1:${all.config.port}/v1`, ...(pub ? { public: pub } : {}) };
    }
    /** 新增：返回完整 key（只这一次） */
    async addKey(name) {
        return withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            const entry = addKey(all.keys, name);
            await saveKeys(this.ctx, all.keys);
            await applyKeyChange(this.ctx, all, { accepts: entry.key });
            await this.reloadKeyNames();
            return { name: entry.name, key: entry.key };
        });
    }
    async revokeKey(name) {
        if (name === DSH_KEY_NAME)
            throw new DshModelError('cannot_revoke_dsh', L('dsh 用的 key 不能吊销，只能轮换', 'The dsh key cannot be revoked, only rotated'));
        await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            const old = findActive(all.keys, name)?.key;
            revokeKey(all.keys, name);
            await saveKeys(this.ctx, all.keys);
            await applyKeyChange(this.ctx, all, { rejects: old });
        });
        await this.reloadKeyNames();
    }
    async rotateKey(name) {
        const entry = await withLock(this.ctx, async () => {
            const all = await loadAll(this.ctx);
            const e = rotateKey(all.keys, name);
            await saveKeys(this.ctx, all.keys);
            await applyKeyChange(this.ctx, all, { accepts: e.key });
            return e;
        });
        await this.reloadKeyNames();
        if (name === DSH_KEY_NAME) {
            await this.resync(); // 新 key 写进 dsh 凭据
            return { name };
        }
        return { name, key: entry.key };
    }
    // —— /control/* 路由 ——
    async handle(method, path, body, query) {
        const b = (body ?? {});
        const seg = path.split('/').filter(Boolean);
        try {
            if (method === 'POST' && path === '/engine/panel')
                return ok(await this.panel.open());
            if (method === 'POST' && path === '/engine/panel/close') {
                this.panel.close(typeof b.port === 'number' ? b.port : undefined);
                return ok({});
            }
            if (method === 'GET' && path === '/status') {
                return ok({ sources: await this.sources(), keys: await this.keys(), stats: this.statsSnapshot(), endpoints: await this.endpoints() });
            }
            if (method === 'GET' && path === '/sources') {
                if (query.get('refresh') === '1') {
                    // 本机模型服务开没开：页面打开时顺手问一下（1.5 秒超时），变了就同步进 dsh
                    if (await refreshLocalCatalog(this.ctx.paths.home, this.ctx.owner).catch(() => false))
                        void this.resync();
                    await this.refreshUsage();
                }
                return ok(await this.sources());
            }
            if (method === 'GET' && path === '/free')
                return ok(await this.freeOverview());
            if (method === 'POST' && path === '/dsh/free-only')
                return ok(await this.setFreeOnly(b.on === true).then(() => this.spend(typeof b.model === 'string' ? b.model : undefined)));
            if (method === 'GET' && path === '/spend')
                return ok(await this.spend(query.get('model') ?? undefined));
            if (method === 'GET' && path === '/routes')
                return ok(this.recentRoutes(Number(query.get('limit')) || 50));
            if (method === 'POST' && path === '/free/discover')
                return ok({ found: await this.discoverFree(true), ...(await this.freeOverview()) });
            if (method === 'POST' && path === '/free/optin')
                return ok(await this.freeOptIn(String(b.source ?? ''), b.capTokens).then(() => this.freeOverview()));
            if (method === 'POST' && path === '/free/optout')
                return ok(await this.freeOptOut(String(b.source ?? '')).then(() => this.freeOverview()));
            if (method === 'POST' && path === '/free/model') {
                if (b.aliases !== undefined) {
                    if (!Array.isArray(b.aliases) || b.alias !== undefined || typeof b.on !== 'boolean')
                        return fail(400, 'bad_model', L('批量操作需要模型列表和添加或移除指令', 'A batch requires an aliases array and a boolean on flag'));
                    await this.freeToggleModel(b.aliases, b.on);
                }
                else {
                    await this.freeToggleModel(typeof b.alias === 'string' ? b.alias : '', b.on !== false);
                }
                return ok(await this.freeOverview());
            }
            if (method === 'POST' && path === '/free/confirm')
                return ok(await this.freeConfirm(String(b.source ?? ''), b.on !== false).then(() => this.freeOverview()));
            if (method === 'POST' && path === '/free/spent')
                return ok(await this.freeSpent(String(b.source ?? ''), b.action === 'exclude' ? 'exclude' : 'keep').then(() => this.freeOverview()));
            if (method === 'POST' && path === '/free/source')
                return ok(await this.freeExcludeSource(String(b.source ?? ''), b.exclude === true).then(() => this.freeOverview()));
            if (method === 'GET' && path === '/models/health')
                return ok(await this.modelHealthView());
            if (method === 'GET' && path === '/product/metrics')
                return ok(productMetricsSummary(await loadProductMetrics(this.ctx.paths.home)));
            if (method === 'POST' && path === '/models/health/restore')
                return ok(await this.restoreModel(String(b.model ?? '')).then(() => this.modelHealthView()));
            if (method === 'POST' && path === '/models/check') {
                void this.sweepModels(typeof b.source === 'string' && b.source ? b.source : undefined).catch(() => { });
                await new Promise((r) => setTimeout(r, 300));
                return ok(await this.modelHealthView());
            }
            if (method === 'POST' && path === '/models/show-broken')
                return ok(await this.setShowBroken(b.on === true).then(() => this.modelHealthView()));
            if (method === 'POST' && path === '/free/retry')
                return ok(await this.freeRetry(String(b.source ?? '')).then(() => this.freeOverview()));
            if (method === 'POST' && path === '/free/cooldown/clear')
                return ok(await this.free.clearCooldown(String(b.source ?? '')).then(() => this.freeOverview()));
            if (method === 'POST' && path === '/free/discovery')
                return ok(await this.freeDiscovery(String(b.id ?? ''), b.accept === true).then(() => this.freeOverview()));
            if (method === 'POST' && path === '/custom-sources')
                return ok(await this.addCustomSource(b));
            if (method === 'GET' && path === '/combos')
                return ok(await this.combos());
            if (method === 'POST' && path === '/combos')
                return ok(await this.saveCombo(null, b));
            if (seg[0] === 'combos' && seg[1] && method === 'PUT')
                return ok(await this.saveCombo(seg[1], b));
            if (seg[0] === 'combos' && seg[1] && method === 'DELETE')
                return ok(await this.deleteCombo(seg[1]).then(() => ({ deleted: true })));
            if (seg[0] === 'sources' && seg[1] && method === 'POST') {
                if (seg[2] === 'enable')
                    return ok(await this.enable(seg[1], { acceptRisk: b.acceptRisk === true }));
                // 签到登录过期时就地重新登录（和来源里点登录一样）
                if (seg[2] === 'login')
                    return ok({ login: await this.startLogin(mustSource(seg[1])) });
                if (seg[2] === 'disable')
                    return ok(await this.disable(seg[1]).then(() => ({ enabled: false })));
                if (seg[2] === 'logout')
                    return ok(await this.logout(seg[1]).then(() => ({ loggedIn: false })));
                if (seg[2] === 'base')
                    return ok(await this.setLocalSourceBase(seg[1], b.base));
            }
            if (seg[0] === 'sources' && seg[1] && seg[2] === 'models') {
                if (method === 'GET')
                    return ok(await this.sourceModels(seg[1]));
                if (method === 'POST')
                    return ok(await this.setSourceModels(seg[1], b.models === null ? null : b.models));
            }
            if (method === 'POST' && seg[0] === 'apikey' && seg[1]) {
                return ok(await this.setSourceKey(seg[1], String(b.key ?? ''), typeof b.baseUrl === 'string' ? b.baseUrl : undefined));
            }
            if (method === 'POST' && path === '/opencode/key') {
                return ok(await this.setOpencodeKey(String(b.key ?? ''), { skipVerify: b.skipVerify === true }));
            }
            if (seg[0] === 'login' && seg[1]) {
                if (method === 'GET') {
                    const s = this.session(seg[1]);
                    return s ? ok(s) : fail(404, 'no_session', L('登录会话不存在', 'Login session not found'));
                }
                if (method === 'POST' && seg[2] === 'callback')
                    return ok(await this.submitPaste(seg[1], String(b.redirectUrl ?? '')));
                if (method === 'DELETE')
                    return ok({ cancelled: this.cancelSession(seg[1]) });
            }
            if (method === 'GET' && path === '/keys')
                return ok(await this.keys());
            if (method === 'POST' && path === '/keys')
                return ok(await this.addKey(String(b.name ?? '')));
            if (seg[0] === 'keys' && seg[1]) {
                if (method === 'DELETE')
                    return ok(await this.revokeKey(seg[1]).then(() => ({ revoked: true })));
                if (method === 'POST' && seg[2] === 'rotate')
                    return ok(await this.rotateKey(seg[1]));
                if (method === 'POST' && seg[2] === 'reveal')
                    return ok(await this.revealKey(seg[1]));
            }
            if (method === 'GET' && path === '/stats')
                return ok(this.statsSnapshot());
            if (method === 'GET' && path === '/endpoints')
                return ok(await this.endpoints());
            if (method === 'GET' && path === '/requests')
                return ok(this.stats.recent(200));
            if (method === 'GET' && path === '/self')
                return ok(await this.selfInfo());
            if (method === 'GET' && path === '/checkin')
                return ok(await this.checkinStatus());
            if (method === 'POST' && path === '/checkin')
                return ok(await this.checkinNow(true));
            if (method === 'POST' && path === '/checkin/auto') {
                await setAuto(this.ctx.paths.home, b.on !== false, this.ctx.owner);
                return ok(await this.checkinStatus());
            }
            if (method === 'POST' && path === '/checkin/ignore') {
                // 不再签：页面给签到项 id，key 由守护进程定；恢复：给 key
                if (typeof b.key === 'string') {
                    await setIgnored(this.ctx.paths.home, { key: b.key, label: '' }, false, this.ctx.owner);
                    return ok(await this.checkinStatus());
                }
                const c = (await this.checkers()).find((x) => x.id === String(b.id ?? ''));
                if (!c?.ignoreKey)
                    return fail(404, 'not_found', L('找不到这个签到项（可能已经删掉了），刷新一下再试', 'Check-in item not found (maybe already removed); refresh and try again'));
                await setIgnored(this.ctx.paths.home, { key: c.ignoreKey, label: c.label }, true, this.ctx.owner);
                return ok(await this.checkinStatus());
            }
            if (method === 'POST' && path === '/checkin/open-app') {
                // 只打开这个签到项自己登记的 App（名字来自读凭据的位置），页面只给签到项 id
                const c = (await this.checkers()).find((x) => x.id === String(b.id ?? ''));
                if (c?.relogin?.action !== 'app')
                    return fail(404, 'not_found', L('这个签到项没有可以打开的 App', 'This check-in item has no app to open'));
                await openLocalApp(c.relogin.app);
                return ok({ opened: c.relogin.app });
            }
            if (method === 'POST' && path === '/checkin/qoder') {
                await this.addQoderPat(String(b.pat ?? '').trim(), b.region === 'intl' ? 'intl' : 'cn', typeof b.name === 'string' ? b.name : undefined);
                return ok(await this.checkinNow(true));
            }
            if (method === 'DELETE' && (path === '/checkin/qoder' || (seg[0] === 'checkin' && seg[1] === 'qoder' && seg[2]))) {
                await this.removeQoderPat(seg[2]);
                return ok(await this.checkinStatus());
            }
            if (method === 'POST' && path === '/checkin/workbuddy')
                return ok({ login: await this.startWorkbuddyCheckinLogin('cn') });
            if (method === 'POST' && path === '/checkin/workbuddy-ai')
                return ok({ login: await this.startWorkbuddyCheckinLogin('intl') });
            if (method === 'POST' && path === '/checkin/officeace')
                return ok({ login: await this.startOfficeAceCheckinLogin() });
            if (method === 'POST' && path === '/checkin/codearts')
                return ok({ login: await this.startCodeArtsLogin() });
            if (method === 'POST' && path === '/checkin/minimax')
                return ok({ login: await this.startMinimaxLogin() });
            if (method === 'POST' && path === '/checkin/lobsterai')
                return ok({ login: await this.startLobsteraiLogin() });
            // 手动填的签到凭据（多账号）与自定义签到服务（设计 §14.30）
            if (method === 'GET' && path === '/checkin/manual')
                return ok(await manualKinds());
            if (method === 'POST' && seg[0] === 'checkin' && seg[1] === 'manual' && seg[2] && !seg[3]) {
                try {
                    await addManualAccount(seg[2], (b.fields ?? {}), typeof b.name === 'string' ? b.name : undefined, typeof b.id === 'string' && b.id ? b.id : undefined);
                }
                catch (error) {
                    throw new DshModelError('invalid_key', String(error.message ?? error));
                }
                return ok(await this.checkinNow(false));
            }
            if (method === 'DELETE' && seg[0] === 'checkin' && seg[1] === 'manual' && seg[2] && seg[3]) {
                if (!(await removeManualAccount(seg[2], seg[3])))
                    throw new DshModelError('no_account', L('没有这个签到账号', 'No such check-in account'));
                return ok(await this.checkinStatus());
            }
            if (method === 'GET' && path === '/checkin/custom')
                return ok(await listCustom());
            if (method === 'POST' && path === '/checkin/custom') {
                try {
                    return ok({ ...(await importCustom(String(b.text ?? ''))), ...(await listCustom()) });
                }
                catch (error) {
                    throw new DshModelError('invalid_key', String(error.message ?? error));
                }
            }
            if (method === 'DELETE' && seg[0] === 'checkin' && seg[1] === 'custom' && seg[2]) {
                await deleteCustom(seg[2]);
                return ok(await listCustom());
            }
            if (method === 'POST' && path === '/checkin/export')
                return ok(await exportCheckin(this.ctx));
            if (method === 'POST' && path === '/checkin/import') {
                const n = await importCheckin(this.ctx, String(b.text ?? ''), String(b.code ?? ''));
                return ok({ imported: n, ...(await this.checkinNow(true)) });
            }
            if (method === 'POST' && path === '/checkin/doubao/scan') {
                const found = await this.scanDoubao();
                if (found.added.length)
                    await this.checkinNow(false).catch(() => null);
                return ok({ ...found, status: await this.checkinStatus() });
            }
            if (method === 'POST' && path === '/checkin/doubao') {
                await this.addDoubaoCookie(String(b.cookie ?? ''), typeof b.name === 'string' ? b.name : undefined);
                return ok(await this.checkinNow(true));
            }
            if (method === 'DELETE' && seg[0] === 'checkin' && seg[1] === 'doubao' && seg[2]) {
                if (!(await removeDoubao(this.ctx, seg[2])))
                    throw new DshModelError('no_account', L('没有这个签到账号', 'No such check-in account'));
                return ok(await this.checkinStatus());
            }
            if (method === 'DELETE' && seg[0] === 'checkin' && seg[1] === 'officeace' && seg[2]) {
                if (!(await removeOfficeAce(this.ctx, seg[2])))
                    throw new DshModelError('no_account', L('没有这个签到账号', 'No such check-in account'));
                return ok(await this.checkinStatus());
            }
            if (method === 'DELETE' && seg[0] === 'checkin' && (seg[1] === 'workbuddy' || seg[1] === 'workbuddy-ai') && seg[2]) {
                if (!(await removeWorkbuddyAccount(this.ctx.paths.home, seg[2], seg[1] === 'workbuddy-ai' ? 'workbuddy-ai' : 'workbuddy')))
                    throw new DshModelError('no_account', L('没有这个签到账号', 'No such check-in account'));
                return ok(await this.checkinStatus());
            }
            if (method === 'GET' && path === '/failures') {
                // 失败之后同一个模型又成功调用过（例如限流过一会儿就好了）：已经自己恢复，不再显示
                const list = await recentFailures(this.ctx.paths.logs);
                return ok(list.filter((f) => !f.model || !((this.stats.lastSuccessAt(f.model) ?? 0) > Date.parse(f.at))));
            }
            // batch：页面上「全部测一下」逐个测（GitHub #7）。测的过程中学到用不了的模型先不同步，全部测完再同步一次（/models/test-done）
            if (method === 'POST' && path === '/models/test')
                return ok(await this.testModel(String(b.model ?? ''), { sweep: b.batch === true }));
            if (method === 'POST' && path === '/models/test-done')
                return ok(await this.resync());
            if (method === 'POST' && path === '/self/update')
                return ok(await this.startSelfJob('update'));
            if (method === 'POST' && path === '/self/uninstall')
                return ok(await this.startSelfJob('uninstall', { keepAuth: b.keepAuth === true }));
            if (method === 'GET' && path === '/usage')
                return ok(await this.usage(query.get('refresh') === '1'));
            return fail(404, 'not_found', `${method} ${path}`);
        }
        catch (error) {
            if (isDshModelError(error))
                return fail(400, error.code, error.message, error.hint);
            return fail(500, 'internal', String(error.message ?? error));
        }
    }
}
function ok(body) {
    return { status: 200, body };
}
function fail(status, code, message, hint) {
    return { status, body: { error: { code, message, ...(hint ? { hint } : {}) } } };
}
function mustSource(id) {
    const def = findSource(id);
    if (!def)
        throw new DshModelError('unknown_source', L(`不认识的来源：${id}`, `Unknown source: ${id}`), SOURCES.map((s) => s.id).join(', '));
    return def;
}
function accountOf(c) {
    return String(c.email ?? c.account ?? c.label ?? c.name);
}
function publicSession(s) {
    const { engineState: _e, provider: _p, before: _b, abort: _a, onPaste: _o, ...pub } = s;
    return pub;
}
