import {prices} from './public/prices.mjs'
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
const invalid=()=>json({error:'Invalid payload'},400)
const id=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
export async function scoreboard(db){
  const row=await db.prepare(`WITH recent AS (
    SELECT * FROM ca_runs WHERE created_at BETWEEN unixepoch()-604800 AND unixepoch()
  ), runs AS (
    SELECT r.*, (SELECT min(h.created_at) FROM ca_runs h WHERE h.session_hash=r.session_hash AND h.run_type!='start') first_at
    FROM recent r WHERE run_type!='start'
  ) SELECT (SELECT count(DISTINCT session_hash) FROM recent) starters,
    count(DISTINCT session_hash) activated, count(*) real_audits,
    count(DISTINCT CASE WHEN exported_action IN ('hook','png') THEN session_hash END) adopted,
    count(DISTINCT CASE WHEN created_at-first_at BETWEEN 86400 AND 604800 AND run_type='recheck_diff' THEN session_hash END) returned,
    (SELECT count(*) FROM ca_bug_reports WHERE created_at BETWEEN unixepoch()-604800 AND unixepoch()) bugs FROM runs`).first()
  const pct=(n,d)=>d?100*n/d:0
  const activation_pct=pct(row.activated,row.starters), adoption_pct=pct(row.adopted,row.activated), return_pct=pct(row.returned,row.activated)
  return {...row,activation_pct,adoption_pct,return_pct,passed:activation_pct>=35&&row.real_audits>=120&&adoption_pct>=30&&return_pct>=22&&row.bugs>=3}
}
async function telemetry(db,b){
  if(!b||b.real!==true||b.demo||b.sample||b.self_test||!id(b.session_hash))return invalid()
  if(b.event==='start'){
    await db.prepare(`INSERT OR IGNORE INTO ca_runs(session_hash,audit_id,run_type) VALUES(?,'start:'||date('now'),'start')`).bind(b.session_hash).run()
  }else if(b.event==='run'){
    if(!id(b.audit_id)||!['initial','recheck_diff'].includes(b.run_type)||![b.session_bucket,b.turn_bucket].every(x=>['1','2-10','11-100','101+'].includes(x))||
      !Array.isArray(b.rules_hit)||b.rules_hit.length!==6||!b.rules_hit.every(n=>Number.isSafeInteger(n)&&n>=0)||![undefined,null,'hook','png'].includes(b.exported_action))return invalid()
    await db.prepare(`INSERT INTO ca_runs(session_hash,audit_id,run_type,session_bucket,turn_bucket,rules_hit_json,exported_action)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(session_hash,audit_id) DO UPDATE SET exported_action=coalesce(excluded.exported_action,ca_runs.exported_action)`)
      .bind(b.session_hash,b.audit_id,b.run_type,b.session_bucket,b.turn_bucket,JSON.stringify(b.rules_hit),b.exported_action??null).run()
  }else return invalid()
  return json({ok:true})
}
async function catalog(db){
  const data={...prices}
  try{
    for(const row of (await db.prepare('SELECT * FROM ca_pricing').all()).results){
      const a=[row.input,row.cache_read,row.cache_write,row.output]
      if(Object.hasOwn(data,row.model_id)&&a.every(n=>Number.isSafeInteger(n)&&n>=0)&&a[1]<=Math.min(a[0],a[2]))data[row.model_id]=a
    }
  }catch{}
  return data
}
export default {async fetch(req,env){
  const path=new URL(req.url).pathname,db=env.DB
  if(path==='/ops/scoreboard'){
    if(req.method!=='GET'||!env.ADMIN_TOKEN?.trim()||req.headers.get('Authorization')!==`Bearer ${env.ADMIN_TOKEN}`)return json({error:'Unauthorized'},401)
    return json(await scoreboard(db))
  }
  if(req.method==='GET'&&(path==='/api/model-pricing'||path==='/prices.mjs')){
    const data=await catalog(db)
    if(path.startsWith('/api'))return json(data)
    const asset=await env.ASSETS.fetch(new Request(req.url))
    if(!asset.ok)return asset
    return new Response((await asset.text())+'\nObject.assign(prices,'+JSON.stringify(data)+')',{headers:{'Content-Type':'text/javascript','Cache-Control':'no-cache'}})
  }
  if(path.startsWith('/api/')){
    if(req.method!=='POST'||!req.headers.get('Content-Type')?.startsWith('application/json'))return invalid()
    const b=await req.json().catch(()=>null)
    if(path==='/api/telemetry')return telemetry(db,b)
    if(path==='/api/feedback'){
      if(!['Claude','Codex'].includes(b?.agent_client)||!['Cache','Loop','Output','Compact','Model','Cost','Parser'].includes(b.rule_name)||
        ![b.expected,b.actual].every(x=>['Detected','Ignored','Counted twice','Missing usage','Incorrect cost'].includes(x))||b.expected===b.actual)return invalid()
      await db.prepare('INSERT OR IGNORE INTO ca_bug_reports(agent_client,rule_name,expected,actual) VALUES(?,?,?,?)').bind(b.agent_client,b.rule_name,b.expected,b.actual).run()
      return json({ok:true})
    }
    return json({},404)
  }
  return env.ASSETS.fetch(req)
}}
