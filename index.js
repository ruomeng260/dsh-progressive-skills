import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { buildIndex } from './lib/index.js'
import { registerGlobalSkills } from './lib/global-skills.js'
import { registerToolSearch } from './lib/tool-search.js'
import {
  renderToc, selectSections, splitSections, stripFrontmatter,
} from './lib/sections.js'
import { listResources, localBaseOf, readResource } from './lib/resources.js'

/**
 * 等价于 dsh-skill 的 isModelInvocable：调用策略缺省视为允许。
 * @param {{invocation?: {modelInvocable?: boolean}}} skill skill 摘要。
 * @returns {boolean} 模型能否调用。
 */
function isModelInvocable(skill) {
  return skill?.invocation?.modelInvocable !== false
}

export const name = 'progressive-skills'

export const inject = ['agents', 'tools', 'skills', 'workingDirectory', 'dshHomePath']

/**
 * 配置。
 * @typedef {object} Config
 * @property {boolean} skillTools 注册 skill_search / skill_load / skill_resource。
 * @property {boolean} toolSearch 注册 tool_search 并把分组工具改为按需激活。
 * @property {string[]} globalSkills 所有预设可发现的用户 skill。
 * @property {number} globalCatalogDescriptionMaxLength 仅用于没有原生 skill 工具的预设。
 * @property {Array<{name: string, tools?: string[], prefixes?: string[], hint?: string}>} groups 工具分组。
 * @property {number} searchResults 单次检索返回条数上限。
 */
export const Config = z.object({
  skillTools: z.boolean().default(true),
  toolSearch: z.boolean().default(true),
  globalSkills: z.array(z.string().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).default([]),
  globalCatalogDescriptionMaxLength: z.natural().min(3).default(140),
  searchResults: z.natural().min(1).max(20).default(8),
  groups: z.array(z.object({
    name: z.string().min(1).required(),
    hint: z.string().default(''),
    tools: z.array(z.string().min(1)).default([]),
    prefixes: z.array(z.string().min(1)).default([]),
  })).default([]),
})

/** 渲染为纯文本内容块。 */
const text = value => [{ type: 'text', text: String(value) }]

export async function apply(ctx, settings) {
  if (settings.globalSkills.length > 0) {
    await registerGlobalSkills(ctx, settings.globalSkills, settings.globalCatalogDescriptionMaxLength)
  }
  if (settings.toolSearch && settings.groups.length > 0) {
    registerToolSearch(ctx, settings.groups, settings.searchResults)
  }
  if (settings.skillTools) registerSkillTools(ctx, settings)
}

/**
 * 注册 skill 三层工具：检索、加载（可只取一节）、资源列举与代读。
 * @param {import('@deepseek-ai/cordis').Context} ctx 上下文。
 * @param {Config} settings 已合并的配置。
 */
