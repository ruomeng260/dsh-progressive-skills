/**
 * skill 资源（第三层）的安全读取。
 *
 * 现状：`skill` 工具只在结果里给一句 "Base directory for this skill: <path>"，
 * 既不列举也不代读被引用的 references/ scripts/。模型得自己拼路径去 read，
 * 于是每个加载了 skill 的会话都要多花一轮；路径穿越也全靠模型自觉。
 *
 * 这里补的就是这一层：列举 + 代读 + 边界校验。
 */

import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

/** 单个资源默认读取上限：超过就截断并明说，不做整篇倒。 */
export const DEFAULT_MAX_BYTES = 48 * 1024

/** 资源树最多列举的条目数，防止 node_modules 这类目录撑爆输出。 */
const MAX_LIST_ENTRIES = 200

/** 列举时跳过的目录：这些不是 skill 的「指令资源」，读进来只烧 token。 */
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build'])

/**
 * 把资源目录锚成真实路径，后续所有解析都相对它。
 * @param {string} baseDir skill 的资源根目录。
 * @returns {Promise<string>} realpath 后的目录。
 */
async function anchor(baseDir) {
  const resolved = path.resolve(baseDir)
  return realpath(resolved)
}

/**
 * 断言目标仍在资源根内。用 realpath 而不是字符串前缀比较，
 * 因为符号链接可以指向根外——纯字符串比较会被绕过。
 * @param {string} root 资源根（已 realpath）。
 * @param {string} target 待校验路径。
 * @returns {Promise<string>} 校验通过的真实路径。
 */
async function contain(root, target) {
  let real
  try {
    real = await realpath(target)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      const err = new Error(`resource does not exist: ${path.relative(root, target)}`)
      err.code = 'RESOURCE_NOT_FOUND'
      throw err
    }
    throw error
  }
  const rel = path.relative(root, real)
  if (rel === '') return real
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error(`resource escapes the skill directory: ${path.relative(root, target)}`)
    err.code = 'RESOURCE_ESCAPE'
    throw err
  }
  return real
}

/**
 * 列举资源目录（相对资源根）。
 * @param {string} baseDir skill 的资源根目录。
 * @param {string} subdir 相对子目录，`.` 或空表示根。
 * @returns {Promise<string[]>} 相对路径条目，目录以 `/` 结尾。
 */
export async function listResources(baseDir, subdir) {
  const root = await anchor(baseDir)
  const rel = subdir === undefined || subdir === '' ? '.' : subdir
  const target = await contain(root, path.resolve(root, rel))
  const stat = await lstat(target)
  if (!stat.isDirectory()) {
    const err = new Error(`not a directory: ${rel}`)
    err.code = 'NOT_A_DIRECTORY'
    throw err
  }
  const entries = await readdir(target, { withFileTypes: true })
  const out = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue
    const isDir = entry.isDirectory()
    if (isDir && SKIP_DIRS.has(entry.name)) continue
    out.push(entry.name + (isDir ? '/' : ''))
    if (out.length >= MAX_LIST_ENTRIES) { out.push('… truncated'); break }
  }
  return out
}

/**
 * 读取一个资源文件。
 * @param {string} baseDir skill 的资源根目录。
 * @param {string} file 相对资源根的文件路径。
 * @param {number} maxBytes 读取上限，超出截断。
 * @returns {Promise<{text: string, bytes: number, truncated: boolean, path: string}>}
 */
export async function readResource(baseDir, file, maxBytes = DEFAULT_MAX_BYTES) {
  const root = await anchor(baseDir)
  const target = await contain(root, path.resolve(root, file))
  const stat = await lstat(target)
  if (!stat.isFile()) {
    const err = new Error(`not a file: ${file} (use resource "." to list a directory)`)
    err.code = 'NOT_A_FILE'
    throw err
  }
  if (stat.size > 4 * 1024 * 1024) {
    const err = new Error(`resource is too large to inline (${stat.size} bytes): ${file}`)
    err.code = 'RESOURCE_TOO_LARGE'
    throw err
  }
  const limit = Math.max(1024, Math.min(maxBytes, 512 * 1024))
  const buffer = await readFile(target)
  const slice = buffer.subarray(0, limit)
  return {
    text: slice.toString('utf8'),
    bytes: stat.size,
    truncated: buffer.length > limit,
    path: path.relative(root, target).split(path.sep).join('/'),
  }
}

/**
 * 从 loaded skill 的 resourceBase 取出可用于文件访问的目录。
 * @param {{kind: string, path?: string, url?: string, description?: string}|undefined} resourceBase 提供方给出的资源锚。
 * @returns {string|undefined} 本地目录，非本地锚返回 undefined。
 */
export function localBaseOf(resourceBase) {
  return resourceBase && resourceBase.kind === 'directory' ? resourceBase.path : undefined
}
