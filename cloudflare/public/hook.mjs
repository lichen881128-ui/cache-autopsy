const command='sh "$CLAUDE_PROJECT_DIR/.claude/anti-loop-guard.sh"'
export const settings=JSON.stringify({hooks:Object.fromEntries(['PreToolUse','PostToolUse','PostToolUseFailure'].map(event=>[event,[{matcher:'Bash|Edit|Write',hooks:[{type:'command',command}]}]]))},null,2)

// Never interpolate tool names, commands, arguments, paths or any other log strings.
export function hook(r){
  return `#!/bin/sh
# Merge the supplied hooks into .claude/settings.json after review. Requires Python 3.
# DRY_RUN=1 by default; set to 0 below after testing. Session-local, consecutive failures.
# Audit: ${r.loops.length} loop segments, ${r.largeCount} oversized results.
DRY_RUN=\$\{DRY_RUN:-1\} exec python3 - 3<&0 <<'PY'
`+String.raw`import json, os, sys, hashlib, fcntl, pathlib, shlex
x=json.load(os.fdopen(3))
dry=os.getenv('DRY_RUN')!='0'
event=x['hook_event_name']
tool=x['tool_name']
args=x['tool_input']
def digest(value): return hashlib.sha256(value.encode()).hexdigest()
root=pathlib.Path.home()/'.claude'/'cache-autopsy-state'
root.mkdir(parents=True,exist_ok=True,mode=0o700)
path=root/digest(x.get('session_id') or '')
cmd=args.get('command','')
marker='bash -o pipefail -c '
# Use the original command for matching a reviewed, wrapped invocation.
if cmd.startswith(marker) and 'CA_OUTPUT_LIMIT' in cmd:
    try: cmd=shlex.split(cmd)[6]
    except (ValueError,IndexError): pass
signature={**args,'command':cmd} if tool=='Bash' else args
key=digest(json.dumps([tool,signature],sort_keys=True))
with path.open('a+') as f:
    fcntl.flock(f,fcntl.LOCK_EX)
    f.seek(0)
    try: state=json.loads(f.read() or '{}')
    except json.JSONDecodeError: state={}
    count=state.get('count',0) if state.get('key')==key else 0
    if event=='PreToolUse':
        if count>=3:
            print('Three consecutive failures. Read the error and change approach.',file=sys.stderr)
            if not dry: sys.exit(2)
        if tool=='Bash' and cmd and not dry:
            # Ask before changing shell semantics. Drain the entire pipe; cap stdout + stderr.
            limit='import sys; d=sys.stdin.buffer; b=d.read(16385); lines=b.splitlines(True); sys.stdout.buffer.write(b"".join(lines[:200])[:16384]); print("\\n[CA_OUTPUT_LIMIT]") if len(lines)>200 or len(b)>16384 else None; sum(len(c) for c in iter(lambda:d.read(65536),b""))'
            wrapped=marker+shlex.quote('bash -c "$1" 2>&1 | python3 -c '+shlex.quote(limit))+' ca '+shlex.quote(cmd)
            print(json.dumps({'hookSpecificOutput':{'hookEventName':event,'permissionDecision':'ask','permissionDecisionReason':'Review Bash command with 200-line / 16 KiB cap; stderr merged.','updatedInput':{**args,'command':wrapped}}}))
    else:
        response=x.get('tool_response',{})
        code=response.get('exit_code') if isinstance(response,dict) else None
        if isinstance(code,str):
            try: code=int(code)
            except ValueError: code=None
        failed=(event=='PostToolUseFailure' or isinstance(response,dict) and response.get('is_error') is True
                or type(code) in (int,float) and code!=0)
        error=digest(json.dumps([x.get('error'),x.get('error_type'),response],sort_keys=True))
        if error!=state.get('error'): count=0
        f.seek(0); f.truncate()
        json.dump({'key':key,'error':error,'count':count+1 if failed else 0},f)
PY
`
}
