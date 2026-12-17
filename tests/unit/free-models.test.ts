import { rm } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { Daemon } from '../../src/daemon/core.js'
import type { FreeOverview } from '../../src/free/service.js'
import { keyCatalogPath } from '../../src/integrations/apikeys.js'
import { saveSecrets } from '../../src/secrets.js'
import { defaultConfig, loadConfig, saveConfig } from '../../src/state.js'
import { writeJson } from '../../src/util/fs.js'
import { tempCtx } from './helpers.js'

describe('POST /free/model (#9)', () => {
  it('applies a batch once, keeps other settings and lists even members outside the routing order', async () => {
    const { ctx, root } = await tempCtx()
    try {
      const d = new Daemon(ctx)
      const sync = vi.spyOn(d, 'resync').mockResolvedValue(undefined)
      vi.spyOn(d, 'checkers').mockResolvedValue([])
      const post = (body: unknown) => d.handle('POST', '/free/model', body, new URLSearchParams())
      const models = ['org/a', 'b', 'c', 'd']
      const aliases = models.map((id) => `custom-a/${id}`)
      const other = 'custom-b/org/a'
      const initial = { exclude: [aliases[0]!, 'ollama/keep-out'], include: [other], confirmed: ['groq'] }
      await saveConfig(ctx, { ...defaultConfig(), freePool: initial })
      await saveSecrets(ctx, { apikeys: { 'custom-a': { key: 'a', label: 'A' }, 'custom-b': { key: 'b', label: 'B' } } })
      await writeJson(keyCatalogPath(ctx.paths.home), {
        'custom-a': { updatedAt: '', models: [...models, 'org/guard'].map((id) => ({ id })) },
        'custom-b': { updatedAt: '', models: [{ id: 'org/a' }] },
      })
      expect((await d.freeOverview()).addable.map((m) => m.alias)).toEqual(aliases)
      const added = await post({ aliases: [...aliases, aliases[0]], on: true })
      expect(added.status).toBe(200)
      expect(sync).toHaveBeenCalledTimes(1)
      const overview = added.body as FreeOverview
      expect(overview.config).toMatchObject({ include: [other, ...aliases], exclude: ['ollama/keep-out'], confirmed: ['groq'] })
      expect(overview.addable).toEqual([])
      expect(overview.members.filter((m) => m.source === 'custom-a')).toHaveLength(4)
      expect(overview.pool.find((p) => p.tier === 'auto')!.models.filter((m) => m.source === 'custom-a')).toHaveLength(3)
      ;(await d.free.loadState()).cooldown['custom-a'] = new Date(Date.now() + 60_000).toISOString()
      const cooling = await d.freeOverview()
      expect(cooling.members).toEqual(overview.members)
      expect(cooling.pool.flatMap((p) => p.models).every((m) => m.alias === other)).toBe(true)

      const removed = await post({ aliases: [...aliases, aliases[1]], on: false })
      expect(sync).toHaveBeenCalledTimes(2)
      expect(removed.body).toMatchObject({ members: [{ alias: other }], userAdded: [{ alias: other }] })
      expect((await loadConfig(ctx)).freePool).toEqual({ ...initial, exclude: ['ollama/keep-out', ...aliases] })
      // 原来的单模型请求仍可放回、移出
      expect((await post({ alias: aliases[0] })).body).toMatchObject({ config: { include: [other, aliases[0]] } })
      expect((await post({ alias: other, on: false })).body).toMatchObject({ config: { include: [aliases[0]] } })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects the entire batch before any config change or sync', async () => {
    const { ctx, root } = await tempCtx()
    try {
      const d = new Daemon(ctx)
      const sync = vi.spyOn(d, 'resync').mockResolvedValue(undefined)
      const alias = 'custom-x/org/model'
      await saveConfig(ctx, { ...defaultConfig(), freePool: { include: [alias] } })
      for (const body of [
        { aliases: [], on: true }, { aliases: alias, on: false }, { aliases: [alias] },
        { aliases: [alias], on: 'false' }, { alias, aliases: [alias], on: false },
        { aliases: [alias, 'bad'], on: false }, { aliases: [alias, ['nested/array']], on: false },
      ]) {
        expect(await d.handle('POST', '/free/model', body, new URLSearchParams())).toMatchObject({ status: 400, body: { error: { code: 'bad_model' } } })
      }
      expect(sync).not.toHaveBeenCalled()
      expect((await loadConfig(ctx)).freePool).toEqual({ include: [alias] })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
