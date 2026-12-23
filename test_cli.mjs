import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'

const bin = fileURLToPath(new URL('./bin/cache-autopsy.mjs', import.meta.url))
const secret = 'PRIVATE_CANARY'
function sandbox(t) {
  const home = mkdtempSync(fileURLToPath(new URL('./.cli-', import.meta.url)))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  function run(...args) {
    const result = spawnSync(process.execPath, [bin, ...args], {
      encoding: 'utf8', cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '' }
    })
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret))
    return result
  }
  function ok(...args) {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  return { home, run, ok, json: (...args) => JSON.parse(ok('--json', ...args)) }
}

test('Horror Session: real ANSI report and plain text agree', t => {
  const { ok } = sandbox(t)
  const color = ok('--demo')
  assert.match(color, /\x1b\[/)
  const plain = ok('--demo', '--no-color')
  assert.equal(plain, color.replace(/\x1b\[[\d;]+m/g, ''))
  for (const text of ['25 turns', 'Grade F', '$13.23', '36.98%', '11 cache cliffs', '1 loop', '2 oversized', 'Blind Edit', 'Fix →']) {
    assert.ok(plain.includes(text), text)
  }
})

test('JSON values, ranked turns, cliff attribution and TTL', t => {
  const { json } = sandbox(t)
  const r = json('--demo', '--ttl', '5m')
  assert.deepEqual([r.turns, r.waste, r.hit, r.cliffs, r.loops, r.oversized], [25, '13.23', 36.98, 11, 1, 2])
  assert.deepEqual(r.breakdown.map(c => c.count), [6, 2, 1, 2])
  assert.deepEqual(r.topTurns.map(c => c.turn), [15, 13, 17])
  assert.equal(r.misses[0].factor, 12.5)
  assert.equal(r.topLoops[0].blind, true)
  assert.equal(r.topOutputs.length, 2)
  assert.equal(json('--demo', '--ttl', '1h').breakdown[0].count, 0)
})

test('recursive Claude and Codex roots, age by mtime, explicit files and directories, redaction', t => {
  const { home, ok, json } = sandbox(t)
  const claude = join(home, '.claude/projects', secret)
  const codex = join(home, '.codex/sessions/2026/03/18')
  for (const dir of [claude, codex]) mkdirSync(dir, { recursive: true })
  const line = JSON.stringify({ type: 'assistant', sessionId: secret, message: {
    model: 'claude-sonnet-' + secret, usage: { input_tokens: 100, cache_read_input_tokens: 400 },
    content: [{ type: 'text', text: secret }, { type: 'tool_use', name: 'Bash', id: 1, input: { command: secret } }]
  } })
  writeFileSync(join(claude, 'now.jsonl'), line + '\n' + JSON.stringify({ type: 'user', message: {
    content: [{ type: 'tool_result', tool_use_id: 1, content: secret.repeat(2000) }]
  } }))
  writeFileSync(join(claude, 'ignore.txt'), line)
  const old = join(claude, 'old.jsonl')
  writeFileSync(old, line)
  const past = new Date(Date.now() - 10 * 86400000)
  utimesSync(old, past, past)
  writeFileSync(join(codex, 'rollout.jsonl'), JSON.stringify({ type: 'event_msg', payload: {
    type: 'token_count', info: { last_token_usage: { input_tokens: 50, cached_input_tokens: 25 } }
  } }))
  assert.equal(json().turns, 2)
  assert.equal(json('--claude').hit, 80)
  assert.equal(json('--codex').hit, 50)
  assert.equal(json('--all').turns, 3)
  assert.equal(json('--days', '12').turns, 3)
  assert.equal(json(claude).turns, 2)
  assert.equal(json(old).turns, 1)
  assert.equal(json(claude, '--days', '2').turns, 1)
  assert.match(ok(claude), /1 oversized/)
})

test('empty home: advice, help and version, no writes', t => {
  const { home, ok, json } = sandbox(t)
  assert.match(ok(), /--demo/)
  assert.equal(json().turns, 0)
  assert.match(ok('--help'), /--export-hook/)
  assert.equal(ok('--version').trim(), '0.1.0')
  assert.deepEqual(readdirSync(home), [])
})

test('hook export is dry-run, never edits settings, refuses either collision unless forced', t => {
  const { home, ok, run, json } = sandbox(t)
  const dir = join(home, 'guard')
  mkdirSync(dir)
  const script = join(dir, 'anti-loop-guard.sh')
  const snippet = join(dir, 'settings.merge.json')
  const settings = join(dir, 'settings.json')
  writeFileSync(settings, 'mine')
  writeFileSync(snippet, 'existing')
  assert.notEqual(run('--export-hook', dir).status, 0)
  assert.deepEqual(readdirSync(dir).sort(), ['settings.json', 'settings.merge.json'])
  assert.equal(readFileSync(snippet, 'utf8'), 'existing')
  assert.match(json('--demo', '--export-hook', dir, '--force').hook, /settings.json/)
  assert.match(readFileSync(script, 'utf8'), /DRY_RUN=\$\{DRY_RUN:-1\}/)
  assert.ok(JSON.parse(readFileSync(snippet)).hooks.PreToolUse)
  writeFileSync(script, 'keep')
  assert.notEqual(run('--export-hook', dir).status, 0)
  assert.equal(readFileSync(script, 'utf8'), 'keep')
  assert.equal(readFileSync(settings, 'utf8'), 'mine')
  assert.match(ok('--export-hook', '--demo'), /DRY_RUN=1/)
  assert.ok(readdirSync(home).includes('anti-loop-guard.sh'))
})

test('CLI and shared runtime contain no network calls', () => {
  for (const path of [bin, ...['audit', 'hook', 'prices', 'sample'].map(name => new URL(`./cloudflare/public/${name}.mjs`, import.meta.url))]) {
    assert.doesNotMatch(readFileSync(path, 'utf8'), /\bfetch\s*\(|\bhttps?\b|node:(net|tls|dns|dgram)|\bWebSocket\b/i)
  }
})
