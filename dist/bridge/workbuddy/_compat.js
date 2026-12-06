// _compat.ts — 移植代码原本依赖 dsh 的 @deepseek-ai/dsh-atomic-write 与 @deepseek-ai/dsh-home-paths，这里给出 dsh-model 的等价实现。
// resolveDshHome() 在移植代码里只用来放自己的状态文件（凭据副本、版本缓存），所以指向 bridge 的状态目录，而不是 dsh 的 DSH_HOME。
import { open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { chooseHome } from '../../home.js';
import { atomicWrite, ensureDir } from '../../util/fs.js';
import { PKG_ROOT } from '../../util/pkg.js';
/** bridge 的状态目录：<dsh-model 数据目录>/workbuddy（数据目录见 home.ts） */
export function resolveDshHome() {
    return join(chooseHome(process.env, { pkgRoot: PKG_ROOT, vps: process.platform === 'linux' && existsSync('/opt/dsh-vps') && process.env.DSH_MODEL_MODE !== 'local' }).home, 'workbuddy');
}
export async function writeFileAtomic(file, data, options = {}) {
    await ensureDir(dirname(file), { mode: options.dirMode ?? 0o700 });
    await atomicWrite(file, data, { mode: options.mode ?? 0o600 });
}
/** 跨进程文件锁（bridge 与 CLI 可能同时刷新令牌）：<file>.lock 用 O_EXCL 抢占，过期 30s 视为遗留 */
export async function withFileLock(file, fn) {
    const lock = `${file}.lock`;
    await ensureDir(dirname(lock), { mode: 0o700 });
    const deadline = Date.now() + 15_000;
    for (;;) {
        try {
            const handle = await open(lock, 'wx', 0o600);
            await handle.writeFile(String(Date.now()));
            await handle.close();
            break;
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
            try {
                const { stat } = await import('node:fs/promises');
                if (Date.now() - (await stat(lock)).mtimeMs > 30_000) {
                    await rm(lock, { force: true });
                    continue;
                }
            }
            catch {
                continue;
            }
            if (Date.now() > deadline)
                throw new Error(`timed out waiting for lock ${lock}`);
            await new Promise((r) => setTimeout(r, 100));
        }
    }
    try {
        return await fn();
    }
    finally {
        await rm(lock, { force: true });
    }
}
