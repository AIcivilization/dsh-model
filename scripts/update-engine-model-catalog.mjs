#!/usr/bin/env node
// Refresh the bundled CLIProxyAPI catalog and keep Kimi K3.2 Flash available
// until router-for-me/models includes it in the upstream catalog.

import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = 'https://raw.githubusercontent.com/router-for-me/models/main/models.json'
const output = join(dirname(fileURLToPath(import.meta.url)), '..', 'engine-model-catalog.json')
const model = {
  id: 'kimi-k3.2-flash',
  object: 'model',
  created: 1797897600,
  owned_by: 'moonshot',
  type: 'kimi',
  display_name: 'Kimi K3.2 Flash',
  description: "Kimi K3.2 Flash - Moonshot AI's fast, cost-efficient multimodal reasoning model with 1M context window",
  context_length: 1048576,
  max_completion_tokens: 65536,
  thinking: { zero_allowed: false, levels: ['low', 'high', 'max'] },
  supportedInputModalities: ['text', 'image', 'video'],
  supportedOutputModalities: ['text'],
}

const response = await fetch(source, { headers: { 'user-agent': 'dsh-model-catalog-sync' } })
if (!response.ok) throw new Error(`Failed to fetch ${source}: HTTP ${response.status}`)
const catalog = await response.json()
if (!Array.isArray(catalog.kimi)) throw new Error('Upstream catalog has no kimi model array')

const matches = catalog.kimi.filter((entry) => entry.id === model.id)
if (matches.length > 1) throw new Error(`Duplicate ${model.id} entries in upstream catalog`)
if (matches.length === 0) {
  const after = catalog.kimi.findIndex((entry) => entry.id === 'kimi-k3.1-pro-highspeed')
  catalog.kimi.splice(after < 0 ? catalog.kimi.length : after + 1, 0, model)
}

await writeFile(output, `${JSON.stringify(catalog, null, 2)}\n`)
console.log(`Wrote ${output}; kimi-k3.2-flash ${matches.length ? 'comes from upstream' : 'added as a local compatibility entry'}`)
