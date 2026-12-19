// checkin/ext/checkin-secrets.js — 手动填的签到凭据（多账号），dsh-model 版（设计 §14.30）
//
// 照 dsh-checkin-all 的 lib/checkin-secrets.js（同作者，MIT）的「手动配置 / 多账号」部分，
// 存在 dsh-model 自己的 secrets.json（0600）的 checkin.manual 下，结构和它一样：
//   manual[服务] = { accounts: [{ id, name?, savedAt, ...凭据字段 }] }（老的扁平单账号结构读的时候当成 1 个）
// 有了手动凭据，这几家就不再依赖本机 App（VPS 上也能签），一家也能签几个账号。
// Qoder / 豆包的令牌不在这里（它们在 checkin.qoders / checkin.doubaos，见 src/checkin/accounts.ts）。
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { chooseHome } from '../../home.js';
import { PKG_ROOT } from '../../util/pkg.js';
import { fileKey, serialized } from '../../util/serial.js';
/** dsh-model 的数据目录（守护进程启动时一定带着 DSH_MODEL_HOME；没带就按 home.ts 的规则找） */
export function pluginHome(env = process.env) {
    if (env.DSH_MODEL_HOME)
        return resolve(env.DSH_MODEL_HOME);
    return chooseHome(env, { pkgRoot: PKG_ROOT, userHome: env.HOME || homedir(), vps: process.platform === 'linux' && existsSync('/opt/dsh-vps') && env.DSH_MODEL_MODE !== 'local' }).home;
}
export function secretsPath(env = process.env) {
    return join(pluginHome(env), 'secrets.json');
}
async function writeAtomicPrivate(file, text) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, text, { mode: 0o600 });
    try {
        await rename(tmp, file);
    }
    catch (error) {
        await rm(tmp, { force: true }).catch(() => { });
        throw error;
    }
    await chmod(file, 0o600).catch(() => { });
}
async function loadSecrets(env) {
    let text;
    try {
        text = await readFile(secretsPath(env), 'utf8');
    }
    catch (error) {
        if (error && error.code === 'ENOENT')
            return {};
        throw error;
    }
    // 读不懂就报错，不当成空的：否则下一次写会把整份 secrets.json（各家 key）盖成只剩签到凭据（§14.49）
    const doc = JSON.parse(text);
    return doc && typeof doc === 'object' ? doc : {};
}
/** 读 → 改 → 写排队，和 TS 那边的 updateSecrets 用同一条队（同一个文件） */
function editSecrets(env, fn) {
    return serialized(fileKey(secretsPath(env)), async () => {
        const secrets = await loadSecrets(env);
        const r = fn(secrets);
        await saveSecrets(secrets, env);
        return r;
    });
}
async function saveSecrets(secrets, env) {
    await writeAtomicPrivate(secretsPath(env), `${JSON.stringify(secrets, null, 2)}\n`);
}
/** 读某个服务的手动凭据；没有返回 null */
export async function getManual(provider, env = process.env) {
    const manual = (await loadSecrets(env)).checkin?.manual ?? {};
    return manual[provider] && typeof manual[provider] === 'object' ? manual[provider] : null;
}
/** 写某个服务的手动凭据（传 null 删除） */
export async function setManual(provider, entry, env = process.env) {
    return editSecrets(env, (secrets) => setManualIn(secrets, provider, entry));
}
function setManualIn(secrets, provider, entry) {
    const checkin = { ...(secrets.checkin || {}) };
    const manual = { ...(checkin.manual || {}) };
    if (entry === null)
        delete manual[provider];
    else
        manual[provider] = { ...(manual[provider] || {}), ...entry };
    if (Object.keys(manual).length)
        checkin.manual = manual;
    else
        delete checkin.manual;
    if (Object.keys(checkin).length)
        secrets.checkin = checkin;
    else
        delete secrets.checkin;
    return manual[provider] ?? null;
}
/** 读 → 改 → 写某个服务的手动凭据（整段加锁）。fn 拿到一份可改的对象（没有就是 {}），
 *  返回值原样带出；改完是空对象就把这个服务删掉。 */
