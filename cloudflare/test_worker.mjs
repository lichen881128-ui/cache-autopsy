import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync,readdirSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {Worker} from 'node:worker_threads'
import {spawnSync} from 'node:child_process'
import worker,{scoreboard} from './worker.mjs'
import {audit} from './public/audit.mjs'
import {engine} from './public/thread.mjs'
import {prices,cents,money} from './public/prices.mjs'
import {sample} from './public/sample.mjs'
import {hash,snapshot,merge,valid,diff} from './public/history.mjs'
import {draw,cell,csv,csvPreview,preview,markdown,summary,findings,plural,bottleneck} from './public/report.mjs'
import {hook,settings} from './public/hook.mjs'
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8')
const secret='/Users/secret-name/private-repo/sk-ant-xxx.jsonl $(echo INJECT) <img onerror=x>'
const leaks=/secret-name|private-repo|sk-ant-|INJECT|onerror|\.jsonl|\/Users\//
const time=n=>new Date(1700000000000+n*1000).toISOString()
const claude=(n,hit,write,content=[],model='claude-sonnet-4')=>({type:'assistant',timestamp:time(n),message:{model,usage:{input_tokens:10,output_tokens:50,cache_read_input_tokens:hit,cache_creation_input_tokens:write},content}})
const file=lines=>new File([lines.map(x=>typeof x==='string'?x:JSON.stringify(x)).join('\n')],secret)
const run=(lines,ttl=300)=>audit([file(lines)],ttl,prices)
const tool=(id,cmd,name='Bash')=>({type:'tool_use',id,name,input:{command:cmd}})
const response=(id,content,is_error=true)=>({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,is_error,content}]}})
const fixture=async i=>audit(sample(i),300,prices)
test('Claude: integer money, bad line, cold start, split assistant message, full read/write pricing',async()=>{
  const x=claude(1,0,10000);x.message.id='m'
  const r=await run([x,x,'{bad','null',claude(2,10000,0)])
  assert.equal(r.turns,2);assert.equal(r.duplicates,1);assert.equal(r.skipped,2);assert.equal(r.capturedAt,Date.parse(time(2)))
  assert.equal(r.cold,10000);assert.equal(r.misses.length,0);assert.equal(r.gap,0n)
  assert.equal(r.total,20n*3000n+100n*15000n+10000n*4050n)
  assert.equal(cents(4999999n),0n);assert.equal(money(5000000n),'$0.01');assert.equal(money(-1000000000n),'-$1.00')
})
test('Cliff threshold, 12.5×, TTL strictly over 300 or 3600, model, compact, residual',async()=>{
  const a=claude(0,10000,0),b=claude(300,5000,5000)
  assert.equal((await run([a,b])).misses[0].cause,'Prefix?')
  b.timestamp=time(301)
  const r=await run([a,b]);assert.equal(r.misses[0].cause,'TTL');assert.equal(r.misses[0].factor,12.5);assert.equal(r.missCost,17250000n)
  assert.equal((await run([a,{subtype:'compact_boundary'},b],3600)).misses[0].cause,'Compact')
  b.message.model='claude-opus-4-6'
  assert.equal((await run([a,b],3600)).misses[0].cause,'Model')
  assert.equal((await run([a,claude(400,5001,5000)])).misses.length,0)
  assert.equal((await run([a,claude(400,0,4999)])).misses.length,0)
  b.message.usage.cache_creation={ephemeral_1h_input_tokens:5000};b.timestamp=time(3601)
  const h=await run([a,b],3600);assert.equal(h.misses[0].cause,'TTL');assert.equal(h.misses[0].factor,20)
})
test('Codex nested last usage only, cache included in input, 10×, matching function results and exit status',async()=>{
  const lines=[{type:'session_meta',payload:{id:'s'}},{type:'turn_context',payload:{model:'gpt-5-codex'}}]
  for(let i=0;i<3;i++)lines.push({type:'response_item',payload:{type:'function_call',call_id:i,name:'exec_command',arguments:JSON.stringify({cmd:secret})}},
    {type:'event_msg',timestamp:time(i),payload:{type:'token_count',info:{total_token_usage:{input_tokens:999999+i},last_token_usage:{input_tokens:10000,cached_input_tokens:i?0:10000,output_tokens:1}}}},
    {type:'response_item',payload:{type:'function_call_output',call_id:i,output:'Process exited with code 1\n'+secret}})
  lines.push(lines.at(-2))
  const r=await run(lines);assert.equal(r.duplicates,1);assert.equal(r.input,30000);assert.equal(r.read,10000);assert.equal(r.misses[0].factor,10);assert.equal(r.gap,22500000n)
  assert.equal(r.loops[0].length,3);assert.equal(r.loopCost,r.total);assert.equal(r.loopTokens,30003)
  assert.doesNotMatch(JSON.stringify(r,(_,v)=>typeof v==='bigint'?String(v):v),leaks)
})
test('Same error signature vs normal debugging, success reset and blind edit',async()=>{
  const make=(same,kind='Bash')=>[0,1,2].flatMap(i=>[claude(i,1,1,[tool(i,kind==='Edit'?secret:'npm test '+i,kind)]),response(i,same?'fatal: identical':['one','two','three'][i])])
  const r=await run(make(false));assert.equal(r.loops.length,0);assert.equal(r.iterations,2)
  assert.equal((await run(make(true))).loops.length,1)
  assert.equal((await run(make(true,'Edit'))).loops[0].blind,true)
  const a=make(true);a[3]=response(1,'ok',false);assert.equal((await run(a)).loops.length,0)
})
test('Oversized UTF-8 output tax stops at compression, top ten only',async()=>{
  const lines=[claude(0,0,1),...Array.from({length:12},(_,i)=>response(i,'界'.repeat(5500+i))),claude(1,0,1),{type:'compacted'},claude(2,0,1)]
  const r=await run(lines);assert.equal(r.large.length,10);assert.equal(r.largeCount,12);assert.equal(r.large[0].carried,1);assert.equal(r.large[0].tax,Math.ceil(5511*3/4))
})
test('Late compression needs eight consecutive turns; premium probes exclude thinking',async()=>{
  const lines=Array.from({length:8},(_,i)=>claude(i,110000,0,[tool(i,secret,'Read'),...(i>1?[{type:'thinking'}]:[])],'claude-opus-4-6'))
  const r=await run(lines);assert.equal(r.lateTokens,8*(110000+10-80000));assert.equal(r.mechanical,2);assert.equal(r.premium,8)
  assert.equal((await run(lines.slice(1))).lateTokens,0)
  assert.equal((await run([lines[0]])).mechanical,0)
})
test('Calibrated horror, healthy, cliff and loop samples; no cross-file attribution',async()=>{
  const horror=await fixture(0)
  assert.equal(horror.grade,'F');assert.ok(horror.gap>=10000000000n)
  const causes=new Set(horror.misses.map(m=>m.cause))
  for(const k of ['TTL','Model','Compact','Prefix?'])assert.ok(causes.has(k),`missing ${k}`)
  assert.ok(horror.loops.some(l=>l.kind==='Edit'&&l.blind&&l.length>=3))
  assert.ok(horror.largeCount>=1)
  assert.equal(bottleneck(horror).title,'TTL cliffs')
  assert.equal((await fixture(1)).misses.length,0);assert.equal((await fixture(2)).misses[0].cause,'TTL')
  const r=await fixture(3);assert.equal(r.largeCount,1);assert.equal(r.loops[0].length,4)
  const pair=await audit([file([claude(1,10000,0)]),file([claude(500,0,10000)])],300,prices)
  assert.equal(pair.sessions.length,2);assert.equal(pair.gap,0n)
})
test('PNG canvas exclusively paints numerical aggregates for both themes, never arbitrary input',async()=>{
  const r=await run([claude(1,80000,0,[tool(0,secret)],secret),response(0,secret.repeat(500)),claude(600,0,80000)])
  r.title=secret;r.misses[0].label=secret
  const painted=[],ctx={fillText:(...x)=>painted.push(x),fillRect(){}}
  for(const light of [false,true]){
    const c=draw({getContext:()=>ctx},r,{before:51,after:84,saved:5n,text:secret},light)
    assert.equal(c.width,1200);assert.equal(c.height,675)
  }
  const textDump=JSON.stringify(painted)
  assert.doesNotMatch(textDump,leaks)
  assert.match(textDump,/TTL/)
  assert.match(textDump,/GRADE [ABCDF]/)
  assert.match(textDump,/1 oversized result/)
  assert.match(textDump,/1 cliff/)
  assert.match(textDump,/cacheautopsy\.dkvv\.click/)
  assert.match(textDump,/API list-price estimate/)
  assert.equal(plural(1,'loop'),'1 loop');assert.equal(plural(3,'loop'),'3 loops');assert.equal(plural(1,'oversized result'),'1 oversized result')
  for(const text of [csv(r),markdown(r),hook(r),findings(r),summary(r),JSON.stringify(await snapshot(r))])assert.doesNotMatch(text,leaks)
})
test('CSV sanitizes invisible, full-width, control and quote boundaries, preview never mutates full export',async()=>{
  for(const s of ['\u200b ＝bad','\ufeff\t＋sum','\r\n-1','　＠foo','\u2066 =cmd'])assert.ok(cell(s).startsWith(`"'`))
  assert.equal(cell('x"y'),'"x""y"')
  const r=await fixture(3);r.rows=Array(5000).fill(r.rows[0]);const full=csv(r)
  assert.ok(preview(full).length<25000);assert.equal(full.split('\r\n').length,5001)
  assert.match(markdown(r),/not a bill/);assert.equal(markdown(r).split('\n- ').length,4)
})
test('Hook shell: review default, failure streak, reset, capped Bash wrapper, never interpolates logs',async t=>{
  const home=mkdtempSync(fileURLToPath(new URL('.hook-',import.meta.url)));t.after(()=>rmSync(home,{recursive:true,force:true}))
  const script=hook(await fixture(3));assert.equal(Object.keys(JSON.parse(settings).hooks).length,3)
  const invoke=(event,cmd='printf hello',dry='0')=>spawnSync('sh',['-c',script],{encoding:'utf8',env:{...process.env,HOME:home,DRY_RUN:dry},input:JSON.stringify({session_id:secret,hook_event_name:event,tool_name:'Bash',tool_input:{command:cmd}})})
  for(let i=0;i<3;i++)assert.equal(invoke('PostToolUseFailure').status,0)
  assert.equal(invoke('PreToolUse').status,2);assert.equal(invoke('PreToolUse','printf hello','1').status,0)
  assert.equal(invoke('PostToolUse').status,0);assert.equal(invoke('PreToolUse').status,0)
  const out=JSON.parse(invoke('PreToolUse',`printf '%20000s' test`).stdout).hookSpecificOutput
  assert.equal(out.permissionDecision,'ask')
  const capped=spawnSync('bash',['-c',out.updatedInput.command],{encoding:'utf8'})
  assert.equal(capped.status,0);assert.match(capped.stdout,/CA_OUTPUT_LIMIT/);assert.ok(capped.stdout.length<16500)
})
const memory=()=>{const a=new Map();return {getItem:k=>a.get(k),setItem:(k,v)=>a.set(k,v),a}}
test('Snapshots: 4, dual-key dedup, imported old anchor and baseline retained across tabs',async()=>{
  const s=memory(),a=await snapshot(await fixture(1)),b=await snapshot(await fixture(3))
  assert.ok(valid(a));assert.ok(!valid({...a,extra:secret}));assert.ok(!valid({...a,groups:{invalid:[1]}}))
  const newer=Array.from({length:5},(_,i)=>({...a,capturedAt:a.capturedAt+(i+10)*86400000}))
  merge(s,newer);merge(s,[a],a)
  const old={...b,capturedAt:a.capturedAt-86400000}
  const list=merge(s,[old,old],a);assert.equal(list.length,4);assert.ok(list.some(x=>x.capturedAt===a.capturedAt));assert.ok(diff(list,a))
  const other=memory();merge(other,[a]);assert.equal(merge(other,[b,b]).length,2);assert.equal(merge(other,[old]).length,3)
})
test('Diff uses current fixed prices on both sides, 7 days inclusive, no client clock fallback',async()=>{
  const a=await snapshot(await fixture(2)),b={...a,capturedAt:a.capturedAt+604800000}
  const changed={...prices,sonnet:[6000,600,7500,30000]}
  assert.equal(diff([a,b],b,changed).saved,0n);assert.equal(diff([a],{...b,capturedAt:b.capturedAt+1}),null)
  assert.equal((await run([{usage:{input_tokens:1}}])).capturedAt,0)
})
function database(t){
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());sql.exec(read('schema.sql'));sql.exec(read('schema.sql'))
  return {sql,prepare(q){const stmt=sql.prepare(q);return {first:()=>stmt.get(),all:()=>({results:stmt.all()}),bind:(...args)=>({run:()=>stmt.run(...args)})}}}
}
function api(db,path,body,token,admin){
  return worker.fetch(new Request('https://test'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify(body)}),{DB:db,ADMIN_TOKEN:admin})
}
const runEvent={event:'run',real:true,session_hash:'a'.repeat(64),audit_id:'b'.repeat(64),run_type:'initial',session_bucket:'1',turn_bucket:'2-10',rules_hit:[1,2,3,4,5,6]}
test('SQLite telemetry: UTC starts dedup, non-real excluded, adoption allowlist, Bearer fails closed',async t=>{
  const db=database(t),post=b=>api(db,'/api/telemetry',b)
  for(const token of [undefined,'','  '])assert.equal((await api(db,'/ops/scoreboard',undefined,token,token)).status,401)
  assert.equal((await api(db,'/ops/scoreboard',undefined,'x','y')).status,401)
  assert.equal((await api(db,'/ops/scoreboard',undefined,'y','y')).status,200)
  for(const extra of [{real:false},{demo:true},{self_test:true},{exported_action:'csv'},{exported_action:'settings'}])assert.equal((await post({...runEvent,...extra})).status,400)
  for(let i=0;i<2;i++)await post({...runEvent,event:'start'})
  assert.equal(db.sql.prepare('SELECT count(*) n FROM ca_runs').get().n,1)
  await post(runEvent);assert.equal((await scoreboard(db)).adopted,0)
  for(const exported_action of ['hook','png'])assert.equal((await post({...runEvent,exported_action})).status,200)
  const row=await scoreboard(db);assert.equal(row.real_audits,1);assert.equal(row.adoption_pct,100);assert.equal(row.returned,0)
})
test('SQLite return window is elapsed seconds, not calendar days; feedback dedup and model pricing',async t=>{
  const db=database(t)
  for(const delta of [86399,86400,604800,604801]){
    db.sql.exec(`INSERT INTO ca_runs(session_hash,audit_id,run_type,created_at) VALUES('${delta}','old','initial',unixepoch()-${delta}),('${delta}','new','recheck_diff',unixepoch())`)
  }
  assert.equal((await scoreboard(db)).returned,2)
  const bug={agent_client:'Codex',rule_name:'Parser',expected:'Detected',actual:'Missing usage'}
  for(let i=0;i<2;i++)await api(db,'/api/feedback',bug)
  assert.equal((await scoreboard(db)).bugs,1);assert.equal((await api(db,'/api/feedback',{...bug,actual:secret})).status,400)
  db.sql.exec("INSERT INTO ca_pricing(model_id,input,cache_read,cache_write,output) VALUES('sonnet',4000,400,5000,16000)")
  assert.equal((await (await api(db,'/api/model-pricing')).json()).sonnet[0],4000)
})
test('Chrome OG and direct assets, privacy-safe UI, four footer destinations, zero external fonts/CDN',()=>{
  const png=readFileSync(new URL('public/og.png',import.meta.url));assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');assert.equal(png.subarray(12,16).toString(),'IHDR');assert.equal(png.readUInt32BE(16),1200);assert.equal(png.readUInt32BE(20),630);assert.ok(png.length>10000)
  const html=read('public/index.html');assert.match(html,/name="description"/);assert.ok(html.includes('https://cache-autopsy.flowwatchdog-hq.workers.dev/og.png'))
  assert.ok(html.includes('class="gh-link" href="https://github.com/lichen881128-ui/cache-autopsy"'))
  assert.ok(html.includes('npx github:lichen881128-ui/cache-autopsy'))
  assert.match(html,/<details[^>]*class="privacy-details"/)
  for(const host of ['audits','cwlog','rdsleak','ddaudit'])assert.ok(html.includes(`https://${host}.dkvv.click/`))
  assert.doesNotMatch(html,/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|unpkg\.com|cdnjs\./i)
  assert.doesNotMatch(read('public/style.css'),/@import|https?:\/\//i)
  assert.doesNotMatch(read('public/app.mjs'),/innerHTML|outerHTML/)
})
test('Lazy worker recovers after crash',async()=>{
  let n=0
  const compute=engine(()=>{n++;return {terminate(){},postMessage(){if(n===1)this.onerror();else this.onmessage({data:{result:42}})}}})
  assert.equal(n,0);await assert.rejects(compute());assert.equal(await compute(),42);assert.equal(n,2)
})
test('UI offline drop, sample isolation, change invalidation, real start before parse, adoption and Blob revocation',async t=>{
  const el={},events=[],network=[],store=memory(),clipboard=[]
  const node=()=>({dataset:{},classList:{remove(){},toggle(){}},setAttribute(){},click(){},selectedIndex:0,getContext:()=>({fillText(){},fillRect(){}}),toBlob:cb=>cb(new Blob(['png']))})
  const $=id=>el[id]??=node();$('type').value='hook';$('ttl').value='300';$('results').hidden=true
  const browser={onLine:false,clipboard:{writeText:async s=>clipboard.push(s)}}
  const mocks={document:{getElementById:$,createElement:node},window:{addEventListener(){}},localStorage:store,navigator:browser,
    fetch:async(_,init)=>{const b=JSON.parse(init.body);network.push(b);events.push(b.event);return {ok:true}},
    Worker:class {
      constructor(){events.push('create')}
      addEventListener(k,f){this[k]=f}removeEventListener(k){delete this[k]}
      async postMessage(args){events.push('parse');const result=await audit(...args);this.message?.();this.onmessage({data:{result}})}
      terminate(){}
    }}
  for(const [k,v] of Object.entries(mocks)){
    const orig=Object.getOwnPropertyDescriptor(globalThis,k);Object.defineProperty(globalThis,k,{value:v,configurable:true})
    t.after(()=>{if(orig)Object.defineProperty(globalThis,k,orig);else delete globalThis[k]})
  }
  const revoke=URL.revokeObjectURL;t.mock.method(URL,'revokeObjectURL',u=>{events.push('revoke');revoke(u)})
  await import('./public/app.mjs?ui');assert.deepEqual(events,[])
  assert.match($('command').textContent,/Desktop\/claude-logs/)
  $('kind').selectedIndex=1;$('kind').onchange();assert.match($('command').textContent,/Desktop\/codex-logs/)
  $('cmdFind').onclick();assert.match($('command').textContent,/find "\$HOME\/\.codex\/sessions"/)
  $('cmdDesktop').onclick();$('kind').selectedIndex=0;$('kind').onchange()
  browser.onLine=true;await $('demo').onclick();await $('copy').onclick();assert.equal(store.a.size,0);assert.equal(network.length,0);assert.deepEqual(events,['create','parse','revoke'])
  assert.equal($('kpiGrade').textContent,'Grade F');assert.match($('kpiWaste').textContent,/^\$\d+/);assert.equal($('kpiWorst').textContent,'TTL cliffs')
  browser.onLine=false
  const select=f=>{const input=$('files');input.value='fake';input.files=[f];input.onchange({target:input});assert.equal(input.value,'');assert.equal($('results').hidden,true);assert.ok($('copy').disabled);assert.equal($('report').textContent,'');assert.equal($('kpiWaste').textContent,'');assert.equal($('kpiWorst').textContent,'')}
  const f=n=>new File([JSON.stringify(claude(n,10000,0,[tool(1,secret)]))], 'private.jsonl')
  $('aDrop').ondrop({preventDefault(){},dataTransfer:{files:[f(0)]}});await $('run').onclick();assert.equal($('results').hidden,false)
  select(f(90000));await $('run').onclick();await $('copy').onclick();await $('png').onclick();assert.match($('diff').textContent,/month/);assert.equal(network.length,0)
  browser.onLine=true;events.length=0;select(new File(['{bad'],'bad.jsonl'));await $('run').onclick();assert.deepEqual(events,['start','parse']);assert.equal(network[0].real,true)
  select(f(180000));await $('run').onclick();await $('copy').onclick();assert.equal(network.length,3);assert.equal(network[2].exported_action,'hook')
  $('download').onclick()
  for(const type of ['markdown','csv']){
    $('type').value=type;$('type').onchange();await $('copy').onclick();$('download').onclick()
    assert.equal(network.length,3)
  }
  assert.doesNotMatch(JSON.stringify(network),leaks)
  select(new File([],'empty.jsonl'));await $('run').onclick();assert.equal(network.length,3)
})
test('P1.1: reversed files of one session use chronological cold start and TTL',async()=>{
  const part=(n,h,w)=>file([{...claude(n,h,w),timestamp:1700000000+n,sessionId:'same'}])
  const r=await audit([part(400,0,10000),part(0,10000,0)],300,prices)
  assert.equal(r.cold,0);assert.equal(r.gap,34500000n);assert.equal(Number(r.gap)/1e9,0.0345)
  assert.deepEqual(r.misses.map(m=>[m.cause,m.seconds]),[['TTL',400]])
})
const cumulative=(total_token_usage,last_token_usage)=>({type:'event_msg',payload:{type:'token_count',info:{total_token_usage,last_token_usage}}})
test('P1.2: Codex total-only records bill nonnegative deltas',async()=>{
  const r=await run([cumulative({input_tokens:100,cached_input_tokens:20,output_tokens:5}),cumulative({input_tokens:250,cached_input_tokens:80,output_tokens:12})])
  assert.deepEqual([r.turns,r.input,r.read,r.output],[2,250,80,12]);assert.deepEqual(r.rows[1].slice(3,7),[90,60,0,7])
})
test('Counter reset rebases every field, including when only cache drops',async()=>{
  for(const input_tokens of [12000,52000]){
    const r=await run([cumulative({input_tokens:50000,cached_input_tokens:40000,output_tokens:8}),
      cumulative({input_tokens,cached_input_tokens:0,output_tokens:10}),cumulative({input_tokens:input_tokens+100,cached_input_tokens:20,output_tokens:11})])
    assert.deepEqual(r.rows.map(x=>x.slice(3,7)),[[10000,40000,0,8],[input_tokens,0,0,10],[80,20,0,1]])
  }
})
test('Mixed tool results include base64, URLs and opaque objects in carried UTF-8 tax',async()=>{
  const data='A'.repeat(20480)
  for(const block of [{type:'image',source:{data}},{type:'image_url',image_url:{url:data}},{type:'other',data}]){
    const r=await run([claude(0,0,1),response(1,[{type:'text',text:'图'},block],false),claude(1,0,1)])
    const bytes=Buffer.byteLength('图\n'+JSON.stringify(block))
    assert.equal(r.largeCount,1);assert.equal(r.large[0].bytes,bytes);assert.equal(r.large[0].tax,Math.ceil(bytes/4))
  }
})
test('OpenAI request fragments maximize inclusive input and cache independently',async()=>{
  const r=await run([[10000,0],[10000,8000],[9000,7000]].map(([input_tokens,cached_input_tokens])=>({requestId:'r',model:'gpt-5',usage:{input_tokens,cached_input_tokens}})))
  assert.deepEqual([r.turns,r.input,r.read,r.rows[0][3],r.total],[1,10000,8000,2000,3500000n])
})
test('Conditional prices refresh fetches full ESM and never appends to asset errors',async t=>{
  const req=new Request('https://test/prices.mjs',{headers:{'If-None-Match':'*','If-Modified-Since':time(1)}})
  const env={DB:database(t),ASSETS:{fetch:r=>r.headers.has('If-None-Match')||r.headers.has('If-Modified-Since')?new Response(null,{status:304}):new Response(read('public/prices.mjs'))}}
  const res=await worker.fetch(req,env);assert.equal(res.status,200)
  const source=await res.text();assert.match(source,/Object.assign\(prices,/)
  const mod=await import('data:text/javascript,'+encodeURIComponent(source));assert.ok(mod.prices.sonnet)
  env.ASSETS.fetch=()=>new Response('missing',{status:404})
  const missing=await worker.fetch(req,env);assert.equal(missing.status,404);assert.equal(await missing.text(),'missing')
})
test('Same Claude session separates main, sidechains and individual agents',async()=>{
  const files=[[null,false],[null,true],['a',true],['b',true]].map(([agentId,isSidechain],i)=>file([{
    ...claude(i,i?0:40000,i?20000:0,[],i?'claude-haiku':'claude-sonnet'),sessionId:'s',agentId,isSidechain}]))
  const r=await audit(files,300,prices)
  assert.deepEqual([r.sessions.length,r.misses.length,r.gap,r.cold],[4,0,0n,60000])
})
test('Codex token_count before function_call attributes all three failed turns',async()=>{
  const r=await run([1,2,3].flatMap(i=>[cumulative({input_tokens:i*100}),
    {payload:{type:'function_call',name:'exec_command',id:'item'+i,call_id:i,arguments:'{"cmd":"make"}'}},
    {payload:{type:'function_call_output',call_id:i,output:'Process exited with code 1'}}]))
  assert.deepEqual(r.sessions[0].tools,[[1,'Bash'],[2,'Bash'],[3,'Bash']]);assert.equal(r.loops[0].length,3)
  assert.equal(r.loopCost,r.total);assert.equal(r.loopTokens,300)
})
test('o3-pro recognizes nested cached tokens without Codex metadata',async()=>{
  const r=await run([{model:'o3-pro',usage:{input_tokens:10000,input_tokens_details:{cached_tokens:8000}}}])
  assert.deepEqual(r.rows[0].slice(2,5),['pro',2000,8000]);assert.equal(r.input,10000)
})
test('Undated Opus 4.0 and 4.1 use legacy prices',async()=>{
  const r=await run(['claude-opus-4-0','claude-opus-4-1'].map((model,i)=>claude(i,0,0,[],model)))
  assert.deepEqual(r.rows.map(x=>x[2]),['legacyOpus','legacyOpus']);assert.equal(r.total,7800000n)
})
function hookState(t){
  const home=mkdtempSync(fileURLToPath(new URL('.hook-',import.meta.url)));t.after(()=>rmSync(home,{recursive:true,force:true}))
  const dir=home+'/.claude/cache-autopsy-state',script=hook({loops:[],largeCount:0})
  const invoke=(tool_response,session_id='s')=>spawnSync('sh',['-c',script],{env:{...process.env,HOME:home,DRY_RUN:'0'},input:JSON.stringify({session_id,tool_name:'Edit',tool_input:{},hook_event_name:tool_response?'PostToolUse':'PreToolUse',tool_response})}).status
  return {invoke,path:()=>dir+'/'+readdirSync(dir)[0]}
}
test('Hook handles null session IDs',t=>{
  const {invoke}=hookState(t);assert.equal(invoke({},null),0)
})
test('Hook rebuilds truncated state on next result',t=>{
  const {invoke,path}=hookState(t);assert.equal(invoke({}),0);writeFileSync(path(),'{')
  assert.equal(invoke({exit_code:1}),0);assert.equal(JSON.parse(readFileSync(path(),'utf8')).count,1)
})
test('Hook only counts numeric nonzero status or explicit error',t=>{
  const {invoke,path}=hookState(t)
  for(const code of [null,'0','unknown',0,1,'-2']){
    assert.equal(invoke({exit_code:code}),0);assert.equal(JSON.parse(readFileSync(path(),'utf8')).count,[1,'-2'].includes(code)?1:0)
  }
  for(let i=0;i<3;i++)assert.equal(invoke({is_error:true}),0)
  assert.equal(invoke(),2)
})
test('Large PNG labels respect right inset including cliff totals',()=>{
  const labels=[],ctx={fillRect(){},fillText:(...args)=>labels.push(args)}
  draw({getContext:()=>ctx},{hit:100,gap:10n**25n,turns:1e12,loops:[],largeCount:1e10,misses:Array(100000).fill({cause:'TTL'})})
  assert.ok(labels.some(([text,x])=>text==='100,000 cliffs'&&x===848))
  for(const [,x,,width] of labels)assert.ok(x+width<=1136&&width>=40)
})
test('Fractional Unix seconds preserve milliseconds',async()=>{
  const r=await run([{...claude(0,0,1),timestamp:1700000000.125}]);assert.equal(r.capturedAt,1700000000125)
})
test('Anonymous history header does not take session S1',async()=>{
  const r=await run([{type:'file-history-snapshot'},{...claude(0,0,1),sessionId:'real'},response(1,'x'.repeat(20480)),{...claude(1,0,1),sessionId:'real'}])
  assert.deepEqual([r.sessions[0].id,r.rows[0][0],r.large[0].session,r.large[0].carried],[1,1,1,1])
})
test('P1.3: cumulative key order cannot duplicate the last usage',async()=>{
  const a={input_tokens:100,cached_input_tokens:20,output_tokens:5}
  const r=await run([cumulative(a,a),cumulative(Object.fromEntries(Object.entries(a).reverse()),a)])
  assert.deepEqual([r.turns,r.duplicates,r.input],[1,1,100])
})
test('P1.4: streaming request and message aliases retain final usage once',async()=>{
  const lines=[1,1001,5].map((n,i)=>{
    const x=claude(i,20,0);x.message.usage.output_tokens=n
    if(i<2)x.requestId='r';if(i)x.message.id='m'
    return x
  })
  const r=await run(lines);assert.deepEqual([r.turns,r.output,r.read,r.duplicates],[1,1001,20,2])
})
const editInput=old_string=>({file_path:'B',old_string,new_string:'replacement'})
const edits=(args,errors,failed=true)=>args.flatMap((arg,i)=>[claude(i,0,1,[{type:'tool_use',id:i,name:'Edit',input:editInput(arg)}]),response(i,errors[i],failed)])
test('P1.5: Edit iterations and Hook require matching parameters AND errors',async t=>{
  const same=['A','A','A'],different=['A','B','C']
  for(const lines of [edits(different,same),edits(same,different)]){
    const r=await run(lines);assert.equal(r.loops.length,0);assert.equal(r.iterations,2)
  }
  const r=await run(edits(same,same));assert.equal(r.loops.length,1)
  const home=mkdtempSync(fileURLToPath(new URL('.hook-',import.meta.url)));t.after(()=>rmSync(home,{recursive:true,force:true}))
  const invoke=(arg,error)=>spawnSync('sh',['-c',hook(r)],{env:{...process.env,HOME:home,DRY_RUN:'0'},input:JSON.stringify({session_id:'s',tool_name:'Edit',tool_input:editInput(arg),hook_event_name:error?'PostToolUseFailure':'PreToolUse',error})}).status
  for(const arg of different)assert.equal(invoke(arg,'not found'),0)
  assert.equal(invoke('C'),0)
  for(const error of different)assert.equal(invoke('C',error),0)
  assert.equal(invoke('C'),0)
  for(let i=0;i<2;i++)assert.equal(invoke('C','C'),0)
  assert.equal(invoke('C'),2);assert.equal(invoke('D'),0)
})
test('P1.6: explicit success beats exit-code prose',async()=>{
  assert.equal((await run(edits(['a','a','a'],Array(3).fill('Exit code 1'),false))).loops.length,0)
})
test('P1.7: Read only covers its own Edit path',async()=>{
  for(const file_path of ['A','B']){
    const read={type:'tool_use',name:'Read',input:{file_path},id:'read'}
    const r=await run([claude(-1,0,0,[read]),response('read','ok',false),...edits(['a','a','a'],['x','x','x'])])
    assert.equal(r.loops[0].blind,file_path==='A')
  }
})
test('P1.8: blended 5m and 1h cliff factor',async()=>{
  const b=claude(400,0,10000);b.message.usage.cache_creation={ephemeral_5m_input_tokens:5000,ephemeral_1h_input_tokens:5000}
  const r=await run([claude(0,10000,0),b]);assert.equal(r.misses[0].factor,16.25);assert.equal(r.gap,45750000n)
})
const auditId=s=>hash([runEvent.session_hash,s.fingerprint,s.capturedAt])
test('P1.9: independent session permutations share fingerprint and audit ID',async()=>{
  const a=file([claude(1,10,0),claude(2,20,0)]),b=file([claude(3,30,0)])
  const x=await snapshot(await audit([a,b],300,prices)),y=await snapshot(await audit([b,a],300,prices))
  assert.equal(x.fingerprint,y.fingerprint);assert.equal(await auditId(x),await auditId(y))
})
test('P1.10: trailing non-billable records cannot create a Diff or return',async t=>{
  const a=claude(0,10,0),x=await snapshot(await run([a])),y=await snapshot(await run([a,{timestamp:time(90000)},{timestamp:time(90001),usage:{input_tokens:-1}}]))
  assert.equal(x.capturedAt,y.capturedAt);assert.equal(await auditId(x),await auditId(y));assert.equal(diff(merge(memory(),[x,y])),null)
  const db=database(t)
  await api(db,'/api/telemetry',{...runEvent,audit_id:await auditId(x)})
  db.sql.exec('UPDATE ca_runs SET created_at=unixepoch()-90000')
  await api(db,'/api/telemetry',{...runEvent,audit_id:await auditId(y),run_type:'recheck_diff'})
  const row=await scoreboard(db);assert.equal(row.real_audits,1);assert.equal(row.returned,0)
})
test('P1.11: no adoption for new CSV/Markdown or historical Markdown',async t=>{
  const db=database(t)
  for(const exported_action of ['markdown','csv'])assert.equal((await api(db,'/api/telemetry',{...runEvent,exported_action})).status,400)
  db.sql.exec("INSERT INTO ca_runs(session_hash,audit_id,run_type,exported_action) VALUES('old','old','initial','markdown')")
  assert.equal((await scoreboard(db)).adopted,0)
  for(const [i,exported_action] of ['png','hook'].entries()){
    await api(db,'/api/telemetry',{...runEvent,session_hash:String(i).repeat(64),exported_action})
    assert.equal((await scoreboard(db)).adopted,i+1)
  }
})
test('P1.12: preview reads only a prefix of 500,000 rows; export stays complete',()=>{
  let reads=0
  const rows=new Proxy(Array(500000).fill([1,2,'sonnet',4,5,6,7,8,'']),{get(a,k){if(/^\d+$/.test(String(k)))assert.ok(++reads<=200);return a[k]}})
  const prefix=csvPreview({rows});assert.match(prefix,/Preview only/);assert.ok(reads>=100&&prefix.length<25000)
  assert.equal(csv({rows:Array(500).fill([1])}).split('\r\n').length,501)
})
test('100 MB / 50,000 lines streamed across 20 files in an isolated worker under two seconds',async t=>{
  const make=(obj,n)=>{const s=JSON.stringify(obj);return s.padEnd(n-1,' ')+'\n'}
  const part=make(claude(0,0,80000),2000)+make(claude(1,80000,0),2000)+make(claude(501,0,80000),2000)+make({usage:{cached_input_tokens:100,input_tokens:200,output_tokens:3},model:'gpt-5'},2000)+make('{broken',2000).replace('"{broken"','{broken  ')
  const loops=Array.from({length:6},(_,i)=>make(claude(i,80000,0,[tool(i,'npm test')]),2000)+make(response(i,'Error: failed'),2000)).join('')
  const giant=make(response(77,'X'.repeat(50000)),52000)
  const filler=make(claude(800,80000,20,[{type:'text',text:'x'.repeat(1650)}]),2000)
  const data=part+loops+giant+filler.repeat(2432)+Array.from({length:50},()=>make(claude(900,100,0),1000)).join('')
  const files=Array.from({length:20},()=>new Blob([data]));assert.equal(files[0].size,5000000)
  const start=performance.now()
  const w=new Worker(`const {parentPort}=require('node:worker_threads');const audit=${audit.toString()};parentPort.once('message',async a=>parentPort.postMessage(await audit(...a)))`,{eval:true})
  t.after(()=>w.terminate())
  const r=await new Promise((resolve,reject)=>{w.once('message',resolve);w.once('error',reject);w.postMessage([files,300,prices])})
  const ms=performance.now()-start;t.diagnostic(`100 MB / 50k rows: ${ms.toFixed(1)} ms including startup and transfer`)
  assert.equal(r.skipped,20);assert.equal(r.loops.length,20);assert.equal(r.largeCount,20);assert.equal(r.misses.length,20);assert.ok(ms<2000)
})