function registerSkillTools(ctx, settings) {
  const SKILL_HELPER_TOOLS = ['skill_search', 'skill_load', 'skill_resource']
  const agentRestrictions = new Map()
  const skillTool = exec => {
    const tool = exec.agent === undefined
      ? ctx.tools.getRegistration('skill')
      : ctx.tools.getRegistration('skill', exec.agent)
    if (tool === undefined) throw new Error('The native skill tool must be available in this agent.')
    return tool
  }
  const loadSkill = (name, exec) => skillTool(exec).execute({ name }, exec)

  function syncAgentRestriction(agent) {
    const hasSkill = ctx.tools.getRegistration('skill', agent) !== undefined
    const previous = agentRestrictions.get(agent)
    if (hasSkill) {
      if (previous !== undefined) {
        agentRestrictions.delete(agent)
        previous()
      }
      return
    }
    if (previous === undefined) {
      agentRestrictions.set(agent, agent.ctx.tools.restrict({ deny: SKILL_HELPER_TOOLS }))
    }
  }

  function syncAllAgents() {
    for (const agent of ctx.agents.list()) syncAgentRestriction(agent)
  }

  ctx.tools.register(defineTool({
    name: 'skill_search',
    description: [
      'Search the skill catalog by capability and return the full description of each match.',
      'Use it when the short catalog lines do not tell you which skill applies.',
      'Load a new skill using the native skill tool with the exact name.',
    ].join(' '),
    parameters: {
      query: { type: 'string', required: true, description: 'The task or capability, in natural language.' },
      limit: { type: 'number', description: 'Maximum matches; defaults to 8.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string' },
          total: { type: 'number' },
          matches: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string' },
                score: { type: 'number' },
                description: { type: 'string' },
                whenToUse: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => text(renderSkillSearchResult(value)),
    },
    async execute(args, exec) {
      skillTool(exec)
      const { agent, signal } = exec
      const published = publishedSkillNames(agent.session)
      const cwd = await ctx.workingDirectory.ensure(agent, signal)
      const skills = (await ctx.skills.list({ cwd, signal, scope: agent }))
        .filter(skill => published.has(skill.name) && isModelInvocable(skill))
      const index = buildIndex(skills.map(skill => ({
        name: skill.name,
        description: skill.description,
        whenToUse: skill.whenToUse,
      })))
      const limit = clampInt(args.limit, 1, 20, settings.searchResults)
      const hits = index.search(String(args.query ?? ''), limit)
      return {
        query: String(args.query ?? ''),
        total: skills.length,
        matches: hits.map(hit => ({
          name: hit.entry.name,
          score: Number(hit.score.toFixed(3)),
          description: hit.entry.description,
          ...hit.entry.whenToUse === undefined ? {} : { whenToUse: hit.entry.whenToUse },
        })),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'skill_load',
    description: [
      'Load a skill. Omit section for the whole instruction body;',
      'Use section "*" for the table of contents, or load a section by title or index.',
      'Load the full instructions first when starting a skill or when the user requests it.',
      'Use section loading for focused follow-up reads.',
    ].join(' '),
    parameters: {
      name: { type: 'string', required: true, description: 'Exact skill name from the catalog.' },
      section: {
        type: 'string',
        description: 'Section title, unique substring, or 1-based index. Use "*" for the table of contents.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          mode: { type: 'string' },
          content: { type: 'string' },
          toc: { type: 'array', items: { type: 'string' } },
          resourceBase: { type: 'string' },
        },
      },
      render: (_args, value) => text(renderSkillLoadResult(value)),
    },
    async execute(args, exec) {
      const skill = await loadSkill(args.name, exec)
      const base = localBaseOf(skill.resourceBase)
      const { body } = stripFrontmatter(skill.content)
      const split = splitSections(body)

      if (args.section === undefined) {
        return {
          name: skill.name,
          mode: 'full',
          content: body.trim(),
          ...base === undefined ? {} : { resourceBase: base },
        }
      }

      const selector = String(args.section).trim()
      if (selector === '*' || selector === '') {
        return {
          name: skill.name,
          mode: 'toc',
          content: '',
          toc: renderToc(split),
          ...base === undefined ? {} : { resourceBase: base },
        }
      }

      const picked = selectSections(split, selector)
      if (picked.error !== undefined) {
        throw new Error(`${picked.error}\nAvailable sections:\n${picked.candidates.join('\n')}`)
      }
      return {
        name: skill.name,
        mode: 'section',
        content: picked.matched.map(s => s.body).join('\n\n'),
        toc: picked.matched.map(s => s.title),
        ...base === undefined ? {} : { resourceBase: base },
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'skill_resource',
    description: [
      'List or read a file bundled with a skill (references, scripts, assets).',
      'Pass "." as file to list the skill root. Paths are confined to the skill directory.',
    ].join(' '),
    parameters: {
      name: { type: 'string', required: true, description: 'Exact skill name.' },
      file: { type: 'string', required: true, description: 'Path relative to the skill directory, or "." to list.' },
      maxBytes: { type: 'number', description: 'Truncate beyond this many bytes; defaults to 49152.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          mode: { type: 'string' },
          entries: { type: 'array', items: { type: 'string' } },
          content: { type: 'string' },
          bytes: { type: 'number' },
          truncated: { type: 'boolean' },
          path: { type: 'string' },
        },
      },
      render: (_args, value) => text(renderResourceResult(value)),
    },
    timeoutMs: 30_000,
    async execute(args, exec) {
      const skill = await loadSkill(args.name, exec)
      const base = localBaseOf(skill.resourceBase)
      if (base === undefined) {
        throw new Error(`skill "${args.name}" has no local resource directory; its resources are provider-managed`)
      }
      const target = String(args.file ?? '.')
      if (target === '.' || target === '' || target.endsWith('/')) {
        const entries = await listResources(base, target === '.' ? '.' : target.replace(/\/$/, ''))
        return { name: skill.name, mode: 'list', entries, content: '', bytes: 0, truncated: false, path: target }
      }
      const maxBytes = clampInt(args.maxBytes, 1024, 512 * 1024, 48 * 1024)
      const read = await readResource(base, target, maxBytes)
      return {
        name: skill.name,
        mode: 'read',
        entries: [],
        content: read.text,
        bytes: read.bytes,
        truncated: read.truncated,
        path: read.path,
      }
    },
  }))

  syncAllAgents()
  ctx.on('tools/change', syncAllAgents)
  ctx.on('agent/created', ({ agent }) => { syncAgentRestriction(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    const release = agentRestrictions.get(agent)
    agentRestrictions.delete(agent)
    release?.()
  })
  ctx.effect(() => () => {
    const releases = [...agentRestrictions.values()]
    agentRestrictions.clear()
    for (const release of releases) release?.()
  }, 'release progressive skill-helper restrictions')
}

/** Read the catalog the native skill tool published for the current model step. */
function publishedSkillNames(session) {
  for (const seq of session.surface.nodes.toReversed()) {
    const event = session.eventAt(seq)
    if (event.type === 'user/message' && event.data.source.kind === 'skill-catalog'
      && Array.isArray(event.data.source.entries)) {
      return new Set(event.data.source.entries.map(({ name }) => name))
    }
  }
  return new Set()
}

/** 把数字夹到区间内，非法值回落默认。 */
function clampInt(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.round(value)))
}

/** 渲染 skill_search 结果。 */
function renderSkillSearchResult(value) {
  if (value.matches.length === 0) {
    return `No skill matched "${value.query}" among ${value.total} available.`
  }
  const lines = [`${value.matches.length} of ${value.total} skill(s) matched "${value.query}":`]
  for (const match of value.matches) {
    lines.push('')
    lines.push(`## ${match.name}  (score ${match.score})`)
    lines.push(match.description)
    if (match.whenToUse !== undefined) lines.push(`When to use: ${match.whenToUse}`)
  }
  return lines.join('\n')
}

/** 渲染 skill_load 结果。 */
function renderSkillLoadResult(value) {
  const head = value.mode === 'toc'
    ? `Sections of skill "${value.name}" (pass section to load one):`
    : `Skill "${value.name}"${value.mode === 'section' ? ` — section: ${value.toc.join(' > ')}` : ''}`
  const parts = [head]
  if (value.mode === 'toc') parts.push(value.toc.join('\n'))
  else parts.push(value.content)
  if (value.resourceBase !== undefined && value.mode !== 'toc') {
    parts.push(`\nBundled resources: ${value.resourceBase} (use skill_resource to list or read)`)
  }
  return parts.join('\n')
}

/** 渲染 skill_resource 结果。 */
function renderResourceResult(value) {
  if (value.mode === 'list') {
    if (value.entries.length === 0) return `"${value.path}" is empty.`
    return `Entries under "${value.path}":\n${value.entries.map(e => `  ${e}`).join('\n')}`
  }
  const note = value.truncated
    ? `\n\n[truncated at ${value.bytes} bytes total; raise maxBytes or read the rest with a shell tool]`
    : ''
  return `File "${value.path}" (${value.bytes} bytes):\n\n${value.content}${note}`
}
