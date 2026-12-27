// home-move.ts — 把数据从老位置 ~/.dsh-model 搬到 <DSH 数据目录>/dsh-model（设计 §14.58，issue #7）
//
// setup / repair 开头做（插件发现还在老位置时会在后台跑一次 repair）。步骤：
//   1. 停掉引擎和 bridge（Windows 上运行中的程序占着文件，目录搬不动）；
//   2. 整个目录 rename 过去；跨盘（便携版 DSH 在 D 盘）rename 不了就复制再删老的；
//   3. state.json 里指向老目录的路径（dsh 配置的备份等）改成新目录；
//   4. Windows 的 engine/current 是绝对路径的目录联接，重新指一次。
// 之后照常 setup / repair：服务按新路径重装、重启。搬不动（比如文件被占用）就原样留在老位置继续用，下次再试。
import { cp, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { makePaths } from './context.js';
import { activateVersion, currentVersion } from './engine/install.js';
import { L } from './i18n.js';
import { serviceFor } from './service/index.js';
import { atomicWrite, exists } from './util/fs.js';
import { ok, warn } from './util/output.js';
/** 把 JSON 里以 from 开头的字符串路径换成 to 开头。导出给测试 */
export function rebaseJsonPaths(value, from, to) {
    if (typeof value === 'string') {
        if (value === from)
            return to;
        if (value.startsWith(from) && /[\\/]/.test(value.charAt(from.length)))
            return to + value.slice(from.length);
        return value;
    }
    if (Array.isArray(value))
        return value.map((v) => rebaseJsonPaths(v, from, to));
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rebaseJsonPaths(v, from, to)]));
    return value;
}
/** 目录搬家：同盘 rename，跨盘复制再删。导出给测试 */
export async function moveDir(from, to) {
    await mkdir(dirname(to), { recursive: true });
    if (await exists(to))
        throw new Error(L(`目标目录已存在：${to}`, `Destination already exists: ${to}`));
    try {
        await rename(from, to);
        return;
    }
    catch (error) {
        const code = error.code;
        if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EACCES')
            throw error;
    }
    // Windows 上目标已存在也可能报 EPERM。只清理自己创建的临时目录，避免误删用户数据。
    const staging = await mkdtemp(join(dirname(to), '.dsh-model-move-'));
    try {
        const copy = join(staging, 'data');
        await cp(from, copy, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
        await rename(copy, to);
    }
    finally {
        await rm(staging, { recursive: true, force: true }).catch(() => { });
    }
    // 新位置已经齐了：老的删不掉也不要紧（下次就用新位置了），只是占地方
    await rm(from, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }).catch(() => {
        warn(L(`老目录没删干净，可以手动删除：${from}`, `Could not fully remove the old folder; delete it by hand: ${from}`));
    });
}
/** 还在老位置就搬；返回之后要用的 ctx（没搬或搬不动就是原来的） */
export async function moveHomeIfNeeded(ctx) {
    const choice = ctx.homeChoice;
    if (!choice?.pendingMove || ctx.mode !== 'local')
        return ctx;
    const { legacy, target } = choice;
    if (!(await exists(legacy)) || (await exists(target)))
        return ctx;
    if (!ctx.serviceDisabled) {
        for (const name of ['engine', 'bridge'])
            await serviceFor(ctx, name).stop().catch(() => { });
    }
    try {
        await moveDir(legacy, target);
    }
    catch (error) {
        warn(L(`数据目录没搬成，先照旧用 ${legacy}：${error.message}`, `Could not move the data folder; still using ${legacy}: ${error.message}`));
        return ctx;
    }
    const moved = { ...ctx, paths: makePaths(target), homeChoice: { ...choice, home: target, pendingMove: false } };
    try {
        const text = await readFile(moved.paths.state, 'utf8');
        await atomicWrite(moved.paths.state, JSON.stringify(rebaseJsonPaths(JSON.parse(text), legacy, target), null, 2) + '\n', { mode: 0o600 });
    }
    catch {
        // 没有台账（还没装完）就不用改
    }
    if (ctx.platform === 'win32') {
        const v = await currentVersion(moved);
        if (v)
            await activateVersion(moved, v).catch(() => { });
    }
    // 「卸载过」的标记跟着走
    if (await exists(`${legacy}.uninstalled`))
        await rename(`${legacy}.uninstalled`, `${target}.uninstalled`).catch(() => { });
    ok(L(`数据目录已搬到 ${target}（跟着 DSH 走）`, `Data folder moved to ${target} (it now lives with DSH)`));
    return moved;
}
