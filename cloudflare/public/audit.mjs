// Self-contained so the worker needs no module fetch after going offline.
export async function audit(files,ttl,rates,fallback=[]){
  const result={turns:0,skipped:0,duplicates:0,capturedAt:0,input:0,read:0,output:0,cold:0,
    total:0n,gap:0n,missCost:0n,loopCost:0n,loopTokens:0,lateTokens:0,mechanical:0,premium:0,
    iterations:0,unknown:0,windowTokens:0,windowWaste:0,misses:[],loops:[],large:[],late:[],overkill:[],rows:[],groups:{},sessions:[]}
  const enc=new TextEncoder(), sessions=new Map()
  const valid=n=>Number.isSafeInteger(n)&&n>=0
  const stamp=t=>typeof t==='string'?Date.parse(t):valid(t)?new Date(t<1e11?t*1000:t).getTime():NaN
  function tier(model,codex){
    if(/opus/.test(model))return /opus-4-(?:[01]-|20)|opus-3|3-opus/.test(model)?'legacyOpus':'opus'
    if(/sonnet/.test(model))return 'sonnet'
    if(/haiku/.test(model))return 'haiku'
    if(/pro\b/.test(model))return 'pro'
    if(/5\.[45]/.test(model))return 'gpt54'
    if(/5\.[23]/.test(model))return 'gpt52'
    if(/gpt-5|codex/.test(model))return 'gpt5'
    result.unknown++
    return codex?(fallback[1]||'gpt5'):(fallback[0]||'sonnet')
  }
  function session(id){
    if(!sessions.has(id))sessions.set(id,{id:sessions.size+1,model:'',turns:[],calls:new Map(),events:[],ids:new Map(),epoch:0,queued:[]})
    return sessions.get(id)
  }
  function tool(s,b,row){
    const name=String(b.name||'').toLowerCase(), id=b.id??b.call_id
    let args=b.input??b.arguments??{}
    if(typeof args==='string')try{args=JSON.parse(args)}catch{args={cmd:args}}
    const cmd=String(args?.command??args?.cmd??args?.file_path??args?.path??JSON.stringify(args)).trim().replace(/\s+/g,' ')
    const bash=/^(bash|shell|exec_command|shell_command)$/.test(name)
    const kind=bash?'Bash':({read:'Read',glob:'Glob',grep:'Grep',edit:'Edit',write:'Write'})[name]
    const call={kind:typeof kind==='string'?kind:'Other',key:name+':'+cmd,prefix:name+':'+(bash?cmd.split(' ').slice(0,2).join(' '):cmd),
      light:/^(read|glob|grep)$/.test(name)||bash&&/^(?:ls|pwd|git status|git diff --stat|head|tail|wc)(?: |$)/.test(cmd)&&!/[;|&`$<>\n]/.test(String(args?.command??args?.cmd)),row}
    if(id!=null)s.calls.set(id,call)
    if(row)row.tools.push(call);else s.queued.push(call)
    s.events.push(call)
  }
  function response(s,b){
    const id=b.tool_use_id??b.call_id, call=s.calls.get(id), value=b.content??b.output??''
    const body=typeof value==='string'?value:Array.isArray(value)?value.map(x=>x?.text??'').join('\n'):JSON.stringify(value)
    const bytes=body.length>=4096?enc.encode(body).length:0
    if(bytes>=16384)result.large.push({session:s.id,turn:s.turns.length,bytes,kind:call?.kind??'Other',epoch:s.epoch})
    if(!call)return
    s.calls.delete(id)
    const code=b.exit_code??value?.exit_code??value?.metadata?.exit_code??/"exit_code"\s*:\s*(-?\d+)/.exec(body)?.[1]??/exit(?:ed with)? code[: ]+(-?\d+)/i.exec(body)?.[1]
    call.failed=b.is_error===true||Number(code)!==0&&Number.isFinite(Number(code))||b.is_error!==false&&code==null&&/(?:^|\n)\s*(?:error:|failed:|fatal:|traceback |exception:)/i.test(body)
    call.error=body.trim().slice(0,160).replace(/\d+/g,'#')
  }
  function ingest(s,x,time){
    const p=x.payload??x, m=x.message??p, type=p.type??x.type
    if(x.type==='compacted'||type==='context_compacted'||x.subtype==='compact_boundary'||x.isCompactSummary)s.epoch++
    const model=m.model??p.model??x.model
    if(typeof model==='string')s.model=model.toLowerCase()
    // Codex repeats the prior token_count when only rate-limit metadata changes.
    if(type==='token_count'&&p.info?.total_token_usage){
      const totals=JSON.stringify(p.info.total_token_usage)
      if(totals===s.lastTotals){result.duplicates++;return}
      s.lastTotals=totals
    }
    let u=m.usage??x.usage??p.info?.last_token_usage??p.last_token_usage
    if(!u&&('input_tokens' in p||'cached_input_tokens' in p))u=p
    const blocks=Array.isArray(m.content)?m.content:[p]
    let row
    if(u){
      const codex='cached_input_tokens' in u||type==='token_count'||s.codex||/gpt|codex/.test(s.model)
      const read=codex?u.cached_input_tokens??u.input_tokens_details?.cached_tokens??0:u.cache_read_input_tokens??0
      const hour=u.cache_creation?.ephemeral_1h_input_tokens??0
      const write=u.cache_creation_input_tokens??(hour+(u.cache_creation?.ephemeral_5m_input_tokens??0)), out=u.output_tokens??0, input=u.input_tokens??0
      if(![read,write,out,input,hour].every(valid)||hour>write||codex&&read>input||!(read+write+out+input)){result.skipped++;return}
      const uid=m.id??x.requestId, prev=uid&&s.ids.get(uid)
      if(prev){row=prev;result.duplicates++}
      else{
        row={time,model:s.model,key:tier(s.model,codex),codex,read,write,hour,out,fresh:codex?input-read:input,epoch:s.epoch,tools:s.queued,thinking:!!u.reasoning_output_tokens}
        for(const c of s.queued)c.row=row
        s.queued=[];s.turns.push(row)
        if(uid)s.ids.set(uid,row)
      }
    }
    for(const b of blocks){
      if(b?.type==='thinking'||b?.type==='redacted_thinking'){if(row)row.thinking=true}
      if(b?.type==='tool_use'||b?.type==='function_call')tool(s,b,row)
      if(b?.type==='tool_result'||b?.type==='function_call_output')response(s,b)
    }
  }
  for(const file of files){
    let id=Symbol(),tail=''
    const decoder=new TextDecoder()
    function line(raw){
      if(!raw.trim())return
      let x
      try{x=JSON.parse(raw)}catch{result.skipped++;return}
      if(!x||typeof x!=='object'||Array.isArray(x)){result.skipped++;return}
      const meta=x.type==='session_meta', key=x.sessionId??x.session_id??(meta?x.payload?.id:null)
      if(key)id=String(key)
      const s=session(id), time=stamp(x.timestamp??x.payload?.timestamp)
      if(meta)s.codex=true
      if(Number.isFinite(time))result.capturedAt=Math.max(result.capturedAt,time)
      try{ingest(s,x,time)}catch{result.skipped++}
    }
    for await(const chunk of file.stream()){
      const lines=(tail+decoder.decode(chunk,{stream:true})).split('\n')
      tail=lines.pop();for(const raw of lines)line(raw)
    }
    line(tail+decoder.decode())
  }
  const dot=(a,b)=>a.reduce((sum,n,i)=>sum+BigInt(n)*BigInt(b[i]),0n)
  for(const s of sessions.values()){
    let prev,high=[],light=[],cost=0n,hits=0,total=0
    const ends=new Map()
    function flushHigh(){
      if(high.length>=8){
        const tokens=high.reduce((n,t)=>n+t.size-80000,0)
        result.lateTokens+=tokens;result.late.push({session:s.id,turn:high[0].n,length:high.length,tokens})
      }
      high=[]
    }
    function flushLight(){
      if(light.length>=2){result.mechanical+=light.length;result.overkill.push({session:s.id,turn:light[0].n,length:light.length})}
      light=[]
    }
    for(const t of s.turns){
      t.n=++result.turns;t.local=(prev?.local??0)+1
      const rate=[...rates[t.key],rates[t.key][0]*2], tokens=[t.fresh,t.read,t.write-t.hour,t.out,t.hour]
      t.cost=dot(tokens,rate);t.size=t.fresh+t.read+t.write
      const cold=!prev, eligible=t.codex?t.fresh:t.write
      const excess=cold?0n:t.codex?BigInt(eligible)*BigInt(rate[0]-rate[1]):dot([0,-eligible,t.write-t.hour,0,t.hour],rate)
      if(cold)result.cold+=eligible
      const g=result.groups[t.key]??=[0,0,0,0,0]
      tokens.forEach((n,i)=>g[i]+=n)
      result.input+=t.size;result.read+=t.read;result.output+=t.out;result.total+=t.cost;result.gap+=excess
      hits+=t.read;total+=t.size;cost+=t.cost;ends.set(t.epoch,t.local)
      t.inWindow=t.time>result.capturedAt-18000000&&t.time<=result.capturedAt
      if(t.inWindow)result.windowTokens+=t.size+t.out
      let cause=cold?'Cold start':''
      if(prev&&prev.read>0&&t.read*2<=prev.read&&eligible-(t.codex?prev.fresh:prev.write)>=5000){
        const seconds=(t.time-prev.time)/1000
        cause=seconds>ttl?'TTL':prev.model!==t.model?'Model':prev.epoch!==t.epoch?'Compact':'Prefix?'
        result.misses.push({session:s.id,turn:t.n,cause,seconds:Number.isFinite(seconds)?seconds:null,from:prev.read,to:t.read,rebuilt:eligible,cost:excess,
          factor:rate[1]?Number((rate[t.codex?0:t.hour===t.write?4:2]/rate[1]).toFixed(2)):0})
        result.missCost+=excess
        t.rebuilt=eligible
        if(t.inWindow)result.windowWaste+=eligible
      }
      if(prev?.epoch!==t.epoch){flushHigh();flushLight()}
      if(t.size>100000)high.push(t);else flushHigh()
      const premium=['opus','legacyOpus','pro'].includes(t.key)
      if(premium)result.premium++
      if(premium&&!t.thinking&&t.out<120&&t.tools.length&&t.tools.every(c=>c.light))light.push(t);else flushLight()
      result.rows.push([s.id,t.n,t.key,t.fresh,t.read,t.write,t.out,String(t.cost),cause])
      prev=t
    }
    flushHigh();flushLight()
    if(prev)result.sessions.push({id:s.id,turns:s.turns.length,hits,total,cost})
    s.ends=ends
    let chain=[],last,seenRead=false
    const billed=new Set()
    function flushLoop(){
      if(chain.length>=3){
        let cost=0n,tokens=0
        for(const {row} of chain)if(row&&!billed.has(row)){
          billed.add(row);cost+=row.cost;tokens+=row.size+row.out
          if(row.inWindow)result.windowWaste+=row.size+row.out-(row.rebuilt??0)
        }
        result.loops.push({session:s.id,turn:chain[0].row?.n??0,length:chain.length,kind:chain[0].kind,blind:chain[0].kind==='Edit'&&!seenRead,cost,tokens})
        result.loopCost+=cost;result.loopTokens+=tokens
      }
      chain=[]
    }
    for(const c of s.events){
      const similar=last&&(last.key===c.key||last.prefix===c.prefix&&c.error&&last.error===c.error)
      if(!c.failed||!similar){
        if(c.failed&&last?.failed&&!similar&&last.kind===c.kind)result.iterations++
        flushLoop()
      }
      if(c.kind==='Read')seenRead=true
      if(c.failed)chain.push(c)
      last=c
    }
    flushLoop()
  }
  const list=[...sessions.values()]
  for(const item of result.large){
    item.carried=(list[item.session-1].ends.get(item.epoch)??item.turn)-item.turn
    item.tax=Math.ceil(item.bytes/4)*item.carried
  }
  result.largeCount=result.large.length
  result.large.sort((a,b)=>b.tax-a.tax||b.bytes-a.bytes).splice(10)
  result.hit=result.input?Math.round(10000*result.read/result.input)/100:0
  result.grade=['F','D','C','B','A'][[40,60,75,90].filter(n=>result.hit>=n).length]
  result.rules=[result.misses.length,result.loops.length,result.largeCount,result.late.length,result.mechanical,Number(result.gap>0n)]
  return result
}
