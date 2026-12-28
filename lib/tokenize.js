/**
 * 中英混合分词：英文按词，中日韩按「单字 + 2-gram」。
 *
 * 为什么不用通用分词库：skill 目录只有几十条，检索是本地内存操作，
 * 引入分词依赖不划算；2-gram 对中文路由词（如「熔断」「脱壳」「表格」）
 * 的召回已经够用，且零依赖可在沙箱里单测。
 */

/** 英文/数字词，允许内部连字符与下划线保持为一个词。 */
const WORD = /[a-z0-9]+(?:[-_][a-z0-9]+)*/g

/** 中日韩统一表意文字区段。 */
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]+/g

/**
 * 抑制词：出现频率高、区分度低，进索引只会稀释信号。
 * 只收真正无路由价值的，不追求完整停用词表。
 */
const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'by', 'as', 'at',
  'is', 'are', 'be', 'it', 'this', 'that', 'from', 'into', 'use', 'used', 'using', 'when',
  '的', '了', '是', '在', '和', '与', '或', '就', '都', '也', '而', '及', '等', '把', '被',
  '对', '从', '为', '以', '之', '其', '这', '那', '个', '我', '你', '他', '它', '们',
])

/**
 * 把一段文本切成检索词元。
 * @param {unknown} text 任意文本，非字符串按空处理。
 * @returns {string[]} 词元数组，保留重复（BM25 需要词频）。
 */
export function tokenize(text) {
  const source = typeof text === 'string' ? text : ''
  if (source === '') return []
  const lower = source.toLowerCase()
  const out = []
  for (const match of lower.matchAll(WORD)) {
    const word = match[0]
    if (!STOP.has(word)) out.push(word)
  }
  for (const run of lower.match(CJK_RUN) ?? []) {
    for (let i = 0; i < run.length; i += 1) {
      const unigram = run[i]
      if (!STOP.has(unigram)) out.push(unigram)
      if (i + 1 < run.length) {
        const bigram = run.slice(i, i + 2)
        if (!STOP.has(bigram)) out.push(bigram)
      }
    }
  }
  return out
}

/**
 * 词元的词频表。
 * @param {string[]} tokens 词元数组。
 * @returns {Map<string, number>} 词元到出现次数。
 */
export function termFrequency(tokens) {
  const tf = new Map()
  for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1)
  return tf
}
