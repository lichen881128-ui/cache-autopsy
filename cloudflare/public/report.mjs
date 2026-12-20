import {money} from './prices.mjs'
export function cell(value){
  let s=String(value).normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu,'').trimStart()
  if(/^[=+@-]/.test(s))s="'"+s
  return '"'+s.replaceAll('"','""')+'"'
}
export function csv(r){
  const headings=['Session','Turn','Price tier','Fresh','Cache read','Cache write','Output','Cost (0.1 microcent)','Event']
  return [headings,...r.rows].map(row=>row.map(cell).join(',')).join('\r\n')
}
export function csvPreview(r){
  const prefix=csv({rows:r.rows.slice(0,150)})
  return preview(prefix,r.rows.length>150)
}
export const preview=(s,truncated=false)=>!truncated&&s.length<=24000?s:s.slice(0,24000)+'\n… Preview only. Copy or download for all rows.'
export function summary(r,quota=false){
  const pct=(a,b)=>b?Number(a*10000n/b)/100:0
  const missed=r.misses.reduce((n,m)=>n+m.rebuilt,0)
  return `${r.sessions.length} sessions · ${r.turns} turns · ${r.skipped} skipped · ${r.duplicates} duplicate usage records · ${r.unknown} fallback tiers
${r.read.toLocaleString()} / ${r.input.toLocaleString()} input tokens from cache · ${r.output.toLocaleString()} output · ${r.cold.toLocaleString()} cold-start tokens excluded from waste
${quota?`Rebuilt ${missed} tokens · ${pct(BigInt(missed),BigInt(r.input))}% of input · Failed loops ${r.loopTokens} tokens · ${pct(BigInt(r.loopTokens),BigInt(r.input+r.output))}% of volume · Last 5h: rebuilds or failed loops account for ${pct(BigInt(r.windowWaste),BigInt(r.windowTokens))}% of ${r.windowTokens} logged tokens`:`API equivalent ${money(r.total)} vs ideal ${money(r.total-r.gap)} · cache gap ${money(r.gap)} (${pct(r.gap,r.total)}%) · detected cliffs ${money(r.missCost)} · failed loops ${money(r.loopCost)}`}
${r.misses.length} cache cliffs · ${r.loops.length} loops · ${r.iterations} changed-target iterations · ${r.largeCount} oversized results · ${r.lateTokens} late-compaction tokens · ${r.mechanical}/${r.premium} premium turns mechanical`
}
export function findings(r){
  const lines=[]
  for(const m of r.misses.slice(0,50))lines.push(`S${m.session} #${m.turn} · ${m.cause} · ${m.seconds??'?'}s · reads ${m.from} → ${m.to}, rebuilt ${m.rebuilt} · ${m.factor}× · ${money(m.cost)}`)
  for(const l of r.loops.slice(0,30))lines.push(`S${l.session} #${l.turn} · ${l.length}× ${l.kind} errors${l.blind?' (blind edit)':''} · ${l.tokens} tokens · ${money(l.cost)}`)
  for(const a of r.large)lines.push(`S${a.session} local #${a.turn} · ${a.kind} ${a.bytes} B × ${a.carried} more turns ≈ ${a.tax} carried tokens`)
  for(const a of r.late.slice(0,20))lines.push(`S${a.session} #${a.turn} · ${a.length} turns above 100K · ${a.tokens} tokens over 80K baseline`)
  for(const a of r.overkill.slice(0,20))lines.push(`S${a.session} #${a.turn} · ${a.length} premium probes → try Sonnet / Haiku`)
  for(const s of r.sessions.slice(0,20))lines.push(`S${s.id} · ${s.turns} turns · ${s.hits}/${s.total} cached · ${money(s.cost)}`)
  return lines.join('\n')
}
export function markdown(r,d){
  const actions=[
    [r.loopCost,'Review the three-strike Hook and stop repeated failures.'],
    [r.missCost,'Batch work inside TTL; stabilize model and tool prefixes.'],
    [BigInt(r.lateTokens)*300n,'Compact near 80K before long runs.'],
    [BigInt(r.large.reduce((n,x)=>n+x.tax,0))*300n,'Cap noisy output at 200 lines and 16 KiB.'],
    [BigInt(r.mechanical)*100000n,'Route short probes to a smaller model.']
  ].sort((a,b)=>a[0]>b[0]?-1:a[0]<b[0]?1:0)
  return `# CacheAutopsy · ${r.hit}% cache hit\n\n${summary(r).replaceAll('\n','  \n')}\n\nPublic list-price estimates, not a bill. Categories overlap.\n\n## First fixes by estimated upside\n${actions.slice(0,3).map(([,x])=>'- '+x).join('\n')}\n\n## Recheck in 3–7 days\n${d?.text??'Import the next batch to compare.'}\n`
}
// Only constants and numeric aggregates reach the canvas. No report strings or log text.
export function draw(canvas,r,d,light=false){
  canvas.width=1200;canvas.height=675
  const c=canvas.getContext('2d'),ink=light?'#102635':'#f2fcfa',accent=light?'#006749':'#70edbb'
  function rect(x,y,w,h,color){c.fillStyle=color;c.fillRect(x,y,w,h)}
  function label(text,x,y,size,color=ink){c.fillStyle=color;c.font=`600 ${size}px system-ui`;c.fillText(text,x,y,Math.max(40,1136-x))}
  rect(0,0,1200,675,light?'#f3f8f5':'#102635')
  label('PROMPT CACHE   /   LOCAL AUDIT',64,75,25,accent)
  label(`${Number(r.hit)}% hit`,60,195,92)
  label(`${money(r.gap)} cache gap`,64,258,37,accent)
  label(`${Number(r.turns)} turns   ·   ${Number(r.loops.length)} loops   ·   ${Number(r.largeCount)} oversized results`,64,316,28)
  const causes=['TTL','Model','Compact','Prefix?'],counts=causes.map(k=>r.misses.filter(m=>m.cause===k).length)
  causes.forEach((cause,i)=>{
    const y=382+i*52
    label(cause,64,y,25);rect(250,y-20,745,19,light?'#cce3db':'#284456');rect(250,y-20,745*counts[i]/Math.max(1,...counts),19,accent);label(String(counts[i]),1030,y,24)
  })
  label(d?`${Number(d.before)}% → ${Number(d.after)}% hit   ·   ${money(d.saved)}/mo est. saved`:'Public API list-price estimate · not a bill',64,622,24,accent)
  return canvas
}
export function png(r,d,light){
  const canvas=draw(document.createElement('canvas'),r,d,light)
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('PNG unavailable')),'image/png'))
}
