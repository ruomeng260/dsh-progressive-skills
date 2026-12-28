import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { host } from './host.mjs'

const plugin = await import('../index.js')
const { Context } = host('@deepseek-ai/cordis')
const { bindScopeParent, createScope } = host('@deepseek-ai/dsh-scope')
const nativeSkill = host('@deepseek-ai/dsh-tool-skill')
const { LlmAdapter, createUserMessage } = host('@deepseek-ai/dsh-llm')
const root = new Context()
const home = await mkdtemp(join(tmpdir(), 'dsh-global-skills-'))
const heading = '# Instructions\nFixture body visible after a load.'
const description = 'Find a phrase early. ' + 'More metadata '.repeat(17) + 'Needle retained in full description.'
const signal = AbortSignal.timeout(5000)

try {
  for (const name of ['global-policy', 'global-excluded', 'local-only']) {
    const directory = join(home, 'skills', name)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n${heading}\n`)
  }
  root.provide('dshHomePath', (...parts) => join(home, ...parts))
  root.provide('workingDirectory', { async ensure() { return home }, host() { return undefined } })
  for (const name of ['dsh-session-data-persisted', 'dsh-session-store', 'dsh-session-projection', 'dsh-agent', 'dsh-llm',
    'dsh-system-prompt', 'dsh-tools', 'dsh-skill', 'dsh-agent-loop']) {
    await root.plugin(host(`@deepseek-ai/${name}`).default, {}).await()
  }
  await root.plugin(host('@deepseek-ai/dsh-tool-registry-native'), {}).await()

  const requests = []
  root.llm.registerAdapter(['local-fixture'], new class extends LlmAdapter {
    async *stream(request) {
      requests.push(request)
      yield { type: 'text-delta', index: 0, text: 'done' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())
  const agentOptions = { provider: 'local-fixture', model: 'fixture' }
  const old = await root.agents.create({ sessionId: 'existing-minimal', agentOptions })
  const bundle = root.plugin(plugin, { globalSkills: ['global-policy', 'global-excluded'] })
  await bundle.await()
  assert.ok(root.tools.get('skill', old.agent))
  const projected = await root.skills.list({ cwd: home })
  assert.deepEqual(projected.map(skill => skill.name).sort(), ['global-excluded', 'global-policy'])
  assert.equal(projected.find(skill => skill.name === 'global-policy').description, description)
  assert.equal(root.tools.get('skill'), undefined)

  const presetKey = {}
  const preset = createScope(root, presetKey)
  await preset.ctx.plugin(nativeSkill, { excludedSkills: ['global-excluded'] }).await()
  const standard = await root.agents.create({
    sessionId: 'existing-preset',
    agentOptions,
    setup(_ctx, agent) { bindScopeParent(agent, presetKey) },
  })
  const fresh = await root.agents.create({ sessionId: 'new-minimal', agentOptions })
  assert.equal(root.tools.get('skill', standard.agent), root.tools.get('skill', presetKey))
  assert.ok(root.tools.get('skill', fresh.agent))

  async function turn(agent, text) {
    const result = Promise.withResolvers()
    const stopStatus = root.on('agent/status', event => {
      if (event.agent === agent && event.status === 'idle') result.resolve()
    })
    const stopError = root.on('agent/error', event => {
      if (event.agent === agent) result.reject(event.error)
    })
    const timeout = setTimeout(() => result.reject(new Error('Timed out waiting for the local fixture')), 4000)
    try {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await result.promise
    } finally {
      clearTimeout(timeout)
      stopStatus()
      stopError()
    }
  }

  await turn(old.agent, 'Find a policy')
  await turn(standard.agent, '/global-policy')
  const events = agent => agent.session.snapshotEvents()
  const catalog = agent => events(agent).find(event => event.type === 'user/message' && event.data.source.kind === 'skill-catalog').data
  assert.ok(requests[0].tools.some(tool => tool.name === 'skill_search'))
  assert.ok(!requests[0].messages.some(message => message.content.some(block => block.text?.includes('Fixture body'))))
  assert.equal(catalog(old.agent).source.entries.find(entry => entry.name === 'global-policy').description.length, 140)
  assert.deepEqual(catalog(standard.agent).source.entries.map(entry => entry.name), ['global-policy'])
  assert.equal(events(standard.agent).filter(event => event.type === 'user/message' && event.data.source.kind === 'skill-invocation').length, 1)
  const exec = { agent: standard.agent, signal }
  const search = await root.tools.get('skill_search', standard.agent).execute({ query: 'Needle' }, exec)
  assert.deepEqual(search.matches.map(skill => skill.name), ['global-policy'])
  assert.ok(search.matches[0].description.includes('Needle'))
  const result = await root.tools.get('skill_load', standard.agent).execute({ name: 'global-policy', section: 'Instructions' }, exec)
  assert.ok(result.content.includes('Fixture body'))
  await assert.rejects(root.tools.get('skill_load', standard.agent).execute({ name: 'global-excluded' }, exec), { code: 'SKILL_NOT_FOUND' })
  // When another provider already scans default roots, the fallback must yield silently.
  const nativeFs = host('@deepseek-ai/dsh-skill-filesystem')
  const fsFiber = root.plugin(nativeFs, { providerName: 'custom-default-fs', includeDefaultRoots: true })
  await fsFiber.await()
  const afterNative = await root.skills.list({ cwd: home })
  assert.equal(afterNative.filter(skill => skill.provider === 'progressive-global-skills').length, 0)
  await fsFiber.dispose()
  await bundle.dispose()
  assert.equal(root.tools.get('skill', fresh.agent), undefined)
  assert.ok(root.tools.get('skill', standard.agent))
  await old.dispose()
  await fresh.dispose()
  await standard.dispose()
  await preset.dispose()
  console.log('PASS global allowlist, first-step catalog, native exclusions, slash invocation, and unload')
} finally {
  await root.fiber.dispose()
  await rm(home, { recursive: true, force: true })
}
