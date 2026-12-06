// commands/backup.ts — 导出 / 导入配置（设计 §14.58，issue #7）：重装系统、换电脑、便携版拷到别的机器后一键恢复
//
// 备份文件 = 数据目录里"你的东西"：各家登录、API key、访问 key、签到账号、来源与模型的设置、统计。
// 不带：引擎程序（几十 MB，装的时候会自己装）、日志、临时文件、服务登记、台账（state.json，记的是这台机器写过哪些文件）、
//       bridge.json（这台的端口和控制密钥）。
// 里面有登录凭据，所以整份加密：AES-256-GCM，密钥由用户设的密码经 scrypt 派生；没有密码打不开。
// 导入：先把这台现在的数据另存一份到 backups/，再覆盖；config.json 里属于这台机器的（端口、dsh profile、对外访问、代理）保留这台的。
// 装好了的就接着 repair（服务重启、重新接进 dsh）；还没装的提示先 setup。
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { dirname, join, relative, sep } from 'node:path';
import { requireRootInVps } from '../context.js';
import { DshModelError } from '../errors.js';
import { L } from '../i18n.js';
import { loadConfig, loadState, withLock } from '../state.js';
import { atomicWrite, ensureDir, exists, readJson, timestamp } from '../util/fs.js';
import { info, ok } from '../util/output.js';
import { canPrompt, promptSecret } from '../util/prompt.js';
import { pkgVersion } from '../util/pkg.js';
import { repair } from './service.js';
const MAGIC = Buffer.from('DSHMBAK1');
export const BACKUP_EXT = '.dshm-backup';
export const MIN_PASSWORD = 6;
/** 不进备份的：目录（相对数据目录，用 / 分隔）与文件 */
const SKIP_DIRS = new Set(['engine', 'tmp', 'backups', 'services', 'admin', 'auth/logs']);
const SKIP_FILES = new Set(['state.json', 'bridge.json', 'engine.yaml', 'auto-upgrade.json', '.lock', 'mgmt.json']);
/** config.json 里属于这台机器的字段：导入时保留这台的 */
const MACHINE_FIELDS = ['port', 'engine', 'remote', 'proxy', 'bridge'];
export function shouldBackup(rel) {
    const p = rel.split(sep).join('/');
    if (SKIP_FILES.has(p))
        return false;
    if (/\.log$|\.tmp$|\.partial$|\.pid$/.test(p))
        return false;
    for (const d of SKIP_DIRS)
        if (p === d || p.startsWith(`${d}/`))
            return false;
    return true;
}
async function walk(root, dir = root, out = []) {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const full = join(dir, e.name);
        const rel = relative(root, full);
        if (!shouldBackup(rel))
            continue;
        if (e.isDirectory())
            await walk(root, full, out);
        else if (e.isFile())
            out.push(rel);
    }
    return out;
}
const keyFrom = (password, salt) => scryptSync(password, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
export function sealBackup(payload, password) {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', keyFrom(password, salt), iv);
    const body = Buffer.concat([c.update(gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'))), c.final()]);
    return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}
export function openBackup(buf, password) {
    if (buf.length < MAGIC.length + 44 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) {
        throw new DshModelError('bad_backup', L('这不是 dsh-model 导出的配置备份', 'This is not a dsh-model settings backup'));
    }
    const o = MAGIC.length;
    const salt = buf.subarray(o, o + 16);
    const iv = buf.subarray(o + 16, o + 28);
    const tag = buf.subarray(o + 28, o + 44);
    let json;
    try {
        const d = createDecipheriv('aes-256-gcm', keyFrom(password, salt), iv);
        d.setAuthTag(tag);
        json = gunzipSync(Buffer.concat([d.update(buf.subarray(o + 44)), d.final()])).toString('utf8');
    }
    catch {
        throw new DshModelError('bad_backup_password', L('密码不对，或者备份文件损坏了', 'Wrong password, or the backup file is damaged'));
    }
    const p = JSON.parse(json);
    if (p.kind !== 'dsh-model-backup' || !p.files || typeof p.files !== 'object')
        throw new DshModelError('bad_backup', L('备份文件内容不对', 'The backup content is not valid'));
    return p;
}
/** 把数据目录打成加密备份 */
export async function createBackup(ctx, password) {
    checkPassword(password);
    if (!(await exists(ctx.paths.home)))
        throw new DshModelError('nothing_to_export', L('这台机器上还没有 dsh-model 的数据', 'There is no dsh-model data on this machine yet'));
    const files = {};
    for (const rel of await walk(ctx.paths.home))
        files[rel.split(sep).join('/')] = (await readFile(join(ctx.paths.home, rel))).toString('base64');
    return { data: sealBackup({ kind: 'dsh-model-backup', version: pkgVersion(), createdAt: new Date().toISOString(), files }, password), count: Object.keys(files).length };
}
/** 把备份写回数据目录（先另存这台现在的数据）。返回写了几个文件、另存在哪 */
export async function restoreBackup(ctx, payload) {
    const current = await loadConfig(ctx);
    let saved = null;
    if (await exists(ctx.paths.config)) {
        saved = join(ctx.paths.backups, `before-import-${timestamp()}`);
        await mkdir(saved, { recursive: true, mode: 0o700 });
        for (const rel of await walk(ctx.paths.home)) {
            if (rel.split(sep)[0] === 'backups')
                continue;
            await mkdir(dirname(join(saved, rel)), { recursive: true, mode: 0o700 });
            await cp(join(ctx.paths.home, rel), join(saved, rel));
        }
    }
    await ensureDir(ctx.paths.home, { owner: ctx.owner });
    let count = 0;
    for (const [rel, b64] of Object.entries(payload.files)) {
        // 只收数据目录里面的相对路径
        if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').some((x) => x === '..' || x === '') || !shouldBackup(rel))
            continue;
        const dest = join(ctx.paths.home, ...rel.split('/'));
        await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
        let data = Buffer.from(b64, 'base64');
        if (rel === 'config.json') {
            try {
                const incoming = JSON.parse(data.toString('utf8'));
                const merged = { ...incoming, dsh: { ...incoming.dsh, profile: current.dsh.profile ?? incoming.dsh?.profile ?? null } };
                for (const k of MACHINE_FIELDS) {
                    if (current[k] !== undefined)
                        merged[k] = current[k];
                    else
                        delete merged[k];
                }
                data = Buffer.from(JSON.stringify(merged, null, 2) + '\n');
            }
            catch {
                continue;
            }
        }
        await atomicWrite(dest, data, { mode: 0o600, owner: ctx.owner });
        count++;
    }
    return { count, saved };
}
function checkPassword(password) {
    if (password.length < MIN_PASSWORD)
        throw new DshModelError('weak_password', L(`密码至少 ${MIN_PASSWORD} 位`, `The password needs at least ${MIN_PASSWORD} characters`));
}
async function readPassword(ctx, confirm) {
    const fromEnv = ctx.env.DSH_MODEL_BACKUP_PASSWORD;
    if (fromEnv)
        return fromEnv;
    if (!canPrompt())
        throw new DshModelError('need_password', L('需要备份密码', 'A backup password is needed'), L('设置环境变量 DSH_MODEL_BACKUP_PASSWORD，或在终端里交互执行', 'Set DSH_MODEL_BACKUP_PASSWORD, or run it interactively in a terminal'));
    const p = await promptSecret(L('备份密码：', 'Backup password: '));
    if (confirm && (await promptSecret(L('再输一次：', 'Again: '))) !== p)
        throw new DshModelError('password_mismatch', L('两次输入的密码不一样', 'The passwords do not match'));
    return p;
}
export function defaultBackupName(date = new Date()) {
    return `dsh-model-backup-${timestamp(date).slice(0, 8)}${BACKUP_EXT}`;
}
export async function backup(ctx, sub, file) {
    if (sub === 'export') {
        const password = await readPassword(ctx, true);
        const { data, count } = await createBackup(ctx, password);
        const out = file ?? defaultBackupName();
        await writeFile(out, data, { mode: 0o600 });
        ok(L(`已导出 ${count} 个文件到 ${out}（导入时要用同一个密码）`, `Exported ${count} files to ${out} (import needs the same password)`));
        return 0;
    }
    if (sub === 'import') {
        if (!file)
            throw new DshModelError('usage', L('用法：dsh-model backup import <文件>', 'Usage: dsh-model backup import <file>'));
        requireRootInVps(ctx);
        const payload = openBackup(await readFile(file), await readPassword(ctx, false));
        const r = await withLock(ctx, () => restoreBackup(ctx, payload));
        ok(L(`已导入 ${r.count} 个文件（备份来自 ${payload.createdAt.slice(0, 10)}，dsh-model ${payload.version}）`, `Imported ${r.count} files (backup from ${payload.createdAt.slice(0, 10)}, dsh-model ${payload.version})`));
        if (r.saved)
            info(L(`这台原来的数据另存在 ${r.saved}`, `This machine's previous data was saved to ${r.saved}`));
        const state = await loadState(ctx);
        if (state.service || (await readJson(join(ctx.paths.home, 'bridge.json')))) {
            info(L('接着修复服务与 dsh 接线…', 'Now repairing services and dsh wiring…'));
            return repair(ctx);
        }
        info(L('还没装好：执行 dsh-model setup 后就会用上导入的配置', 'Not set up yet: run dsh-model setup and it will use the imported settings'));
        return 0;
    }
    throw new DshModelError('usage', L('用法：dsh-model backup export [文件] | backup import <文件>', 'Usage: dsh-model backup export [file] | backup import <file>'));
}
