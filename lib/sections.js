/**
 * SKILL.md 的章节切片。
 *
 * 渐进式加载的第三层（metadata → 正文 → 资源）中间那一层之所以能省上下文，
 * 靠的是「不整篇倒」：一个 SKILL.md 常有 100~400 行，而某次任务真正要用的
 * 往往只有两三节。切片要满足三件事：
 *
 * 1. 折叠代码块：``` 里的 `#` 是注释不是标题，不能切。
 * 2. 保持层级：返回 toc 时给出 depth，让调用方自己决定要不要展开子节。
 * 3. 可回落：给不出章节名时能按需回退到前言（第一个标题之前的内容）。
 */

/** 围栏代码块的开头：允许缩进与 info string。 */
const FENCE = /^\s*(```+|~~~+)/

/** ATX 标题：1~6 个 #，后接空格。 */
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/

/**
 * 把 Markdown 正文切成章节。
 * @param {string} markdown 完整正文（不含 YAML frontmatter）。
 * @returns {{preamble: string, sections: Array<{depth: number, title: string, body: string, startLine: number, endLine: number}>}}
 */
export function splitSections(markdown) {
  const text = typeof markdown === 'string' ? markdown : ''
  const lines = text.split('\n')
  /** @type {Array<{depth: number, title: string, start: number}>} */
  const heads = []

  let inFence = false
  let fenceMark = ''
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const fence = FENCE.exec(line)
    if (fence) {
      if (!inFence) { inFence = true; fenceMark = fence[1][0] }
      else if (fence[1][0] === fenceMark) { inFence = false }
      continue
    }
    if (inFence) continue
    const head = HEADING.exec(line)
    if (head) heads.push({ depth: head[1].length, title: head[2].trim(), start: i })
  }

  if (heads.length === 0) {
    return { preamble: text.trim(), sections: [] }
  }

  const preamble = lines.slice(0, heads[0].start).join('\n').trim()
  const sections = heads.map((head, index) => {
    const end = index + 1 < heads.length ? heads[index + 1].start : lines.length
    return {
      depth: head.depth,
      title: head.title,
      body: lines.slice(head.start, end).join('\n').trim(),
      startLine: head.start + 1,
      endLine: end,
    }
  })
  return { preamble, sections }
}

/**
 * 剥离 SKILL.md 的 YAML frontmatter。
 * @param {string} markdown 完整文件内容。
 * @returns {{frontmatter: string, body: string}}
 */
export function stripFrontmatter(markdown) {
  const text = typeof markdown === 'string' ? markdown : ''
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) return { frontmatter: '', body: text }
  return { frontmatter: match[1], body: text.slice(match[0].length) }
}

/**
 * 按名字挑选章节，支持三种指定方式：
 * - 完整标题（忽略大小写与多余空白）
 * - 标题的唯一子串
 * - 1 起的序号
 * 命中一个「父节」时，连同其下所有更深层级的子节一起返回——只给标题不给内容是没用的。
 *
 * @param {ReturnType<typeof splitSections>} split 切片结果。
 * @param {string} selector 章节选择器。
 * @returns {{matched: object[], note?: string} | {error: string, candidates: string[]}}
 */
export function selectSections(split, selector) {
  const raw = String(selector ?? '').trim()
  const { sections } = split
  if (sections.length === 0) {
    return { error: 'this skill has no headings; request it with section omitted', candidates: [] }
  }

  const index = Number(raw)
  if (Number.isInteger(index) && index >= 1 && index <= sections.length) {
    return { matched: expandChildren(sections, index - 1) }
  }

  const normalized = raw.toLowerCase().replace(/\s+/g, ' ')
  const titles = sections.map(s => s.title.toLowerCase().replace(/\s+/g, ' '))

  let hits = titles.map((t, i) => (t === normalized ? i : -1)).filter(i => i >= 0)
  if (hits.length === 0) hits = titles.map((t, i) => (t.includes(normalized) ? i : -1)).filter(i => i >= 0)

  if (hits.length === 0) {
    return {
      error: `no section matches "${raw}"`,
      candidates: sections.map((s, i) => `${i + 1}. ${'#'.repeat(s.depth)} ${s.title}`),
    }
  }
  if (hits.length > 1) {
    return {
      error: `"${raw}" is ambiguous (${hits.length} matches); use a full title or an index`,
      candidates: hits.map(i => `${i + 1}. ${'#'.repeat(sections[i].depth)} ${sections[i].title}`),
    }
  }
  return { matched: expandChildren(sections, hits[0]) }
}

/**
 * 取某节及其所有更深层级的后续节，直到遇到同级或更浅的标题。
 * @param {Array<{depth: number}>} sections 全部章节。
 * @param {number} start 起始下标。
 * @returns {object[]} 展开后的章节。
 */
function expandChildren(sections, start) {
  const root = sections[start]
  const out = [root]
  for (let i = start + 1; i < sections.length; i += 1) {
    if (sections[i].depth <= root.depth) break
    out.push(sections[i])
  }
  return out
}

/**
 * 渲染一份紧凑目录，供模型决定要不要继续加载。
 * @param {ReturnType<typeof splitSections>} split 切片结果。
 * @param {number} maxTitles 标题数上限，超出时截断并注明。
 * @returns {string[]} 每行一个标题。
 */
export function renderToc(split, maxTitles = 40) {
  const shown = split.sections.slice(0, maxTitles)
  const lines = shown.map((s, i) => `${'  '.repeat(Math.max(0, s.depth - 1))}${i + 1}. ${s.title}`)
  if (split.sections.length > maxTitles) {
    lines.push(`… ${split.sections.length - maxTitles} more sections`)
  }
  return lines
}
