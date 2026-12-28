import { createRequire, registerHooks } from 'node:module'
import path from 'node:path'

if (!process.env.DSH_INSTALL_DIR) throw new Error('Set DSH_INSTALL_DIR to the DSH application directory (or app.asar).')

export const host = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
const sourceRoot = new URL('../', import.meta.url).href

// Electron's CommonJS loader understands ASAR. Bridge only the host imports
// made by the source checkout, where the production profile resolver is absent.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const exports = {
      '@deepseek-ai/dsh-scope': ['createScope', 'scopeChainOf'],
      '@deepseek-ai/dsh-skill-filesystem': ['FileSystemSkillProvider'],
      '@deepseek-ai/dsh-tool-skill': ['apply', 'Config', 'inject', 'name'],
      '@deepseek-ai/dsh-tools': ['defineTool'],
      '@deepseek-ai/schemastery': ['default'],
    }[specifier]
    if (exports === undefined || !context.parentURL?.startsWith(sourceRoot) || !context.conditions.includes('import')) {
      return nextResolve(specifier, context)
    }
    const declaration = exports[0] === 'default' ? 'export default module.default ?? module;'
      : `export const { ${exports.join(', ')} } = module;`
    const source = `import { createRequire } from 'node:module';
      const host = createRequire(${JSON.stringify(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))});
      const module = host(${JSON.stringify(specifier)});
      ${declaration}`
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
  },
})
