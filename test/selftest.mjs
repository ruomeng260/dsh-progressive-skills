// 沙箱自测：验证插件「真的生效」，而不是「文件里有这段字」。
//
// 分层：
//   1. 纯函数层  tokenize / buildIndex / splitSections / selectSections / resources
//   2. 插件层    apply() 在桩 ctx 上真跑，断言工具被注册、真能执行、真能切片
//
// 用运行时的 Electron-as-node 执行，保证与宿主同一套模块解析。
import { host as r } from './host.mjs'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const { Context } = r('@deepseek-ai/cordis')

const PLUGIN = '../index.js'
const lib = async (name) => import(`../lib/${name}.js`)

let pass = 0
let fail = 0
const failures = []

function check(label, condition, detail) {
  if (condition) { pass += 1; console.log(`PASS  ${label}`) }
  else {
    fail += 1
    failures.push(`${label}${detail === undefined ? '' : ` :: ${detail}`}`)
    console.log(`FAIL  ${label}${detail === undefined ? '' : `  (${detail})`}`)
  }
}

// ─────────────────────────── 1. 纯函数层 ───────────────────────────
const { tokenize } = await lib('tokenize')
const { buildIndex } = await lib('index')
const { splitSections, stripFrontmatter, selectSections, renderToc } = await lib('sections')
const { listResources, readResource } = await lib('resources')

console.log('\n=== 1. tokenize ===')
check('英文分词含连字符词', tokenize('docx-ops and PDF').includes('docx-ops'))
check('停用词被剔除', !tokenize('the docx and the pdf').includes('the'))
check('中文出双字词', tokenize('熔断与脱壳').includes('熔断') && tokenize('熔断与脱壳').includes('脱壳'))
check('中文出单字', tokenize('表格').includes('表'))
check('非字符串不抛错', Array.isArray(tokenize(undefined)) && tokenize(undefined).length === 0)

console.log('\n=== 2. buildIndex 检索 ===')
// 用本机真实 skill 名字和描述片段做索引，检索真实路由词
const catalog = [
  { name: 'reverse-engineering', description: 'Reverse engineer compiled software; decompile, disassemble, unpack. 逆向、脱壳、反编译。' },
  { name: 'docx-ops', description: '本机 Word/PDF 通道唯一执行入口：docx 转 pdf、pdf 转图、抽文本、合并拆分。' },
  { name: 'move-not-delete', description: '删除操作纪律：一切删掉、清理、移除、卸载残留一律改用移动，禁止 rm、Remove-Item。' },
  { name: 'xdpool-parallel-boost', description: '并发、并行、多开几个代理、加速、太慢。maxActiveSubagents 调参。' },
  { name: 'screenshot-offload', description: '批量截图、报告配图、截图吃 token。grab.mjs。' },
]
const index = buildIndex(catalog)

const q1 = index.search('脱壳', 3)
check('中文查询「脱壳」首位命中 reverse-engineering', q1[0]?.entry.name === 'reverse-engineering', JSON.stringify(q1.map(h => h.entry.name)))

const q2 = index.search('docx 转 pdf', 3)
check('「docx 转 pdf」命中 docx-ops', q2[0]?.entry.name === 'docx-ops', JSON.stringify(q2.map(h => h.entry.name)))

const q3 = index.search('我要删掉这个临时文件', 3)
check('「删掉临时文件」命中 move-not-delete', q3[0]?.entry.name === 'move-not-delete', JSON.stringify(q3.map(h => h.entry.name)))

const q4 = index.search('move-not-delete', 3)
check('精确点名额外加权', q4[0]?.entry.name === 'move-not-delete' && q4[0].score > 8, JSON.stringify(q4.map(h => [h.entry.name, h.score.toFixed(2)])))

const q5 = index.search('并发太慢', 3)
check('「并发太慢」命中 xdpool-parallel-boost', q5[0]?.entry.name === 'xdpool-parallel-boost', JSON.stringify(q5.map(h => h.entry.name)))

