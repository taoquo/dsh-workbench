#!/usr/bin/env node
/**
 * Dependency-free typecheck: every module parses, every relative import
 * resolves to an existing file, and every named import exists in the target
 * module's exports. This catches the typo class of error without a compiler.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const problems = []

function fail(file, message) {
  problems.push(`${path.relative(root, file)}: ${message}`)
}

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'site') continue
    const full = path.join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, acc)
    else if (name.endsWith('.js') || name.endsWith('.mjs')) acc.push(full)
  }
  return acc
}

const files = [
  ...walk(path.join(root, 'src')),
  ...walk(path.join(root, 'scripts')),
  ...walk(path.join(root, 'tests')),
  path.join(root, 'index.js'),
]

const cache = new Map()
function exportsOf(file) {
  if (cache.has(file)) return cache.get(file)
  const source = readFileSync(file, 'utf8')
  const names = new Set()
  const stars = []
  for (const match of source.matchAll(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) names.add(match[1])
  for (const match of source.matchAll(/^export\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(match[1])
  for (const match of source.matchAll(/^export\s*\{([^}]*)\}(?:\s*from\s*['"]([^'"]+)['"])?/gm)) {
    for (const part of match[1].split(',')) {
      const piece = part.trim()
      if (piece === '') continue
      const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(piece)
      names.add(asMatch ? asMatch[2] : piece.replace(/^type\s+/, ''))
    }
  }
  if (/^export\s+default\b/m.test(source)) names.add('default')
  for (const match of source.matchAll(/^export\s+\*\s+from\s+['"]([^'"]+)['"]/gm)) stars.push(match[1])
  const result = { names, stars, file }
  cache.set(file, result)
  return result
}

function hasExport(file, name, seen = new Set()) {
  if (seen.has(file)) return false
  seen.add(file)
  const info = exportsOf(file)
  if (info.names.has(name)) return true
  for (const spec of info.stars) {
    if (!spec.startsWith('.')) continue
    const target = path.resolve(path.dirname(file), spec)
    if (existsSync(target) && hasExport(target, name, seen)) return true
  }
  return false
}

function parseSpecifiers(clause) {
  const cleaned = clause.trim()
  if (cleaned === '') return []
  if (cleaned.startsWith('*')) return []
  if (!cleaned.startsWith('{')) return ['default']
  const inner = cleaned.slice(cleaned.indexOf('{') + 1, cleaned.lastIndexOf('}'))
  return inner.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
    const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+[A-Za-z_$][\w$]*$/.exec(part)
    return asMatch ? asMatch[1] : part
  })
}

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    fail(file, `syntax check failed: ${(result.stderr || result.stdout || '').trim().split('\n').slice(-2).join(' ')}`)
    continue
  }
  const source = readFileSync(file, 'utf8')
  const pattern = /^(?:import|export)\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm
  for (const match of source.matchAll(pattern)) {
    const [, clause, spec] = match
    if (!spec.startsWith('.')) continue
    const target = path.resolve(path.dirname(file), spec)
    if (!existsSync(target)) {
      fail(file, `cannot resolve import "${spec}"`)
      continue
    }
    if (!target.endsWith('.js') && !target.endsWith('.mjs')) continue
    for (const name of parseSpecifiers(clause)) {
      if (!hasExport(target, name)) {
        fail(file, `"${name}" is not exported by ${path.relative(root, target)}`)
      }
    }
  }
}

// Static JSON used by the package must parse.
for (const file of ['package.json', 'site/package.json']) {
  const full = path.join(root, file)
  if (!existsSync(full)) continue
  try {
    JSON.parse(readFileSync(full, 'utf8'))
  } catch (error) {
    fail(full, `invalid JSON: ${error.message}`)
  }
}

if (problems.length > 0) {
  console.error(`typecheck: ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`typecheck: ${files.length} files checked`)
