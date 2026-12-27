// 无用户级 systemd 的本机 Linux。CLI 与插件共用同一个进程记录，插件只补启动，不接管外部进程。
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { open, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import YAML from 'yaml';
import { DshModelError } from '../errors.js';
import { L } from '../i18n.js';
import { withLock } from '../state.js';
import { readJson, writeJson } from '../util/fs.js';
import { isPortFree } from '../util/port.js';
import { nodeChildEnv } from './node-runtime.js';
async function endpoint(ctx, name) {
    // YAML / JSON 解析错误可能带有密钥，不能直接写进宿主的日志。
    try {
        if (name === 'bridge') {
            const cfg = await readJson(join(ctx.paths.home, 'bridge.json'));
            if (cfg && validPort(cfg.port) && typeof cfg.secret === 'string' && cfg.secret.trim())
                return cfg;
        }
        else {
            const cfg = YAML.parse(await readFile(ctx.paths.engineYaml, 'utf8'));
            const keys = cfg?.access?.['api-keys'];
            if (validPort(cfg?.server?.port) && cfg.server.host === '127.0.0.1' && Array.isArray(keys) && keys.some((k) => typeof k === 'string' && k.trim())) {
                return { port: cfg.server.port };
            }
        }
    }
    catch { /* 与配置不完整同样处理 */ }
    throw new DshModelError('not_setup', L(`${name} 配置缺失或无效，请执行 dsh-model setup`, `Missing or invalid ${name} configuration. Run dsh-model setup`));
}
function validPort(value) {
    return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535;
}
async function responding({ port, secret }) {
    try {
        const r = await fetch(`http://127.0.0.1:${port}/${secret ? 'status' : 'healthz'}`, {
            headers: secret ? { Authorization: `Bearer ${secret}` } : {},
            redirect: 'error',
            signal: AbortSignal.timeout(2500),
        });
        await r.body?.cancel();
        return r.ok;
    }
    catch {
        return false;
    }
}
// PID 可在容器或手机重启后复用。只有本次 spawn 注入的随机值相符时才允许发信号。
async function ownedPid(record) {
    if (!record || !('pid' in record) || !Number.isSafeInteger(record.pid) || record.pid <= 1 || !record.token)
        return;
    try {
        const env = await readFile(`/proc/${record.pid}/environ`, 'utf8');
        if (env.split('\0').includes(`DSH_MODEL_SERVICE_TOKEN=${record.token}`))
            return record.pid;
    }
    catch (error) {
        // 重启后同一个 PID 可能属于其他用户，/proc 会拒绝读取。不能对它发信号或用它阻挡冷启动。
        if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code ?? ''))
            throw error;
    }
}
async function launch(ctx, spec) {
    const token = randomBytes(16).toString('hex');
    const env = { ...ctx.env, ...spec.env, DSH_MODEL_SERVICE: 'detached', DSH_MODEL_SERVICE_TOKEN: token };
    delete env.DSH_MODEL_BACKUP_PASSWORD;
    const out = await open(spec.stdoutPath, 'a', 0o600);
    try {
        const child = spawn(spec.program[0], spec.program.slice(1), {
            cwd: spec.workingDirectory,
            env: spec.runtime ? nodeChildEnv(spec.runtime, env) : env,
            detached: true,
            stdio: ['ignore', out.fd, out.fd],
        });
        await once(child, 'spawn');
        child.unref();
        try {
            await writeJson(spec.file, { pid: child.pid, token });
        }
        catch (error) {
            child.kill('SIGTERM');
            throw error;
        }
    }
    finally {
        await out.close();
    }
}
export function detachedService(ctx, name, spec) {
    const readRecord = () => readJson(spec.file);
    const failure = (detail) => new DshModelError('service_failed', `${name}: ${detail} (${spec.stdoutPath})`);
    const start = async ({ automatic = false } = {}) => {
        const record = await readRecord();
        if (automatic && record && 'paused' in record)
            return;
        const target = await endpoint(ctx, name);
        if (await responding(target)) {
            if (record && 'paused' in record)
                await rm(spec.file, { force: true });
            return;
        }
        // 正在冷启动的进程可能还没监听。端口上其他服务返回 401 等错误也不能重复启动。
        if (await ownedPid(record))
            return;
        if (!(await isPortFree(target.port))) {
            throw failure(L(`端口 ${target.port} 已占用`, `Port ${target.port} is in use`));
        }
        try {
            await launch(ctx, spec);
        }
        catch (error) {
            throw failure(error.message);
        }
    };
    const terminate = async () => {
        const record = await readRecord();
        const pid = await ownedPid(record);
        if (!pid)
            return;
        try {
            process.kill(pid, 'SIGTERM');
        }
        catch (error) {
            if (error.code !== 'ESRCH')
                throw error;
        }
        const deadline = Date.now() + 10_000;
        while (await ownedPid(record)) {
            if (Date.now() >= deadline)
                throw failure(L('等待退出超时', 'Timed out waiting for exit'));
            await sleep(100);
        }
    };
    const pause = (paused) => withLock(ctx, async () => {
        await terminate();
        await writeJson(spec.file, { paused });
    });
    return {
        kind: 'detached',
        spec,
        render: () => spec.program.join(' '),
        install: start,
        start,
        stop: () => pause('stop'),
        uninstall: () => pause('uninstall'),
        async restart() {
            await terminate();
            await start();
        },
        async status() {
            const record = await readRecord();
            const paused = record && 'paused' in record ? record.paused : undefined;
            const target = await endpoint(ctx, name).catch(() => null);
            const running = target ? await responding(target) : false;
            const pid = await ownedPid(record);
            return {
                installed: Boolean(target) && paused !== 'uninstall',
                running,
                paused: Boolean(paused),
                pid,
                detail: running ? 'running' : paused ? 'disabled' : pid ? 'starting' : 'stopped',
            };
        },
    };
}