const q6 = index.search('zzzz不存在的词qqqq', 3)
check('无关查询返回空而非乱命中', q6.length === 0, JSON.stringify(q6.map(h => h.entry.name)))

check('limit 生效', index.search('docx', 2).length <= 2)

console.log('\n=== 3. splitSections ===')
const md = [
  '# 标题一',
  '引言文本。',
  '',
  '## 子节 A',
  '```bash',
  '# 这行是代码注释，不是标题',
  'echo hi',
  '```',
  '子节 A 的正文。',
  '',
  '### 孙节 A1',
  '更深一层。',
  '',
  '## 子节 B',
  'B 的正文。',
].join('\n')

const split = splitSections(md)
check('代码块里的 # 不被当标题', split.sections.length === 4, `实际 ${split.sections.length} 节: ${split.sections.map(s => s.title).join(' | ')}`)
check('前置正文被单独提取', split.preamble === '', `preamble=${JSON.stringify(split.preamble)}`)
check('层级深度正确', split.sections.map(s => s.depth).join(',') === '1,2,3,2', split.sections.map(s => s.depth).join(','))

const selA = selectSections(split, '子节 A')
check('选父节带出全部子节', selA.matched?.length === 2 && selA.matched[1].title === '孙节 A1', JSON.stringify(selA.matched?.map(s => s.title)))

const selIdx = selectSections(split, '4')
check('按序号选中', selIdx.matched?.[0]?.title === '子节 B', JSON.stringify(selIdx.matched?.map(s => s.title)))

const selMiss = selectSections(split, '不存在的节')
check('未命中给出候选清单', typeof selMiss.error === 'string' && selMiss.candidates.length === 4)

const amb = splitSections('# A\n### x\n# A2\n## A\n## A\n')
const ambHit = selectSections(amb, 'A')
check('歧义匹配被拒绝而不是瞎选', typeof ambHit.error === 'string' && /ambiguous/.test(ambHit.error), JSON.stringify(ambHit.error))

const noHead = splitSections('只有一段正文，没有标题。')
const noHeadSel = selectSections(noHead, '任意')
check('无标题文档给出明确错误', typeof noHeadSel.error === 'string')

const fm = stripFrontmatter('---\nname: x\ndescription: y\n---\n# 正文\n内容')
check('frontmatter 被剥离', fm.body.startsWith('# 正文') && fm.frontmatter.includes('name: x'), JSON.stringify(fm.body.slice(0, 20)))

check('toc 渲染带层级缩进', renderToc(split)[1].startsWith('  2.'), renderToc(split)[1])

// ─────────────────────────── 4. resources 边界 ───────────────────────────
console.log('\n=== 4. resources ===')
const root = await mkdtemp(path.join(tmpdir(), 'dsh-ps-'))
const skillDir = path.join(root, 'demo')
await mkdir(path.join(skillDir, 'references'), { recursive: true })
await mkdir(path.join(skillDir, 'node_modules'), { recursive: true })
await writeFile(path.join(skillDir, 'references', 'A.md'), '# 参考资料\n内容行\n')
await writeFile(path.join(skillDir, 'big.txt'), 'x'.repeat(60_000))
await writeFile(path.join(root, 'secret.txt'), 'TOP-SECRET-OUTSIDE')

const listed = await listResources(skillDir, '.')
check('列举含 references/', listed.includes('references/'), JSON.stringify(listed))
check('列举跳过 node_modules', !listed.includes('node_modules/'), JSON.stringify(listed))

const read = await readResource(skillDir, 'references/A.md')
check('读取内容正确', read.text.includes('参考资料') && read.path === 'references/A.md')

const big = await readResource(skillDir, 'big.txt', 2048)
check('超限被截断并标记', big.truncated === true && big.text.length === 2048 && big.bytes === 60000, `len=${big.text.length} bytes=${big.bytes}`)

let escaped = null
try { await readResource(skillDir, '../secret.txt') } catch (e) { escaped = e }
check('目录穿越被拒绝', escaped?.code === 'RESOURCE_ESCAPE', escaped?.code ?? '未抛错')