export async function editManual(provider, fn, env = process.env) {
    return editSecrets(env, (secrets) => {
        const checkin = { ...(secrets.checkin || {}) };
        const manual = { ...(checkin.manual || {}) };
        const entry = manual[provider] && typeof manual[provider] === 'object' ? { ...manual[provider] } : {};
        const result = fn(entry);
        if (Object.keys(entry).length)
            manual[provider] = entry;
        else
            delete manual[provider];
        if (Object.keys(manual).length)
            checkin.manual = manual;
        else
            delete checkin.manual;
        if (Object.keys(checkin).length)
            secrets.checkin = checkin;
        else
            delete secrets.checkin;
        return result;
    });
}
/** 凭据字段里哪些不算「身份信息」 */
const META = new Set(['id', 'name', 'savedAt', 'from', 'accounts', 'localRefreshed']);
/** 账号数组之外允许留在 manual[provider] 里的服务附加字段（不随账号增删丢，如 lobsterai 的 localRefreshed） */
const EXTRA_ENTRY_KEYS = ['localRefreshed'];
function nextId(list) {
    const used = new Set(list.map((a) => String(a && a.id)));
    let n = list.length + 1;
    while (used.has(String(n)))
        n += 1;
    return String(n);
}
/** 一个服务的手动凭据 → 账号数组（老的单账号扁平结构当成 1 个账号，不丢数据） */
function accountsOf(entry) {
    if (!entry || typeof entry !== 'object')
        return [];
    if (Array.isArray(entry.accounts)) {
        return entry.accounts.filter((a) => a && typeof a === 'object').map((a, i) => ({ id: String(a.id || i + 1), name: a.name || '', ...a }));
    }
    const flat = {};
    let has = false;
    for (const [k, v] of Object.entries(entry)) {
        if (META.has(k) || v === undefined || v === null || v === '')
            continue;
        flat[k] = v;
        has = true;
    }
    return has ? [{ id: '1', name: entry.name || '', ...flat }] : [];
}
/** 某个服务的全部账号（老的单账号结构当成 1 个） */
export async function listAccounts(provider, env = process.env) {
    return accountsOf(await getManual(provider, env));
}
/** 改某个服务的账号数组（整段加锁）：fn 改传进来的数组 */
function editAccounts(provider, fn, env) {
    return editSecrets(env, (secrets) => {
        const checkin = { ...(secrets.checkin || {}) };
        const manual = { ...(checkin.manual || {}) };
        const list = accountsOf(manual[provider]);
        const result = fn(list);
        const clean = list.filter((a) => a && typeof a === 'object').map((a, i) => ({ ...a, id: String(a.id || i + 1) }));
        // 用 accounts 整体替换，同时清掉可能残留的老扁平字段；空了就整个删掉
        // 服务自己的附加字段（如 lobsterai 的 localRefreshed）原样保留，别因为加了个账号就丢
        if (clean.length) {
            const extra = manual[provider] && typeof manual[provider] === 'object' ? manual[provider] : {};
            const kept = {};
            for (const k of EXTRA_ENTRY_KEYS) {
                if (extra[k] !== undefined)
                    kept[k] = extra[k];
            }
            manual[provider] = { ...kept, accounts: clean };
        }
        else
            delete manual[provider];
        if (Object.keys(manual).length)
            checkin.manual = manual;
        else
            delete checkin.manual;
        if (Object.keys(checkin).length)
            secrets.checkin = checkin;
        else
            delete secrets.checkin;
        return result;
    });
}
/** 覆盖写某个服务的全部账号；空数组 = 删掉这个服务的手动凭据 */
export async function saveAccounts(provider, accounts, env = process.env) {
    return editAccounts(provider, (list) => {
        list.splice(0, list.length, ...(Array.isArray(accounts) ? accounts : []));
        return list.filter((a) => a && typeof a === 'object').map((a, i) => ({ ...a, id: String(a.id || i + 1) }));
    }, env);
}
/** 加一个账号；给了 id 就是更新那个 */
export async function addAccount(provider, entry, env = process.env) {
    return editAccounts(provider, (list) => {
        const name = entry && entry.name ? String(entry.name).trim().slice(0, 24) : '';
        const id = entry && entry.id ? String(entry.id) : nextId(list);
        const idx = list.findIndex((a) => String(a.id) === id);
        const record = { ...(idx >= 0 ? list[idx] : {}), ...entry, id, ...(name ? { name } : {}), savedAt: new Date().toISOString() };
        if (idx >= 0)
            list[idx] = record;
        else
            list.push(record);
        return record;
    }, env);
}
/** 只改一个账号的某几个字段（续期写回用：别的账号、名字都不动）。账号已经被删了就什么也不做，返回 false */
export async function patchAccount(provider, id, patch, env = process.env) {
    return editAccounts(provider, (list) => {
        const a = list.find((x) => String(x.id) === String(id));
        if (!a)
            return false;
        Object.assign(a, patch);
        return true;
    }, env);
}
/** 删一个账号 */
export async function removeAccount(provider, id, env = process.env) {
    return editAccounts(provider, (list) => {
        const i = list.findIndex((a) => String(a.id) === String(id));
        if (i < 0)
            return false;
        list.splice(i, 1);
        return true;
    }, env);
}
