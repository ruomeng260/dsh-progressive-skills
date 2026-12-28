import { createScope, scopeChainOf } from '@deepseek-ai/dsh-scope'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import * as nativeSkill from '@deepseek-ai/dsh-tool-skill'

export async function registerGlobalSkills(ctx, names, catalogDescriptionMaxLength) {
  const selected = new Set(names)
  let filesystem
  ctx.skills.registerProvider(control => {
    filesystem = new FileSystemSkillProvider(ctx, control, {
      providerName: 'progressive-global-skills',
      includeDefaultRoots: false,
      customSkillDirs: [ctx.dshHomePath('skills')],
    })
    const keep = candidate => selected.has(candidate.name)
    return {
      name: filesystem.name,
      async list(options) {
        // Any other provider that already scans default roots publishes home/skills.
        // Keep the allowlist fallback only for presets without such a provider.
        const layers = ctx.skills.layers
        if (layers?.global) {
          const stack = options?.scope !== undefined && layers.chainLayers
            ? [layers.global, ...layers.chainLayers(options.scope)]
            : [layers.global]
          for (const layer of stack) {
            for (const { provider } of layer.providers.values()) {
              if (provider.name !== filesystem.name && provider.includeDefaultRoots === true) return []
            }
          }
        }
        const result = await filesystem.list(options)
        return Array.isArray(result) ? result.filter(keep)
          : { candidates: result.candidates.filter(keep), complete: result.complete }
      },
      get: (candidate, options) => filesystem.get(candidate, options),
    }
  })
  ctx.effect(() => () => filesystem.dispose(), 'progressive global skill watcher')

  // Presets without a skill tool get a native loader on their own agent scope.
  // A preset that already provides the tool retains its catalog and invocation policy.
  const agents = new Map()
  function mount(agent) {
    if (agents.has(agent) || ctx.tools.getRegistration('skill') !== undefined
      || scopeChainOf(agent).some(scope => ctx.tools.getRegistration('skill', scope) !== undefined)) return
    const scope = createScope(ctx, agent)
    agents.set(agent, scope)
    return scope.ctx.plugin(nativeSkill, { catalogDescriptionMaxLength }).await()
  }

  ctx.on('agent/created', async ({ agent }) => {
    await mount(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    const scope = agents.get(agent)
    agents.delete(agent)
    return scope?.dispose()
  })
  await Promise.all(ctx.agents.list().map(mount))
}