let missing = null
try { await readResource(skillDir, 'nope.md') } catch (e) { missing = e }
check('不存在的资源给出明确错误', missing?.code === 'RESOURCE_NOT_FOUND', missing?.code ?? '未抛错')

// 符号链接穿越：Windows 上普通用户建不了 symlink，改用 junction（目录联接）+ 父级相对路径
// 两种方式都试图越界。建不出来的环境跳过该断言并明说，不伪装成通过。
let linked = null
let linkSkipped = false
try {
  const outside = path.join(root, 'outside-dir')
  await mkdir(outside, { recursive: true })
  await writeFile(path.join(outside, 'secret2.txt'), 'SECRET2')
  await symlink(outside, path.join(skillDir, 'jump'), 'junction')
} catch {
  linkSkipped = true
}
if (linkSkipped) {
  console.log('SKIP  符号链接穿越（当前环境不允许创建 junction）')
} else {
  try { await readResource(skillDir, 'jump/secret2.txt') } catch (e) { linked = e }
  check('符号链接穿越被拒绝', linked?.code === 'RESOURCE_ESCAPE', linked?.code ?? '链接未被拒')
}

await rm(root, { recursive: true, force: true })

// ─────────────────────────── 5. 插件层真跑 ───────────────────────────
console.log('\n=== 5. apply() 真执行 ===')
const ctx = new Context()
ctx.systemPrompt = { tools() {} }
ctx.agents = { list: () => [] }
new (r('@deepseek-ai/dsh-tools').default)(ctx, {})

// 桩 skills 服务：真实 skill 内容由这里提供
const SKILL_BODY = [
  '---',
  'name: demo-skill',
  'description: 演示用 skill',
  '---',
  '',
  '# 总则',
  '总则正文。',
  '',
  '## 步骤一',
  '第一步内容。',
  '',
  '## 步骤二',
  '第二步内容。',
  '',
  '### 步骤二细节',
  '细节内容。',
].join('\n')

ctx.skills = {
  async list() {
    return [
      { name: 'demo-skill', description: '演示用 skill，含步骤与细节', whenToUse: '自测时', invocation: { modelInvocable: true, userInvocable: true }, source: 'user-dsh', provider: 'stub', resourceBase: { kind: 'opaque', description: 'stub' } },
      { name: 'other-skill', description: '另一个 skill，讲 docx 转 pdf', invocation: { modelInvocable: true, userInvocable: true }, source: 'user-dsh', provider: 'stub' },
      { name: 'hidden-skill', description: '模型不可调用', invocation: { modelInvocable: false, userInvocable: true }, source: 'user-dsh', provider: 'stub' },
      { name: 'excluded-skill', description: '模型不可调用，讲 docx 转 pdf', source: 'user-dsh', provider: 'stub' },
    ]
  },
  async get(name) {
    if (name !== 'demo-skill') return undefined
    return { name: 'demo-skill', description: '演示用 skill', content: SKILL_BODY, invocation: { modelInvocable: true, userInvocolble: true }, provider: 'stub', source: 'user-dsh' }
  },
}
ctx.workingDirectory = { async ensure() { return tmpdir() }, host() { return undefined } }

const mod = await import(PLUGIN)
const nativeSkill = r('@deepseek-ai/dsh-tool-skill')
nativeSkill.apply(ctx, { excludedSkills: ['excluded-skill'] })
await mod.apply(ctx, mod.Config({
  toolSearch: false,
}))

const names = [...ctx.tools.visible(undefined).keys()].sort()
check('注册了 skill_search', names.includes('skill_search'), JSON.stringify(names))
check('注册了 skill_load', names.includes('skill_load'), JSON.stringify(names))
check('注册了 skill_resource', names.includes('skill_resource'), JSON.stringify(names))

const get = (n) => ctx.tools.getRegistration(n, undefined)
const agent = {
  session: {
    surface: { nodes: [0] },
    eventAt: () => ({ type: 'user/message', data: { source: {
      kind: 'skill-catalog',
      entries: [{ name: 'demo-skill' }, { name: 'other-skill' }],
    } } }),
  },
}
const call = (n, args) => get(n).execute(args, { agent, signal: new AbortController().signal })

