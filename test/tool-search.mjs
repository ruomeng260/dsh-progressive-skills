import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { host } from './host.mjs'

const plugin = await import('../index.js')

const { Context } = host('@deepseek-ai/cordis')
const { defineTool } = host('@deepseek-ai/dsh-tools')
const { LlmAdapter, createUserMessage } = host('@deepseek-ai/dsh-llm')
const root = new Context()

async function mount(name, config) {
  const fiber = root.plugin(host(`@deepseek-ai/${name}`).default, config)
  await fiber.inertia
  return fiber
}

await mount('dsh-session-data-persisted')
await mount('dsh-session-store')
await mount('dsh-session-projection')
await mount('dsh-agent')
await mount('dsh-llm')
await mount('dsh-system-prompt', {})
await mount('dsh-tools', {})
const native = host('@deepseek-ai/dsh-tool-registry-native')
root.plugin(native, {})
const sessionDir = await mkdtemp(join(tmpdir(), 'dsh-tool-search-'))
const persistence = root.plugin(host('@deepseek-ai/dsh-session-persistence-jsonl'), { root: sessionDir })
await persistence.await()
const loop = await mount('dsh-agent-loop', {})

const selection = { provider: 'local-fixture', model: 'fixture' }
const requests = []
const calls = []

function register(name, description = name) {
  return root.tools.register(defineTool({
    name, description, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      calls.push(name)
      return 'ok'
    },
  }))
}

register('always_on')
register('demo_read', 'Read an existing Word document')
register('demo_write', 'Write a Word document')
register('board_list', 'List task board items')
register('univer_inspect', 'Inspect a Univer workbook')
register('stm32_build', 'Build an STM32 firmware project')
register('esp32_flash', 'Flash ESP32 firmware')
register('firmware_debug_run', 'Run firmware debug snapshot')
register('task_board_list', 'List task board cards')
register('mcp__word__get_document_text', 'Read Word document via MCP')
register('mcp__powerpoint__get_slide_info', 'Inspect PowerPoint slide via MCP')

const config = {
  skillTools: false,
  groups: [
    { name: 'documents', hint: '读取及编辑 Word 文档', prefixes: ['demo_'] },
    { name: 'board', hint: '查询看板任务', tools: ['board_list', 'board_absent'] },
    { name: 'univer-office', hint: '读写 Univer 文档表格', prefixes: ['univer_'] },
    { name: 'firmware', hint: 'STM32 与 ESP32 固件开发', prefixes: ['stm32_', 'esp32_', 'firmware_'] },
    { name: 'task-board', hint: '任务看板管理', prefixes: ['task_board_'] },
    { name: 'office-mcp', hint: '本地 Word / PowerPoint MCP', prefixes: ['mcp__powerpoint__', 'mcp__pptcom__', 'mcp__pptnet__', 'mcp__word__'] },
  ],
}

const agentB = await root.agents.create({ sessionId: 'before-plugin', agentOptions: selection })
const fiber = root.plugin({ apply: plugin.apply, Config: plugin.Config, inject: ['agents', 'tools'] }, config)
await fiber.inertia
const agentA = await root.agents.create({ sessionId: 'after-plugin', agentOptions: selection })
const schemas = (agent) => root.tools.getAll(agent).map(tool => tool.name).sort()
assert.deepEqual(schemas(agentA.agent), ['always_on', 'tool_search'])
assert.deepEqual(schemas(agentB.agent), ['always_on', 'tool_search'])
assert.deepEqual(schemas(), [
  'always_on', 'board_list', 'demo_read', 'demo_write',
  'esp32_flash', 'firmware_debug_run', 'mcp__powerpoint__get_slide_info', 'mcp__word__get_document_text',
  'stm32_build', 'task_board_list', 'tool_search', 'univer_inspect',
])

const search = root.tools.get('tool_search')
const execute = (agent, args) => search.execute(args, { agent, signal: AbortSignal.timeout(2000) })
await assert.rejects(execute(undefined, { query: 'demo_read' }), /requires a live agent/)
const preview = await execute(agentB.agent, { query: '读取 Word 文档', activate: false })
assert.equal(preview.matches[0].group, 'documents')
assert.equal(preview.matches[0].alreadyActive, false)
assert.deepEqual(preview.activated, [])
assert.match(search.output.render({}, preview)[0].text, /on demand/)
assert.deepEqual((await execute(agentB.agent, { query: 'STM32 固件', activate: false })).matches[0].group, 'firmware')
assert.deepEqual((await execute(agentB.agent, { query: 'Univer', activate: false })).matches[0].group, 'univer-office')
assert.deepEqual((await execute(agentB.agent, { query: 'task_board_list', activate: false })).matches[0].group, 'task-board')
assert.deepEqual((await execute(agentB.agent, { query: 'PowerPoint MCP', activate: false })).matches[0].group, 'office-mcp')
assert.deepEqual((await execute(agentB.agent, { query: 'zzzzzz' })).matches, [])
assert.deepEqual((await execute(agentB.agent, { query: 'board' })).activated, ['board_list'])
assert.deepEqual((await execute(agentB.agent, { query: 'board' })).activated, [])

