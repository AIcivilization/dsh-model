// commands/self.ts — 更新 dsh-model 自己（命令行与 dsh 管理页的「更新」共用）
//
// 1. 新版本装到原来的位置：npm 全局装的就 npm install -g；从 dsh 管理页一键安装的（程序就在插件目录里）跳过这步；
// 2. dsh 里的插件换成同一版本（插件页的新代码要重启一次 dsh 才生效）；
// 3. 用新版本执行一次 repair：重写服务文件、重启引擎与守护进程、同步模型。
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { chown, realpath, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { requireRootInVps } from '../context.js';
import { DshModelError, isDshModelError } from '../errors.js';
import { L, lang } from '../i18n.js';
import { installDshPlugin, pluginRoot } from '../integrations/dshplugin.js';
import { loadAll, saveAll } from '../ops.js';
import { withLock } from '../state.js';
import { run, runInherit } from '../util/exec.js';
import { exists } from '../util/fs.js';
import { info, next, ok, skip, warn } from '../util/output.js';
import { PKG_ROOT, pkgVersion } from '../util/pkg.js';
import { takeAdminRequest } from '../service/admin.js';
import { nodeChildEnv, resolveServiceNode } from '../service/node-runtime.js';
const REGISTRY = 'https://registry.npmjs.org/dsh-model';
/** a 比 b 新（只比 major.minor.patch） */
export function isNewer(a, b) {
    const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < 3; i++)
        if ((pa[i] ?? 0) !== (pb[i] ?? 0))
            return (pa[i] ?? 0) > (pb[i] ?? 0);
    return false;
}
export async function latestVersion() {
    try {
        const r = await fetch(`${REGISTRY}/latest`, { signal: AbortSignal.timeout(10_000) });
        if (!r.ok)
            return null;
        return String((await r.json()).version ?? '') || null;
    }
    catch {
        return null;
    }
}
/** 和当前 node 同目录的 npm，以及让它能找到 node 的环境 */
async function npmBeside() {
    if (process.versions.electron)
        return null;
    const dir = dirname(process.execPath);
    // Windows 上 npm 是 npm.cmd（exec.ts 会经 cmd.exe 调它）；PATH 分隔符也不同
    const npm = join(dir, process.platform === 'win32' ? 'npm.cmd' : 'npm');
    if (!(await exists(npm)))
        return null;
    return { npm, env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}` } };
}
/** 当前程序是不是 npm 全局装的（是就能用 npm install -g 原地更新） */
async function npmGlobalInstall() {
    const n = await npmBeside();
    if (!n)
        return null;
    const r = await run(n.npm, ['root', '-g'], { env: n.env, timeoutMs: 20_000 });
    if (r.code !== 0)
        return null;
    try {
        return (await realpath(join(r.stdout.trim(), 'dsh-model'))) === (await realpath(PKG_ROOT)) ? n : null;
    }
    catch {
        return null;
    }
}
export async function selfUpdate(ctx, opts = {}) {
    requireRootInVps(ctx);
    const current = pkgVersion();
    const target = opts.to ?? (await latestVersion());
    if (!target)
        throw new DshModelError('no_latest', L('查不到 npm 上的最新版本（网络？）', 'Could not get the latest version from npm (network?)'), L('稍后再试，或指定：dsh-model self-update --to <版本>', 'Try later, or pass one: dsh-model self-update --to <version>'));
    if (!opts.to && !isNewer(target, current)) {
        ok(L(`已是最新（${current}；npm 上最新 ${target}）`, `Up to date (${current}; latest on npm is ${target})`));
        return 0;
    }
    info(L(`当前 ${current}，目标 ${target}`, `Current ${current}, target ${target}`));
    // 1. 程序本身
    let root = PKG_ROOT;
    const npm = await npmGlobalInstall();
    if (target === current)
        skip(L('程序已是这个版本', 'The program is already at this version'));
    else if (npm) {
        info(L(`npm install -g dsh-model@${target}`, `npm install -g dsh-model@${target}`));
        const code = await runInherit(npm.npm, ['install', '-g', `dsh-model@${target}`], { env: npm.env });
        if (code !== 0)
            throw new DshModelError('update_failed', L(`npm 安装失败（退出码 ${code}）`, `npm install failed (exit code ${code})`));
        ok(L(`程序已更新到 ${target}`, `Program updated to ${target}`));
    }
    else {
        skip(L('程序在 dsh 的插件目录里，随插件一起更新', 'The program lives in the dsh plugin directory and is updated with it'));
    }
    // 2. dsh 里的插件
    // 插件没换成也继续：服务照样要用新版本重装，插件之后可以在 dsh 的插件市场更新
    try {
        await withLock(ctx, async () => {
            const all = await loadAll(ctx);
            await installDshPlugin(ctx, all, { version: target, replaceUser: true });
            await saveAll(ctx, all);
            if (!npm)
                root = (await pluginRoot(ctx, all.config.dsh.profile)) ?? root;
        });
    }
    catch (error) {
        warn(`${error.message}${isDshModelError(error) && error.hint ? ` — ${error.hint}` : ''}`);
    }
    // 3. 用新版本重装服务并重启（从桌面版里跑时用独立 Node，别再用 DeepSeek Harness.exe）
    info(L('用新版本重装服务…', 'Reinstalling the services with the new version…'));
    const runtime = resolveServiceNode({ env: ctx.env, dshHome: ctx.dshHome });
    const code = await runInherit(runtime.path, [join(root, 'bin', 'dsh-model.js'), 'repair', '--lang', lang()], {
        env: nodeChildEnv(runtime, process.env),
    });
    if (code !== 0) {
        warn(L(`repair 没有完成（退出码 ${code}）：执行 dsh-model repair 重试`, `repair did not finish (exit code ${code}); run dsh-model repair to retry`));
        return 1;
    }
    ok(L(`已更新到 ${target}`, `Updated to ${target}`));
    next(L('重启一次 dsh，管理页的新代码才会生效', 'Restart dsh once so the management page picks up the new code'));
    return 0;
}
/** 管理页请求的日志：更新写在 home 里；卸载会删 home，写在它外面 */
export function selfJobLog(ctx, action) {
    if (action === 'uninstall')
        return join(dirname(ctx.paths.home), 'dsh-model-uninstall.log');
    return join(ctx.paths.home, action === 'repair' ? 'repair.log' : 'update.log');
}
/** admin-run 跑完在日志最后写的一行：页面据此知道结束了、成没成 */
export const ADMIN_DONE_RE = /^\[dsh-model\] exit (-?\d+)$/m;
/** 由 dsh-model-admin.service（root）执行：取出管理页的请求单，只做 update / uninstall */
export async function adminRun(ctx) {
    if (!ctx.isRoot)
        throw new DshModelError('needs_root', L('admin-run 只由 dsh-model-admin 服务以 root 执行', 'admin-run is run by the dsh-model-admin service as root'));
    const req = await takeAdminRequest(ctx);
    if (!req)
        return 0;
    if (req.action === 'restart-dsh') {
        // dsh-vps 的 dsh 由 dsh-gate 管着：重启它（会断开当前会话，页面会自己重连）
        const r = await run('systemctl', ['restart', 'dsh-gate']);
        return r.code;
    }
    const log = selfJobLog(ctx, req.action);
    const out = openSync(log, 'w', 0o600);
    if (ctx.owner)
        await chown(log, ctx.owner.uid, ctx.owner.gid).catch(() => { });
    // repair 就是重跑 setup（幂等，什么缺了补什么；比 repair 命令能修的多）
    const args = req.action === 'update' ? ['update'] : req.action === 'repair' ? ['setup', '--skip-dsh-plugin'] : ['uninstall', '--yes', '--remove-plugin', ...(req.keepAuth ? ['--keep-auth'] : [])];
    const code = await new Promise((resolve) => {
        const runtime = resolveServiceNode({ env: process.env, dshHome: ctx.dshHome });
        const child = spawn(runtime.path, [join(PKG_ROOT, 'bin', 'dsh-model.js'), ...args, '--lang', req.lang ?? 'zh'], {
            stdio: ['ignore', out, out],
            windowsHide: true,
            env: { ...nodeChildEnv(runtime, process.env), NO_COLOR: '1', NODE_NO_WARNINGS: '1' },
        });
        child.on('error', () => resolve(-1));
        child.on('exit', (c) => resolve(c ?? -1));
    });
    closeSync(out);
    await writeFile(log, `\n[dsh-model] exit ${code}\n`, { flag: 'a' }).catch(() => { });
    return code;
}
