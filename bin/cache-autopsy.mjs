#!/usr/bin/env node
import { createReadStream, readFileSync } from 'node:fs'
import { lstat, mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { audit } from '../cloudflare/public/audit.mjs'
import { hook, settings } from '../cloudflare/public/hook.mjs'
import { money, prices } from '../cloudflare/public/prices.mjs'
import { sample } from '../cloudflare/public/sample.mjs'

const help = `Usage: cache-autopsy [options] [file.jsonl | directory ...]
  --demo                Audit the built-in Horror Session only
  --claude, --codex     Select default log roots (default: both)
  --days N              Files modified in the last N days (auto: 7)
  --all                 All ages (default for explicit paths)
  --ttl 5m|1h           Cache cliff threshold (default: 5m)
  --json                Print a redacted JSON report
  --no-color            Disable ANSI colors
  --export-hook [dir]   Write a dry-run guard and settings snippet (default: .)
  --force               Replace existing export files
  --help, --version     Show help or version`

const boolean = { type: 'boolean' }
function options(args) {
  // parseArgs has no optional string arguments. Normalize the bare flag.
  const i = args.indexOf('--export-hook')
  if (i >= 0 && (!args[i + 1] || args[i + 1].startsWith('-'))) args[i] += '=.'
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    demo: boolean, claude: boolean, codex: boolean, all: boolean, json: boolean,
    'no-color': boolean, force: boolean, help: boolean, version: boolean,
    days: { type: 'string' }, ttl: { type: 'string', default: '5m' },
    'export-hook': { type: 'string' }
  } })
  if (!['5m', '1h'].includes(values.ttl)) throw Error('Use --ttl 5m or --ttl 1h.')
  if (values.days !== undefined && !(Number.isSafeInteger(+values.days) && +values.days > 0)) {
    throw Error('Use --days with a positive integer.')
  }
  return { ...values, paths: positionals }
}

async function scan(opts) {
  const roots = opts.paths.map(p => resolve(p))
  const auto = !roots.length
  if (auto) {
    if (!opts.codex || opts.claude) roots.push(join(homedir(), '.claude/projects'))
    if (!opts.claude || opts.codex) roots.push(join(homedir(), '.codex/sessions'))
  }
  const days = opts.days ?? (auto ? 7 : undefined)
  const cutoff = !days || opts.all ? -Infinity : Date.now() - days * 86400000
  const paths = new Set()
  async function visit(path) {
    const info = await stat(path).catch(err => {
      if (auto && err.code === 'ENOENT') return null
      throw err
    })
    if (info?.isDirectory()) {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isDirectory() || (entry.isFile() && /\.jsonl$/i.test(entry.name))) {
          await visit(join(path, entry.name))
        }
      }
    } else if (info?.isFile() && info.mtimeMs >= cutoff) {
      paths.add(path)
    }
  }
  for (const root of roots) await visit(root)
  return Array.from(paths, path => ({ stream: () => createReadStream(path) }))
}

const guidance = 'Review anti-loop-guard.sh (DRY_RUN=1). Place it in .claude/ and merge settings.merge.json into .claude/settings.json; do not replace existing hooks.'
async function exportHook(dir, report, force) {
  const outputs = [[join(dir, 'anti-loop-guard.sh'), hook(report)],
    [join(dir, 'settings.merge.json'), settings + '\n']]
  await mkdir(dir, { recursive: true })
  // Check both destinations before creating either. Exclusive writes also cover races.
  if (!force) for (const [path] of outputs) {
    const existing = await lstat(path).catch(err => {
      if (err.code !== 'ENOENT') throw err
    })
    if (existing) throw Error('Hook export already exists. Choose another directory or use --force.')
  }
  for (const [path, body] of outputs) {
    // Replace the directory entry, never truncate a symlink target.
    const target = force ? `${path}.${randomUUID()}` : path
    await writeFile(target, body, { flag: 'wx', mode: path.endsWith('.sh') ? 0o755 : 0o644 })
    if (force) await rename(target, path)
  }
}

