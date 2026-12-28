// 运行时验证：dsh-tools 的条件工具 when 是否按 step 翻转，
// 且 deferLoading 是否保留到 schema 投影（= agent-loop 的 tool-addition 通道）。
// 只读，不改任何线上文件。
import { createRequire } from 'node:module'
import path from 'node:path'

const INSTALL = process.env.DSH_INSTALL_DIR
const r = createRequire(path.join(INSTALL, 'package.json'))
const { Context } = r('@deepseek-ai/cordis')
const toolsMod = r('@deepseek-ai/dsh-tools')
const ToolsService = toolsMod.default
const defineTool = toolsMod.defineTool

const ctx = new Context()
// ToolsService 构造时 super(ctx,'tools') 并读 ctx.systemPrompt.tools(...)
try {
  void new ToolsService(ctx, {})
} catch (e) {
  console.log('ToolsService 构造失败：', e.message)
}
console.log('ctx.tools 类型 =', typeof ctx.tools)

if (ctx.tools) {
  const on = new Set()
  ctx.tools.register(defineTool({
    name: 'probe_deferred',
    description: 'probe',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
    deferLoading: true,
    async execute() { return 'ok' },
  }), { when: () => on.has('probe_deferred') })

  ctx.tools.register(defineTool({
    name: 'probe_always',
    description: 'always',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
    async execute() { return 'ok' },
  }))

  const step = async () => {
    const set = await ctx.tools.resolve({ agent: undefined, modelSelection: {}, signal: new AbortController().signal })
    const names = [...set.view(undefined).keys()]
    set.dispose()
    return names
  }

  console.log('STEP1 可见 =', JSON.stringify(await step()))
  console.log('schema 投影 =', JSON.stringify(ctx.tools.schemas(undefined).map(s => ({ n: s.name, d: s.deferLoading ?? null }))))
  on.add('probe_deferred')
  console.log('STEP2 可见 =', JSON.stringify(await step()))
}
