import { defineTool } from '@deepseek-ai/dsh-tools'
import { buildIndex } from './index.js'

export function registerToolSearch(ctx, groups, searchResults) {
  const agents = new Map()
  let catalog = new Map()

  function updateRestriction(state) {
    const deny = [...catalog.keys()].filter(name => !state.active.has(name))
    if (deny.length === state.hidden.length && deny.every((name, i) => name === state.hidden[i])) return
    const previous = state.unrestrict
    // Install the replacement first so other restrictions on this scope remain in force.
    state.unrestrict = deny.length === 0 ? undefined : state.agent.ctx.tools.restrict({ deny })
    state.hidden = deny
    previous?.()
  }

  function refreshCatalog() {
    const next = new Map()
    for (const name of ctx.tools.names().known) {
      if (name === 'tool_search') continue
      const definition = ctx.tools.getRegistration(name)
      if (definition === undefined) continue
      const group = groups.find(group => group.tools.includes(definition.name)
        || group.prefixes.some(prefix => definition.name.startsWith(prefix)))
      if (group !== undefined) next.set(definition.name, { definition, group })
    }
    const previous = catalog
    catalog = next
    if (next.size !== previous.size || [...next.keys()].some(name => !previous.has(name))) {
      for (const state of agents.values()) updateRestriction(state)
    }
  }

  function track(agent) {
    if (agents.has(agent)) return
    // Use the host agent context. A second copy of dsh-scope has a different private scope symbol.
    const state = { agent, active: new Set(), hidden: [], unrestrict: undefined }
    updateRestriction(state)
    agents.set(agent, state)
  }

  refreshCatalog()
  ctx.on('tools/change', refreshCatalog)
  ctx.on('agent/created', ({ agent }) => { track(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    const state = agents.get(agent)
    agents.delete(agent)
    state?.unrestrict?.()
  })
  ctx.effect(() => () => {
    const tracked = [...agents.values()]
    agents.clear()
    for (const state of tracked) state.unrestrict?.()
  }, 'release progressive tool restrictions')
  for (const agent of ctx.agents.list()) track(agent)

  const tool = defineTool({
    name: 'tool_search',
    description: [
      'Find and activate on-demand tools by task, exact tool name or group name.',
      'A task query activates the best matching group. Set activate=false to preview matches.',
      'An exact tool name activates only that tool. Call activated tools from the next step.',
      'Groups: ' + groups.map(({ name, hint }) => hint ? `${name} (${hint})` : name).join(', ') + '.',
    ].join(' '),
    parameters: {
      query: { type: 'string', required: true, description: 'Capability to find, or an exact tool or group name.' },
      activate: { type: 'boolean', description: 'Activate the best match. Set to false to preview results.' },
      group: { type: 'string', description: 'Limit results to this group name.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string' },
          activated: namesSchema,
          unavailable: namesSchema,
          matches: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
            group: { type: 'string' }, hint: { type: 'string' }, score: { type: 'number' },
            tools: namesSchema, alreadyActive: { type: 'boolean' },
          } } },
          hiddenGroups: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
            group: { type: 'string' }, hint: { type: 'string' },
          } } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderResult(value) }],
    },
    async execute({ query, activate = true, group }, { agent }) {
      const state = agents.get(agent)
      if (state === undefined) throw new Error('tool_search requires a live agent')
      const isVisible = name => ctx.tools.getRegistration(name, agent) !== undefined
      const pool = [...catalog.values()].filter(entry => group === undefined || entry.group.name === group)
      const matches = search(pool, query, searchResults)
      const selected = activate && matches.length > 0 ? matches[0].tools.filter(name => !isVisible(name)) : []
      for (const name of selected) state.active.add(name)
      if (selected.length > 0) updateRestriction(state)
      const activated = selected.filter(isVisible)
      const unavailable = selected.filter(name => !isVisible(name))
      for (const name of unavailable) state.active.delete(name)
      if (unavailable.length > 0) updateRestriction(state)

      return {
        query,
        activated,
        unavailable,
        matches: matches.map(match => ({ ...match, alreadyActive: match.tools.every(isVisible) })),
        hiddenGroups: [...new Set([...catalog.values()]
          .filter(entry => state.hidden.includes(entry.definition.name) && !isVisible(entry.definition.name))
          .map(entry => entry.group))]
          .map(({ name, hint }) => ({ group: name, hint })),
      }
    },
  })
  ctx.tools.register(tool)
}

const namesSchema = { type: 'array', items: { type: 'string' } }

function search(pool, query, limit) {
  const exact = query.trim().toLowerCase()
  const exactTool = pool.find(entry => entry.definition.name.toLowerCase() === exact)
  if (exactTool !== undefined) {
    return [{ group: exactTool.group.name, hint: exactTool.group.hint, tools: [exactTool.definition.name], score: 1 }]
  }
  const byGroup = new Map()
  for (const { definition, group } of pool) {
    if (!byGroup.has(group.name)) byGroup.set(group.name, { hint: group.hint, definitions: [] })
    byGroup.get(group.name).definitions.push(definition)
  }
  const exactGroup = [...byGroup.keys()].find(name => name.toLowerCase() === exact)
  if (exactGroup !== undefined) return [match(exactGroup, 1)]
  const index = buildIndex([...byGroup].map(([name, { hint, definitions }]) => ({
    name,
    description: [hint, ...definitions.map(tool => `${tool.name} ${tool.description}`)].join(' '),
  })))
  return index.search(query, limit).map(({ entry, score }) => match(entry.name, Number(score.toFixed(3))))

  function match(name, score) {
    const { hint, definitions } = byGroup.get(name)
    return { group: name, hint, score, tools: definitions.map(tool => tool.name) }
  }
}

function renderResult(value) {
  const lines = []
  if (value.activated.length > 0) {
    lines.push(`Added for your next step: ${value.activated.join(', ')}`)
  }
  if (value.unavailable.length > 0) {
    lines.push(`Unavailable in this agent: ${value.unavailable.join(', ')}`)
  }
  if (value.matches.length === 0) {
    lines.push('No tool group matched. Try a group name or another capability.')
  }
  for (const match of value.matches) {
    lines.push(`- ${match.group} (${match.alreadyActive ? 'active' : 'on demand'}): ${match.tools.join(', ')}`)
  }
  return lines.join('\n')
}