root.llm.registerAdapter(['local-fixture'], new class extends LlmAdapter {
  async *stream(request) {
    requests.push(request)
    if (requests.length === 1) {
      // A second call in this batch must still be rejected after tool_search.
      yield { type: 'tool-call-delta', index: 0, id: 'search', name: 'tool_search', argumentsDelta: '{"query":"demo_read"}' }
      yield { type: 'tool-call-delta', index: 1, id: 'early', name: 'demo_read', argumentsDelta: '{}' }
    } else if (requests.length === 2) {
      yield { type: 'tool-call-delta', index: 0, id: 'read', name: 'demo_read', argumentsDelta: '{}' }
    } else {
      yield { type: 'text-delta', index: 0, text: 'done' }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}())

const idle = Promise.withResolvers()
const removeStatus = root.on('agent/status', ({ agent, status }) => {
  if (agent === agentA.agent && status === 'idle') idle.resolve()
})
const removeErrors = root.on('agent/error', ({ agent, error }) => {
  if (agent === agentA.agent) idle.reject(error)
})
agentA.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Read a document' }], source: { kind: 'user' } }))
const timeout = setTimeout(() => idle.reject(new Error('Timed out waiting for the local model fixture')), 5000)
try {
  await idle.promise
} finally {
  clearTimeout(timeout)
  removeStatus()
  removeErrors()
}
assert.equal(requests.length, 3)
const requestNames = request => request.tools.map(tool => tool.name).sort()
assert.deepEqual(requestNames(requests[0]), ['always_on', 'tool_search'])
assert.deepEqual(requestNames(requests[1]), ['always_on', 'demo_read', 'tool_search'])
assert.deepEqual(calls, ['demo_read'])
assert.ok(agentA.agent.session.snapshotEvents().some(event => event.type === 'developer/message'
  && event.data.message.content.some(block => block.type === 'tool-addition' && block.toolName === 'demo_read')))
assert.deepEqual(schemas(agentB.agent), ['always_on', 'board_list', 'tool_search'])
console.log('PASS real AgentLoop requests, frozen batch admission, execution, and agent isolation')

const removeLate = register('demo_late')
assert.ok(!schemas(agentA.agent).includes('demo_late'))
assert.ok(schemas().includes('demo_late'))
assert.deepEqual((await execute(agentA.agent, { query: 'demo_late' })).activated, ['demo_late'])
removeLate()
assert.ok(!schemas(agentA.agent).includes('demo_late'))
assert.deepEqual((await execute(agentA.agent, { query: 'demo_late', group: 'board' })).matches, [])

const extra = agentA.agent.ctx.tools.restrict({ deny: ['demo_write'] })
const blocked = await execute(agentA.agent, { query: 'demo_write' })
assert.deepEqual(blocked.activated, [])
assert.deepEqual(blocked.unavailable, ['demo_write'])
assert.ok(!schemas(agentA.agent).includes('demo_write'))
extra()
assert.ok(!schemas(agentA.agent).includes('demo_write'))
console.log('PASS dynamic registration, exact activation, preview, idempotence, and independent restrictions')

const previous = agentA.agent
await agentA.dispose()
assert.ok(schemas(previous).includes('demo_write'))
await assert.rejects(execute(previous, { query: 'demo_read' }), /requires a live agent/)
const replacement = await root.agents.resume({ resumeSessionId: 'after-plugin', agentOptions: selection })
assert.deepEqual(schemas(replacement.agent), ['always_on', 'tool_search'])
assert.deepEqual((await execute(replacement.agent, { query: 'demo_read' })).activated, ['demo_read'])
await fiber.dispose()
assert.deepEqual(schemas(replacement.agent), [
  'always_on', 'board_list', 'demo_read', 'demo_write',
  'esp32_flash', 'firmware_debug_run', 'mcp__powerpoint__get_slide_info', 'mcp__word__get_document_text',
  'stm32_build', 'task_board_list', 'univer_inspect',
])
assert.deepEqual(schemas(agentB.agent), schemas(replacement.agent))
await replacement.dispose()
await agentB.dispose()
await loop.dispose()
await persistence.dispose()
await root.fiber.dispose()
await rm(sessionDir, { recursive: true })
console.log('PASS disposal, JSONL resume, reactivation, and plugin unload')
