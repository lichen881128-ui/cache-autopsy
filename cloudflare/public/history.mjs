import {prices,money} from './prices.mjs'
export const key='ca.history.1'
export async function hash(data){
  const bytes=new TextEncoder().encode(JSON.stringify(data))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('')
}
export async function snapshot(r){
  // Only billed turns identify a batch. Keep their order within each session,
  // but never hash import-order session numbers, global turn numbers or prices.
  const sessions=new Map()
  for(const [id,,tier,fresh,read,write,out] of r.rows){
    if(!sessions.has(id))sessions.set(id,[])
    sessions.get(id).push([tier,fresh,read,write,out])
  }
  const fingerprint=await hash(r.sessions.map(({id,tools})=>JSON.stringify([sessions.get(id),tools])).sort())
  return {capturedAt:r.capturedAt,fingerprint,groups:r.groups,turns:r.turns,count:r.sessions.length,rules:r.rules}
}
const nat=n=>Number.isSafeInteger(n)&&n>=0
export function valid(x){
  return !!x&&Object.keys(x).length===6&&nat(x.capturedAt)&&x.capturedAt>0&&x.capturedAt<=8640000000000000&&
    typeof x.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(x.fingerprint)&&nat(x.turns)&&nat(x.count)&&x.count>0&&x.count<=x.turns&&
    Array.isArray(x.rules)&&x.rules.length===6&&x.rules.every(nat)&&x.groups&&Object.keys(x.groups).length>0&&
    Object.entries(x.groups).every(([k,a])=>Object.hasOwn(prices,k)&&Array.isArray(a)&&a.length===5&&a.every(nat))
}
const id=x=>x.capturedAt+':'+x.fingerprint
function baseline(list,current){
  if(!current)return
  const near=list.filter(x=>Math.abs(current.capturedAt-x.capturedAt)<=604800000&&current.capturedAt!==x.capturedAt).sort((a,b)=>a.capturedAt-b.capturedAt)
  return near[0]?.capturedAt<current.capturedAt?near[0]:near.at(-1)
}
export function merge(store,incoming,anchor){
  let old=[]
  try{const a=JSON.parse(store.getItem(key));if(Array.isArray(a))old=a.filter(valid)}catch{}
  const added=(incoming??[]).filter(valid)
  const all=[...old,...added,...(valid(anchor)?[anchor]:[])].sort((a,b)=>b.capturedAt-a.capturedAt||a.fingerprint.localeCompare(b.fingerprint))
  const current=valid(anchor)?anchor:all[0],base=baseline(added,current)??baseline(all,current)
  const unique=new Map()
  for(const x of [current,base,...all])if(x)unique.set(id(x),x)
  const kept=[...unique.values()].slice(0,4).sort((a,b)=>b.capturedAt-a.capturedAt)
  if(incoming&&JSON.stringify(kept)!==JSON.stringify(old))store.setItem(key,JSON.stringify(kept))
  return kept
}
function metrics(x,rates){
  let cost=0n,input=0,read=0
  for(const [k,a] of Object.entries(x.groups)){
    const p=[...rates[k],rates[k][0]*2]
    a.forEach((n,i)=>cost+=BigInt(n)*BigInt(p[i]))
    input+=a[0]+a[1]+a[2]+a[4];read+=a[1]
  }
  return {cost,hit:input?Math.round(10000*read/input)/100:0}
}
export function diff(list,anchor=list[0],rates=prices){
  let base=baseline(list,anchor)
  if(!base)return null
  if(base.capturedAt>anchor.capturedAt)[base,anchor]=[anchor,base]
  const a=metrics(base,rates),b=metrics(anchor,rates),n=BigInt(base.count),m=BigInt(anchor.count)
  const saved=(a.cost*m-b.cost*n)*30n/(n*m)
  const date=x=>new Date(x.capturedAt).toISOString().slice(0,16).replace('T',' ')
  return {before:a.hit,after:b.hit,saved,text:`${date(base)} → ${date(anchor)} UTC · ${base.count} → ${anchor.count} sessions\nHit ${a.hit}% → ${b.hit}% · Loops ${base.rules[1]} → ${anchor.rules[1]} · ${money(a.cost/n)} → ${money(b.cost/m)} per session\nEstimated savings ${money(saved)}/month at 30 sessions, both repriced at current rates. Different workloads can change this.`}
}