const causes = [
  ['TTL', 'TTL expiry', 'Batch related work inside the cache lifetime.'],
  ['Model', 'Model switch', 'Keep one model for turns that share a long prefix.'],
  ['Compact', 'Compaction', 'Compact at task boundaries, not mid-task.'],
  ['Prefix?', 'Prefix drift?', 'Keep the prompt prefix and tool order stable.']
]
const byCost = (a, b) => Number(b.cost - a.cost)
function summarize(r) {
  const cliffs = causes.map(([key, label, advice]) => {
    const matches = r.misses.filter(m => m.cause === key)
    return { label, advice, count: matches.length, cost: matches.reduce((sum, m) => sum + m.cost, 0n) }
  })
  const worst = [...cliffs].sort(byCost)[0]
  const advice = r.loops.length && r.loopCost >= worst.cost
    ? 'Stop after three failures; read the target before retrying.'
    : worst.count ? worst.advice : r.largeCount ? 'Limit tool output to the relevant lines.'
    : 'Compare another session before changing your workflow.'
  const turns = r.rows.map(([session, turn, model, , , , , cost, cause]) =>
    ({ session, turn, model, cost: BigInt(cost), cause })).sort(byCost).slice(0, 3)
  return {
    turns: r.turns, sessions: r.sessions.length, grade: r.grade, hit: r.hit,
    waste: r.gap, total: r.total, skipped: r.skipped, unknown: r.unknown,
    cliffs: r.misses.length, breakdown: cliffs, misses: r.misses, topTurns: turns,
    loops: r.loops.length, topLoops: r.loops.sort(byCost).slice(0, 3),
    oversized: r.largeCount, topOutputs: r.large.slice(0, 3), advice
  }
}

function render(r, opts) {
  const paint = (code, text) => opts['no-color'] || process.env.NO_COLOR
    ? text : `\x1b[${code}m${text}\x1b[0m`
  const dim = s => paint(90, s), title = s => paint('1;36', s)
  const amount = n => paint('1;33', money(n).padStart(8))
  const turn = n => `#${n}`.padEnd(6)
  const bar = (n, max, width, color) => {
    const size = Math.round(n / Math.max(1, max) * width)
    return paint(color, '█'.repeat(size)) + dim('░'.repeat(width - size))
  }
  const badge = paint(r.hit < 60 ? '1;30;101' : '1;30;102', ` Grade ${r.grade} `)
  console.log(`\n  ${title('CacheAutopsy')}  /  ${opts.demo ? 'Horror Session' : 'Local audit'}  ·  ${r.turns} turns  ·  ${badge}`)
  console.log(dim('  ' + '─'.repeat(62)))
  console.log(`  ${paint('1;31', money(r.waste))} estimated waste  ${dim('of ' + money(r.total) + ' API equivalent')}`)
  console.log(`  Cache hit  ${bar(r.hit, 100, 32, 32)}  ${paint('1;32', r.hit.toFixed(2) + '%')}`)
  console.log(`\n  ${title(`${r.cliffs} cache cliffs`)}  ${dim('TTL ' + opts.ttl)}`)
  const max = Math.max(...r.breakdown.map(c => c.count))
  for (const c of r.breakdown) {
    console.log(`  ${c.label.padEnd(15)}${bar(c.count, max, 22, 35)}  ${String(c.count).padStart(4)}  ${amount(c.cost)}`)
  }
  console.log(`\n  ${title('Top 3 costly turns')}  ${dim('full turn cost')}`)
  for (const t of r.topTurns) console.log(`  ${turn(t.turn)}${t.model.padEnd(15)}${amount(t.cost)}   ${dim(t.cause)}`)
  console.log(`\n  ${title(`${r.loops} loop${r.loops === 1 ? '' : 's'}  ·  ${r.oversized} oversized outputs`)}`)
  for (const l of r.topLoops) console.log(`  ${turn(l.turn)}${paint('1;31', ((l.blind ? 'Blind ' : '') + l.kind).padEnd(15))}${amount(l.cost)}   ${l.length} failures`)
  for (const o of r.topOutputs) console.log(`  ${r.sessions > 1 ? `S${o.session} ` : ''}${turn(o.turn)}${o.kind.padEnd(15)}${(o.bytes / 1024).toFixed(1).padStart(8)} KiB  ${dim(`carried ${o.carried} turns`)}`)
  console.log(`\n  ${paint('1;32', 'Fix →')} ${r.advice}\n`)
}

async function main() {
  const opts = options(process.argv.slice(2))
  if (opts.help) return console.log(help)
  if (opts.version) return console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version)
  const files = opts.demo ? sample() : await scan(opts)
  const report = await audit(files, opts.ttl === '5m' ? 300 : 3600, prices)
  const summary = summarize(report)
  if (!report.turns) summary.advice = 'No usable logs found. Try --demo, --all or a JSONL path.'
  if (opts['export-hook'] !== undefined) {
    await exportHook(opts['export-hook'], report, opts.force)
    summary.hook = guidance
  }
  if (opts.json) {
    console.log(JSON.stringify(summary, (_, v) => typeof v === 'bigint' ? money(v).slice(1) : v, 2))
  } else {
    if (report.turns) render(summary, opts)
    else console.log(summary.advice)
    if (summary.hook) console.log(summary.hook)
  }
}

main().catch(err => {
  console.error('cache-autopsy:', err.syscall ? `File operation failed (${err.code}).` : err.message)
  process.exitCode = 1
})
