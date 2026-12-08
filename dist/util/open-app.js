// util/open-app.ts — 打开本机的一个桌面 App（签到失败时「打开 Trae 重新登录」用，设计 §14.60）
//
// 只打开守护进程认得的 App（名字来自读到凭据的位置，不来自页面），不带任何参数。
// macOS：open -a <名字>；Windows：%LOCALAPPDATA%\Programs\<名字>\<名字>.exe（Trae 的默认安装位置）。别的系统不支持。
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { L } from '../i18n.js';
/** 这台能不能替用户打开 App（看守护进程所在的机器） */
export const canOpenApps = (platform = process.platform) => platform === 'darwin' || platform === 'win32';
export async function openLocalApp(app, platform = process.platform, env = process.env) {
    const notFound = () => new Error(L(`没在这台电脑上找到「${app}」，请自己打开它`, `Could not find "${app}" on this computer; please open it yourself`));
    if (platform === 'darwin') {
        await new Promise((resolve, reject) => {
            const child = spawn('open', ['-a', app], { stdio: 'ignore' });
            child.on('error', () => reject(notFound()));
            child.on('exit', (code) => (code === 0 ? resolve() : reject(notFound())));
        });
        return;
    }
    if (platform === 'win32') {
        const base = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
        const exe = join(base, 'Programs', app, `${app}.exe`);
        try {
            await access(exe);
        }
        catch {
            throw notFound();
        }
        spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
        return;
    }
    throw new Error(L(`这台电脑不支持替你打开「${app}」，请自己打开它`, `Opening "${app}" is not supported here; please open it yourself`));
}
