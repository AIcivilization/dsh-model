// 插件只负责已配置的本机 Linux。安装、迁移、升级仍走 CLI。
import { join } from 'node:path';
import { createContext } from '../context.js';
import { uninstalledMarkers } from '../home.js';
import { loadConfig, withLock } from '../state.js';
import { exists } from '../util/fs.js';
import { serviceFor } from './index.js';
/** 系统能管理服务时返回 false，让插件撤掉巡检定时器。 */
export async function checkLocalServices(cancelled) {
    const ctx = await createContext();
    const choice = ctx.homeChoice;
    if (!ctx.detached || !choice)
        return false;
    if (choice.pendingMove || cancelled())
        return true;
    const configured = async () => {
        if (cancelled() || !(await exists(join(choice.home, 'bridge.json'))))
            return false;
        for (const file of uninstalledMarkers(choice))
            if (await exists(file))
                return false;
        return true;
    };
    if (!(await configured()))
        return true;
    // 常规巡检不占用配置锁。发现缺失时再加锁复查，避免并行加载插件或与 setup 同时启动。
    const ensure = async (name) => {
        const svc = serviceFor(ctx, name);
        const status = await svc.status();
        if (status.running || status.pid || status.paused || cancelled())
            return;
        await withLock(ctx, async () => {
            if (!(await configured()))
                return;
            const proxy = name === 'bridge' ? (await loadConfig(ctx)).proxy : undefined;
            await serviceFor(ctx, name, proxy).start({ automatic: true });
        });
    };
    for (const name of ['engine', 'bridge']) {
        try {
            await ensure(name);
        }
        catch (error) {
            // 一个进程启动失败不能挡住另一个。只记录错误码，不输出配置文件中的敏感内容。
            const code = error.code;
            if (code !== 'locked')
                console.warn(`[dsh-model] ${name}: ${code ?? 'start failed'} (${name}.stdout.log)`);
        }
    }
    return true;
}
