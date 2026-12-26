# CacheAutopsy

**Which turn rebuilt your prompt cache?** Trace Claude Code and Codex sessions down to the turn, the failed retry, and the tool output that stayed in context.

![Terminal audit of the Horror Session: 25 turns, $13.23 estimated waste, 36.98% cache hit rate](docs/cli-demo.png)
![Shareable web battle card with redacted cache and tool metrics](docs/battle-card.png)

## Start in 10 seconds

Node.js 20+ and Git. No API key, account, or npm dependencies.

```sh
# Synthetic session. Doesn't open your logs.
npx github:lichen881128-ui/cache-autopsy --demo

# Your local Claude Code + Codex logs, modified in the past 7 days
npx github:lichen881128-ui/cache-autopsy

# One session, or an entire directory
npx github:lichen881128-ui/cache-autopsy ./session.jsonl --json
npx github:lichen881128-ui/cache-autopsy ./logs --ttl 1h
```

**The CLI runs 100% offline.** `npx` itself can contact GitHub and npm to download or resolve the package. For an air-gapped run, copy a reviewed checkout and run `node bin/cache-autopsy.mjs` directly. No install step.

## Why not just ccusage?

| Question | ccusage | CacheAutopsy |
| --- | --- | --- |
| Where did the money go? | Usage and spend totals | Which turn paid 12.5× for a cache write instead of a read |
| Why did the agent stall? | Track the session's spend | Find repeated failures, blind edits and oversized tool results |
| What can I change? | Monitor the next run | Export a dry-run Claude Code `PreToolUse` guard in one command |

In the demo, turn **#15** follows an eight-minute pause. The cache read drops from 130,000 to 6,000 tokens, and 192,000 tokens are written. Then the same edit fails three times without a prior read. Try `--demo --ttl 1h`: the pause no longer explains the cliff.

### Read the numbers

- **Hit rate** is cached input divided by all input. A cliff requires a drop of at least 50% in cached reads and at least 5,000 additional rebuild tokens. TTL, model switch, compaction and possible prefix drift are inferred causes, not provider traces.
- **Estimated waste** is the extra cost of post-cold-start writes (uncached input for Codex) versus reads. At standard Claude 5-minute rates, `1.25 / 0.10 = 12.5×`. This is a comparison, not a bill or guaranteed savings. Loop costs overlap turn costs; don't add them to waste.
- **Top turns** rank full turn cost. Loops rank by cost; outputs ≥16 KiB rank by estimated carried context. JSON includes all detected cliffs in `misses`, with `turn`, `factor`, `cause` and `cost`. Dollar amounts are decimal strings. Rates come from [prices.mjs](cloudflare/public/prices.mjs); unknown models fall back to Sonnet or GPT-5.

## Privacy you can inspect

**CLI:** zero telemetry, zero `fetch` calls. No chat text, commands, paths or tool output in the report. No history or hidden home-directory writes. The CLI and website import the same [audit engine](cloudflare/public/audit.mjs). Check the runtime from the repository root:

```sh
grep -En 'fetch[[:space:]]*\(|https?\b|node:(net|tls|dns|dgram)|WebSocket' \
  bin/cache-autopsy.mjs cloudflare/public/{audit,hook,prices,sample}.mjs
node --test test_cli.mjs
```

**[Web app](https://cacheautopsy.dkvv.click):** logs are parsed locally. Online, real runs contribute anonymous aggregate counts. A random browser ID is sent once per UTC day before parsing, even if parsing fails. Successful audits can send a salted summary digest, size buckets, rule counts, rechecks and export types. Four redacted snapshots stay in the browser. Samples skip telemetry and history. Use the CLI for zero outbound requests.

## Export the guard

```sh
npx github:lichen881128-ui/cache-autopsy --export-hook ./guard
```

1. Review `guard/anti-loop-guard.sh` and `guard/settings.merge.json`. The export installs nothing.
2. Place the script in your project's `.claude/`. Merge the three event arrays into `.claude/settings.json` without replacing existing hooks. Requires a POSIX shell, Bash and Python 3.
3. Leave `DRY_RUN=1` while testing. The installed hook tracks failure signatures in `~/.claude/cache-autopsy-state/`. With `DRY_RUN=0`, it blocks another identical attempt after three matching failures and asks before wrapping Bash with a 200-line / 16 KiB output cap.

## CLI reference

`cache-autopsy [options] [file.jsonl | directory ...]`

| Argument | Behavior |
| --- | --- |
| No paths | Recursively scan `~/.claude/projects/` and `~/.codex/sessions/` for `.jsonl` files modified in the last 7 days |
| File or directory paths | Replace default roots; read all ages unless `--days` is given |
| `--claude` / `--codex` | Select one default root; both flags select both roots |
| `--days N` | Include files modified within the last N × 24 hours, not individual event timestamps |
| `--all` | Ignore file age, overriding `--days` |
| `--demo` | Use only the built-in Horror Session |
| `--ttl 5m` / `--ttl 1h` | Set the cliff attribution threshold, not pricing (default `5m`) |
| `--json` | Emit a redacted JSON report instead of terminal output |
| `--no-color` | Disable ANSI colors; also respects `NO_COLOR` |
| `--export-hook [dir]` | Write the script and merge snippet to `dir` (default: current directory) |
| `--force` | Replace existing export files, never `.claude/settings.json` |
| `--help` / `--version` | Print usage or version |

[MIT](LICENSE) · Copyright 2026 Joshua
Built by [@joshuatraces](https://x.com/joshuatraces) · sharing real session cache drops and agent rework notes.
