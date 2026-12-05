// 推理档位：查实了才开，出错就收，用户自己设的不动（设计 §14.56）
import YAML from 'yaml'
import { describe, expect, it } from 'vitest'
import { providerSpec } from '../../src/dsh/connect.js'
import { readProvider, upsertProvider } from '../../src/dsh/patch.js'
import { addAutoModels, reasoningLevels, renderCompat, type CompatUpstream } from '../../src/engine/compat.js'
import { learnAll, learnOne, reasoningDue, reasoningWorks, thinkingAmount, type ModelHealth } from '../../src/daemon/model-health.js'

const ID = 'dsh-model-siliconflow'
const effort = { low: 'low', medium: 'medium', high: 'high' }

describe('reasoning levels written to dsh (§14.56)', () => {
  it('writes the levels we verified, and turns off the developer role only when some model reasons', () => {
    const plain = upsertProvider(null, ID, providerSpec(8317, [{ id: 'a', name: 'a' }]))
    expect((readProvider(plain.text, ID) as { compat?: unknown }).compat).toBeUndefined()
    expect(plain.auto).toEqual({})

    const r = upsertProvider(null, ID, providerSpec(8317, [{ id: 'a', name: 'a', reasoningEfforts: effort }, { id: 'b', name: 'b' }]))
    const p = readProvider(r.text, ID) as { compat?: Record<string, unknown>; models: Record<string, unknown>[] }
    expect(p.compat).toEqual({ supportsDeveloperRole: false })
    expect(p.models[0]!.reasoningEfforts).toEqual(effort)
    expect(p.models[1]!.reasoningEfforts).toBeUndefined()
    expect(Object.keys(r.auto)).toEqual(['a'])
    expect(r.user).toEqual([])
  })

  it('replaces or withdraws our own levels, but never touches levels the user set in dsh', () => {
    const first = upsertProvider(null, ID, providerSpec(8317, [{ id: 'a', name: 'a', reasoningEfforts: effort }, { id: 'b', name: 'b' }]))
    // 用户在 dsh 里给 b 开了档位，还把路由上的开关改成 true
    const doc = YAML.parse(first.text)
    const prov = doc[0].config.providers[ID]
    prov.models[1].reasoningEfforts = { high: 'high' }
    prov.compat = { supportsDeveloperRole: true }
    const edited = YAML.stringify(doc)

    // 下一次同步：a 被上游拒了（我们不再声明），b 我们也没声明
    const next = upsertProvider(edited, ID, providerSpec(8317, [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }]), first.auto)
    const p = readProvider(next.text, ID) as { compat?: Record<string, unknown>; models: Record<string, unknown>[] }
    expect(p.models[0]!.reasoningEfforts).toBeUndefined() // 我们开的：收回
    expect(p.models[1]!.reasoningEfforts).toEqual({ high: 'high' }) // 用户开的：不动
    expect(p.compat).toEqual({ supportsDeveloperRole: true }) // 用户的开关为准
    expect(next.user).toEqual(['b'])
    expect(next.auto).toEqual({})

    // 我们查到的档位变了：换成新的（还是我们的）
    const third = upsertProvider(first.text, ID, providerSpec(8317, [{ id: 'a', name: 'a', reasoningEfforts: { low: 'low', high: 'high' } }]), first.auto)
    expect((readProvider(third.text, ID) as { models: Record<string, unknown>[] }).models[0]!.reasoningEfforts).toEqual({ low: 'low', high: 'high' })

    // 升级前就有的档位（我们没记过账）：当成用户的
    const legacy = upsertProvider(first.text, ID, providerSpec(8317, [{ id: 'a', name: 'a' }]), undefined)
    expect((readProvider(legacy.text, ID) as { models: Record<string, unknown>[] }).models[0]!.reasoningEfforts).toEqual(effort)
    expect(legacy.user).toEqual(['a'])
  })

  it('tells the engine the exact levels, and an auto model only gets levels every source has', () => {
    expect(reasoningLevels(['high', 'low', 'max', 'weird'])).toEqual(['low', 'high', 'max'])
    const up = (name: string, reasoning?: string[]): CompatUpstream => ({ name, label: name, baseUrl: 'http://x/v1', apiKey: 'k', models: [{ name: 'glm', alias: `${name}/glm`, cost: 'free', ...(reasoning ? { reasoning } : {}) }] })
    const ups = addAutoModels([up('a', ['low', 'high', 'max']), up('b', ['low', 'high'])])
    expect(ups[0]!.models.find((m) => m.alias === 'auto/glm')!.reasoning).toEqual(['low', 'high'])
    expect(renderCompat(ups)[0]!.models).toContainEqual(expect.objectContaining({ alias: 'a/glm', thinking: { levels: ['low', 'high', 'max'] } }))
    const none = addAutoModels([up('a', ['low', 'high']), up('b')])
    expect(none[0]!.models.find((m) => m.alias === 'auto/glm')!.reasoning).toBeUndefined()
    expect(renderCompat(none)[1]!.models[0]).not.toHaveProperty('thinking')
  })
})

describe('reasoning probe and learning (§14.56)', () => {
  it('counts thinking from usage, else from the reasoning text', () => {
    expect(thinkingAmount(JSON.stringify({ usage: { completion_tokens_details: { reasoning_tokens: 321 } } }))).toBe(321)
    expect(thinkingAmount(JSON.stringify({ choices: [{ message: { reasoning_content: 'x'.repeat(200) } }] }))).toBe(100)
    expect(thinkingAmount('not json')).toBe(0)
  })

  it('only trusts levels when high clearly thinks more than low', () => {
    expect(reasoningWorks(100, 400)).toBe(true)
    expect(reasoningWorks(0, 80)).toBe(true)
    expect(reasoningWorks(300, 320)).toBe(false) // 上游不认档位，两次差不多
    expect(reasoningWorks(0, 0)).toBe(false) // 不会推理
    expect(reasoningDue(undefined)).toBe(true)
    expect(reasoningDue({ via: 'none', at: new Date().toISOString() })).toBe(false)
    expect(reasoningDue({ via: 'none', at: '2020-01-01T00:00:00Z' })).toBe(true)
  })

  it('learns a rejected reasoning parameter and a free tier with no quota for the model', () => {
    const at = new Date().toISOString()
    expect(learnOne({ model: 'siliconflow/x', source: 'siliconflow', status: 400, message: 'Unrecognized request argument supplied: reasoning_effort', at })?.kind).toBe('no_reasoning')
    expect(learnOne({ model: 'gemini/gemini-2.5-pro', source: 'gemini', status: 429, message: 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-2.5-pro', at })?.kind).toBe('no_quota')
    // 普通的限流不算
    expect(learnOne({ model: 'gemini/gemini-2.5-flash', source: 'gemini', status: 429, message: 'Quota exceeded for metric: …, limit: 250, model: gemini-2.5-flash', at })).toBeNull()

    const h: ModelHealth = { broken: {}, maxTokens: {}, badKeys: {} }
    expect(learnAll(h, [
      { model: 'siliconflow/x', source: 'siliconflow', status: 400, message: 'reasoning_effort is not supported', at },
      { model: 'gemini/gemini-2.5-pro', source: 'gemini', status: 429, message: 'quota exceeded, limit: 0', at },
    ])).toBe(true)
    expect(h.reasoning?.['siliconflow/x']?.via).toBe('rejected')
    expect(h.broken['siliconflow/x']).toBeUndefined() // 模型本身还能用，只是不开推理
    expect(h.broken['gemini/gemini-2.5-pro']?.reason).toBe('no_quota')
  })
})
