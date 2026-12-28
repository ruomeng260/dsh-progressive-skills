// 验证核心假设：createScope(ctx, agent) 拿到的 scoped ctx 能否 restrict 掉全局工具，
// 且只对该 agent 生效、不影响别的 agent。这是「真省 token」的唯一路径。
import { createRequire } from 'node:module'
import path from 'node:path'

const r = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
const { Context } = r('@deepseek-ai/cordis')
const { defineTool } = r('@deepseek-ai/dsh-tools')
const { createScope } = r('@deepseek-ai/dsh-scope')

const ctx = new Context()
ctx.systemPrompt = { tools() {} }
new (r('@deepseek-ai/dsh-tools').default)(ctx, {})

const mk = (name) => defineTool({
  name,
  description: name,
  parameters: {},
  output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
  async execute() { return 'ok' },
})

for (const n of ['t_always', 'univer_new', 'univer_status', 'mcp__word__get']) {
  ctx.tools.register(mk(n))
}

// 伪造两个 agent 实例，只用来当 scope key
const agentA = { id: 'A' }
const agentB = { id: 'B' }

const scopeA = createScope(ctx, agentA)
const scopeB = createScope(ctx, agentB)

console.log('scopeA 拿到 tools?', typeof scopeA.ctx.tools)
console.log('scopeOf 判定 A =', scopeA.ctx === ctx ? '同 ctx（危险）' : '独立 scoped ctx（正确）')

const names = (agent) => ctx.tools.definitions(agent).map(d => d.name).sort()

console.log('A 初始 =', JSON.stringify(names(agentA)))
console.log('B 初始 =', JSON.stringify(names(agentB)))

let disposeA
try {
  disposeA = scopeA.ctx.tools.restrict({ deny: ['univer_new', 'univer_status', 'mcp__word__get'] })
  console.log('A scope restrict 成功')
} catch (e) {
  console.log('A scope restrict 失败：', e.message)
}

if (disposeA) {
  console.log('A 隐藏后 =', JSON.stringify(names(agentA)))
  console.log('B 应不受影响 =', JSON.stringify(names(agentB)))
  console.log('全局视图 =', JSON.stringify(ctx.tools.definitions(undefined).map(d => d.name).sort()))

  // A 的 schema 投影是否也少了
  console.log('A schemas =', JSON.stringify(ctx.tools.schemas(agentA).map(s => s.name).sort()))

  // 重建更少的 deny（模拟 tool_search 激活一个）
  disposeA()
  console.log('A 恢复 =', JSON.stringify(names(agentA)))
  disposeA = scopeA.ctx.tools.restrict({ deny: ['univer_status', 'mcp__word__get'] })
  console.log('A 只隐藏 2 个 =', JSON.stringify(names(agentA)))
  disposeA()
}

scopeA.dispose(); scopeB.dispose()
