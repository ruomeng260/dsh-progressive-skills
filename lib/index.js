/**
 * skill 目录的稀疏检索：BM25 + 字段加权 + 名称直击加成。
 *
 * 设计取舍（对应 skills-radar / pydantic-ai-skills 的做法，本机重写为零依赖实现）：
 * - 用 BM25 而不是向量检索：目录只有几十到几百条，纯内存、零依赖、可单测，
 *   且不需要下载嵌入模型（本机离线场景更稳）。
 * - 字段加权：name > description > whenToUse。名称是强信号（"docx-ops" 之于 docx 任务），
 *   描述里既有「是什么」也有触发词，权重次之。
 * - 名称直击加成：查询词精确等于或包含 skill 名（含连字符拆分）时额外加权，
 *   避免「我要用 move-not-delete」这种明确指名被 BM25 平均掉。
 */

import { termFrequency, tokenize } from './tokenize.js'

/** BM25 参数：k1 控制词频饱和，b 控制长度归一。取值沿用通用经验值。 */
const K1 = 1.2
const B = 0.75

/** 字段权重：名称最重要。 */
const FIELD_WEIGHT = { name: 3.0, description: 1.0, whenToUse: 0.6 }

/**
 * 建立一份可重复查询的索引。
 * @param {Array<{name: string, description: string, whenToUse?: string}>} entries 目录条目。
 * @returns {{search: (query: string, limit: number) => Array<{entry: object, score: number, matched: string[]}>}}
 */
export function buildIndex(entries) {
  /** @type {Array<{entry: any, length: number, tf: Map<string, number>, nameTerms: Set<string>}>} */
  const docs = []
  const df = new Map()

  for (const entry of entries) {
    const nameTokens = tokenize(entry.name)
    // 连字符拆开再入一次：docx-ops → docx、ops，便于「docx」直接命中名称
    const nameParts = tokenize(String(entry.name ?? '').replace(/[-_]/g, ' '))
    const tf = termFrequency([
      ...nameTokens.map(t => t).concat(nameParts),
      ...nameTokens, ...nameTokens,
      ...tokenize(entry.description),
      ...tokenize(entry.whenToUse ?? ''),
    ])
    const length = [...tf.values()].reduce((sum, n) => sum + n, 0)
    const nameTerms = new Set([...nameTokens, ...nameParts])
    docs.push({ entry, length, tf, nameTerms })
    for (const term of tf.keys()) df.set(term, (df.get(term) ?? 0) + 1)
  }

  const total = docs.length
  const avgLength = total === 0 ? 0 : docs.reduce((sum, doc) => sum + doc.length, 0) / total

  /**
   * 查询索引。
   * @param {string} query 自然语言查询或 skill 名。
   * @param {number} limit 返回条数上限。
   * @returns {Array<{entry: object, score: number, matched: string[]}>} 按分数降序。
   */
  function search(query, limit) {
    const queryTokens = [...new Set(tokenize(query))]
    if (queryTokens.length === 0 || total === 0) return []
    const normalized = String(query ?? '').toLowerCase().trim()

    const scored = []
    for (const doc of docs) {
      let score = 0
      const matched = []
      for (const term of queryTokens) {
        const f = doc.tf.get(term)
        if (f === undefined) continue
        const n = df.get(term) ?? 0
        const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5))
        const weight = doc.nameTerms.has(term) ? FIELD_WEIGHT.name : FIELD_WEIGHT.description
        const denom = f + K1 * (1 - B + B * (avgLength === 0 ? 1 : doc.length / avgLength))
        score += weight * idf * ((f * (K1 + 1)) / denom)
        matched.push(term)
      }
      if (score <= 0) continue
      // 名称直击：查询就是名字，或名字是查询里的一个完整词
      const name = String(doc.entry.name ?? '').toLowerCase()
      if (name !== '' && (normalized === name || normalized.includes(name))) score += 8
      // 覆盖率加成：命中查询词越多，越可能是目标
      score *= 1 + 0.25 * (matched.length / queryTokens.length)
      scored.push({ entry: doc.entry, score, matched })
    }

    scored.sort((a, b) => b.score - a.score || String(a.entry.name).localeCompare(String(b.entry.name)))
    return scored.slice(0, Math.max(1, limit))
  }

  return { search }
}