// skill_search 真执行
const sr = await call('skill_search', { query: 'docx 转 pdf', limit: 5 })
check('skill_search 命中 other-skill', sr.matches[0]?.name === 'other-skill', JSON.stringify(sr.matches.map(m => m.name)))
check('skill_search 排除模型不可调用项', !sr.matches.some(m => m.name === 'hidden-skill'), JSON.stringify(sr.matches.map(m => m.name)))
check('skill_search 遵守原生目录排除项', !sr.matches.some(m => m.name === 'excluded-skill'))
check('skill_search 返回完整描述而非截断', sr.matches[0]?.description.includes('docx 转 pdf'))

// skill_load 整篇
const full = await call('skill_load', { name: 'demo-skill' })
check('skill_load 整篇不含 frontmatter', full.mode === 'full' && !full.content.includes('name: demo-skill') && full.content.startsWith('# 总则'), full.content.slice(0, 30))

// skill_load 目录
const toc = await call('skill_load', { name: 'demo-skill', section: '*' })
check('skill_load 目录模式列出全部标题', toc.mode === 'toc' && toc.toc.length === 4, JSON.stringify(toc.toc))

// skill_load 单节
const one = await call('skill_load', { name: 'demo-skill', section: '步骤二' })
check('单节模式带出子节', one.mode === 'section' && one.toc.length === 2 && one.content.includes('第二步内容') && one.content.includes('细节内容'), JSON.stringify(one.toc))

const oneIdx = await call('skill_load', { name: 'demo-skill', section: '2' })
check('按序号取节', oneIdx.toc[0] === '步骤一', JSON.stringify(oneIdx.toc))

let badSection = null
try { await call('skill_load', { name: 'demo-skill', section: '不存在' }) } catch (e) { badSection = e }
check('未知章节报错并给候选', badSection !== null && /Available sections/.test(badSection.message))

let badName = null
try { await call('skill_load', { name: '../etc/passwd' }) } catch (e) { badName = e }
check('非法 skill 名被拒', badName !== null && badName.name === 'ToolArgsError', badName?.message)

let notInvocable = null
try { await call('skill_load', { name: 'hidden-skill' }) } catch (e) { notInvocable = e }
check('模型不可调用的 skill 被拒', notInvocable !== null && /not available for model invocation/.test(notInvocable.message))

let excluded = null
try { await call('skill_resource', { name: 'excluded-skill', file: '.' }) } catch (error) { excluded = error }
check('资源读取遵守原生排除项', excluded?.code === 'SKILL_NOT_FOUND', excluded?.message)

// 非本地资源锚：skill_resource 必须拒绝而不是瞎猜路径
let opaque = null
try { await call('skill_resource', { name: 'demo-skill', file: '.' }) } catch (e) { opaque = e }
check('非本地资源锚被明确拒绝', opaque !== null && /no local resource directory/.test(opaque.message))

// 渲染层：确认模型真的会看到有内容的文本
const rendered = get('skill_load').output.render({ name: 'demo-skill', section: '*' }, toc)
check('skill_load 渲染出真实文本', rendered[0].type === 'text' && rendered[0].text.includes('Sections of skill'), rendered[0].text.slice(0, 60))

// 渲染检查用一条明确命中的查询，确认模型真能读到完整描述正文
const srDemo = await call('skill_search', { query: '演示用 skill 步骤', limit: 3 })
const renderedSr = get('skill_search').output.render({ query: 'x' }, srDemo)
check('skill_search 渲染含完整描述正文', renderedSr[0].text.includes('演示用 skill') && renderedSr[0].text.includes('When to use:'), renderedSr[0].text.slice(0, 120))

console.log('\n────────────────────────────')
console.log(`通过 ${pass}  失败 ${fail}`)
if (fail > 0) {
  console.log('\n失败项：')
  for (const f of failures) console.log('  - ' + f)
  process.exitCode = 1
}
