import {money} from './prices.mjs'
export const plural=(n,one,many=one+'s')=>`${Number(n).toLocaleString()} ${Number(n)===1?one:many}`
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
  return `${plural(r.sessions.length,'session')} · ${plural(r.turns,'turn')} · ${r.skipped} skipped · ${plural(r.duplicates,'duplicate usage record')} · ${plural(r.unknown,'fallback tier')}
${r.read.toLocaleString()} / ${r.input.toLocaleString()} input tokens from cache · ${r.output.toLocaleString()} output · ${r.cold.toLocaleString()} cold-start tokens excluded from waste
${quota?`Rebuilt ${missed.toLocaleString()} tokens · ${pct(BigInt(missed),BigInt(r.input))}% of input · Failed loops ${r.loopTokens.toLocaleString()} tokens · ${pct(BigInt(r.loopTokens),BigInt(r.input+r.output))}% of volume · Last 5h: rebuilds or failed loops account for ${pct(BigInt(r.windowWaste),BigInt(r.windowTokens))}% of ${r.windowTokens.toLocaleString()} logged tokens`:`API equivalent ${money(r.total)} vs ideal ${money(r.total-r.gap)} · cache gap ${money(r.gap)} (${pct(r.gap,r.total)}%) · detected cliffs ${money(r.missCost)} · failed loops ${money(r.loopCost)}`}
${plural(r.misses.length,'cache cliff')} · ${plural(r.loops.length,'loop')} · ${plural(r.iterations,'changed-target iteration')} · ${plural(r.largeCount,'oversized result')} · ${r.lateTokens.toLocaleString()} late-compaction tokens · ${r.mechanical}/${r.premium} premium turns mechanical`
}
export function findings(r){
  const lines=[]
  for(const m of r.misses.slice(0,50))lines.push(`S${m.session} #${m.turn} · ${m.cause} · ${m.seconds??'?'}s · reads ${m.from.toLocaleString()} → ${m.to.toLocaleString()}, rebuilt ${m.rebuilt.toLocaleString()} · ${m.factor}× · ${money(m.cost)}`)
  for(const l of r.loops.slice(0,30))lines.push(`S${l.session} #${l.turn} · ${l.length}× ${l.kind} errors${l.blind?' (blind edit)':''} · ${l.tokens.toLocaleString()} tokens · ${money(l.cost)}`)
  for(const a of r.large)lines.push(`S${a.session} local #${a.turn} · ${a.kind} ${a.bytes.toLocaleString()} B × ${a.carried} more turns ≈ ${a.tax.toLocaleString()} carried tokens`)
  for(const a of r.late.slice(0,20))lines.push(`S${a.session} #${a.turn} · ${a.length} turns above 100K · ${a.tokens.toLocaleString()} tokens over 80K baseline`)
  for(const a of r.overkill.slice(0,20))lines.push(`S${a.session} #${a.turn} · ${a.length} premium probes → try Sonnet / Haiku`)
  for(const s of r.sessions.slice(0,20))lines.push(`S${s.id} · ${plural(s.turns,'turn')} · ${s.hits.toLocaleString()}/${s.total.toLocaleString()} cached · ${money(s.cost)}`)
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
export function bottleneck(r){
  const causes=[['TTL','TTL cliffs'],['Model','Model switches'],['Compact','Compaction cliffs'],['Prefix?','Prefix drift']]
  const candidates=[]
  for(const [key,title] of causes){
    const list=r.misses.filter(m=>m.cause===key)
    if(!list.length)continue
    const cost=list.reduce((sum,m)=>sum+(typeof m.cost==='bigint'?m.cost:0n),0n)
    candidates.push({score:cost>0n?cost:BigInt(list.length)*1000000n,title,detail:`${plural(list.length,'cliff')} · ${money(cost)}`})
  }
  if(r.loops.length){
    const cost=typeof r.loopCost==='bigint'?r.loopCost:0n
    candidates.push({score:cost>0n?cost:BigInt(r.loops.length)*1000000n,title:'Failed tool loops',detail:`${plural(r.loops.length,'loop')} · ${money(cost)}`})
  }
  if(r.largeCount){
    const tax=r.large.reduce((sum,x)=>sum+x.tax,0)
    candidates.push({score:BigInt(tax)*300n+1n,title:'Oversized outputs',detail:`${plural(r.largeCount,'oversized result')} · ${tax.toLocaleString()} carried tok`})
  }
  if(r.lateTokens){
    candidates.push({score:BigInt(r.lateTokens)*300n+1n,title:'Late compaction',detail:`${r.lateTokens.toLocaleString()} tokens over 80K`})
  }
  candidates.sort((a,b)=>a.score>b.score?-1:a.score<b.score?1:0)
  return candidates[0]??{title:'None detected',detail:'Cache is healthy across turns'}
}
// Only constants and numeric aggregates reach the canvas. No report strings or log text.
export function draw(canvas,r,d,light=false){
  canvas.width=1200;canvas.height=675
  const c=canvas.getContext('2d')
  const hit=Number(r.hit)||0
  const grade=['A','B','C','D','F'].includes(r.grade)?r.grade:['F','D','C','B','A'][[40,60,75,90].filter(n=>hit>=n).length]
  const tone=grade==='F'||grade==='D'?'bad':grade==='C'?'warn':'good'
  const palette=light?{
    bg:'#F4F7FB',card:'#FFFFFF',cardLine:'#CBD5E1',divider:'#E2E8F0',track:'#E2E8F0',
    ink:'#0F172A',sub:'#475569',muted:'#64748B',brand:'#047857',brandSoft:'rgba(4,120,87,0.10)',
    tone:{
      bad:{fg:'#DC2626',bg:'#FEF2F2',border:'#F87171',glow:'rgba(220,38,38,0.08)'},
      warn:{fg:'#D97706',bg:'#FFFBEB',border:'#FBBF24',glow:'rgba(217,119,6,0.08)'},
      good:{fg:'#059669',bg:'#ECFDF5',border:'#34D399',glow:'rgba(5,150,105,0.08)'}
    }[tone],
    bars:['#E11D48','#D97706','#0284C7','#7C3AED']
  }:{
    bg:'#0B111A',card:'#111B29',cardLine:'#1E2F44',divider:'#1C2C40',track:'#1B283A',
    ink:'#F8FAFC',sub:'#94A3B8',muted:'#64748B',brand:'#34D399',brandSoft:'rgba(52,211,153,0.12)',
    tone:{
      bad:{fg:'#FF6B6B',bg:'rgba(239,68,68,0.16)',border:'#F87171',glow:'rgba(239,68,68,0.15)'},
      warn:{fg:'#FBBF24',bg:'rgba(245,158,11,0.16)',border:'#FBBF24',glow:'rgba(245,158,11,0.14)'},
      good:{fg:'#34D399',bg:'rgba(16,185,129,0.16)',border:'#34D399',glow:'rgba(16,185,129,0.14)'}
    }[tone],
    bars:['#FB7185','#FBBF24','#38BDF8','#A78BFA']
  }
  const sans='system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif'
  const mono='ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace'
  function box(x,y,w,h,rad,fill,stroke,lw=1.5){
    if(c.beginPath&&c.roundRect){
      c.beginPath();c.roundRect(x,y,w,h,rad)
      if(fill){c.fillStyle=fill;c.fill()}
      if(stroke){c.strokeStyle=stroke;c.lineWidth=lw;c.stroke()}
    }else if(fill){c.fillStyle=fill;c.fillRect(x,y,w,h)}
  }
  function line(x1,y1,x2,y2,color,lw=1){
    if(c.beginPath&&c.moveTo&&c.lineTo&&c.stroke){
      c.beginPath();c.moveTo(x1,y1);c.lineTo(x2,y2);c.strokeStyle=color;c.lineWidth=lw;c.stroke()
    }
  }
  function label(text,x,y,size,color=palette.ink,weight=600,useMono=false,maxRight=1136){
    c.fillStyle=color
    c.font=`${weight} ${size}px ${useMono?mono:sans}`
    c.fillText(text,x,y,Math.max(40,maxRight-x))
  }

  // Base canvas + subtle ambient glow + crisp outer terminal frame
  c.fillStyle=palette.bg;c.fillRect(0,0,1200,675)
  if(c.createRadialGradient){
    const g1=c.createRadialGradient(1040,95,20,1040,95,420)
    g1.addColorStop(0,palette.tone.glow);g1.addColorStop(1,'rgba(0,0,0,0)')
    c.fillStyle=g1;c.fillRect(0,0,1200,675)
    const g2=c.createRadialGradient(160,600,10,160,600,360)
    g2.addColorStop(0,palette.brandSoft);g2.addColorStop(1,'rgba(0,0,0,0)')
    c.fillStyle=g2;c.fillRect(0,0,1200,675)
  }
  box(20,20,1160,635,22,null,palette.cardLine,1.5)

  // Header brand + pulse glyph
  box(56,46,40,40,10,palette.brand)
  if(c.beginPath&&c.moveTo&&c.lineTo&&c.stroke){
    c.beginPath();c.moveTo(61,66);c.lineTo(68,66);c.lineTo(73,54);c.lineTo(79,78);c.lineTo(84,66);c.lineTo(91,66)
    c.strokeStyle=light?'#FFFFFF':'#06231B';c.lineWidth=2.6;c.lineJoin='round';c.lineCap='round';c.stroke()
  }
  label('CacheAutopsy',110,72,26,palette.ink,700,false,520)
  label('PROMPT CACHE  /  LOCAL AUDIT',110,95,14,palette.sub,600,true,600)

  // Top-right Grade Badge
  box(918,42,226,64,14,palette.tone.bg,palette.tone.border,2)
  label(`GRADE ${grade}`,956,85,32,palette.tone.fg,800,true,1136)

  // Hero KPI panel
  box(56,124,1088,180,16,palette.card,palette.cardLine,1.5)
  box(58,124,1084,4,2,palette.tone.fg)
  line(500,148,500,282,palette.divider,1.5)
  line(820,148,820,282,palette.divider,1.5)

  // Zone 1: Estimated Cache Waste
  const gap=typeof r.gap==='bigint'?r.gap:0n
  const total=typeof r.total==='bigint'?r.total:0n
  label('ESTIMATED CACHE WASTE',84,162,14,palette.sub,700,true,484)
  label(money(gap),84,234,64,gap>0n?palette.tone.fg:palette.brand,800,true,484)
  label(total>0n?`of ${money(total)} API list-price total`:'Cache rebuild & miss gap',84,274,18,palette.sub,500,false,484)

  // Zone 2: Cache Hit Rate
  label('CACHE HIT RATE',530,162,14,palette.sub,700,true,800)
  label(`${hit}%`,530,234,60,palette.ink,800,true,800)
  box(530,256,256,12,6,palette.track)
  const hitW=Math.max(hit>0?12:0,Math.round(256*Math.min(100,Math.max(0,hit))/100))
  if(hitW)box(530,256,hitW,12,6,palette.tone.fg)

  // Zone 3: Session Diagnostics (accurate singular/plural)
  const loopsCount=Array.isArray(r.loops)?r.loops.length:0
  const largeCount=Number(r.largeCount)||0
  const turnsCount=Number(r.turns)||0
  label('SESSION DIAGNOSTICS',848,162,14,palette.sub,700,true,1136)
  box(848,191,10,10,5,palette.brand)
  label(plural(turnsCount,'turn'),868,203,20,palette.ink,600,false,1136)
  box(848,227,10,10,5,loopsCount?palette.bars[0]:palette.muted)
  label(plural(loopsCount,'loop'),868,239,20,loopsCount?palette.ink:palette.sub,600,false,1136)
  box(848,263,10,10,5,largeCount?palette.bars[1]:palette.muted)
  label(plural(largeCount,'oversized result'),868,275,20,largeCount?palette.ink:palette.sub,600,false,1136)

  // Breakdown panel
  box(56,324,1088,264,16,palette.card,palette.cardLine,1.5)
  const causes=['TTL','Model','Compact','Prefix?']
  const misses=Array.isArray(r.misses)?r.misses:[]
  const counts=causes.map(k=>misses.filter(m=>m.cause===k).length)
  const costs=causes.map(k=>misses.filter(m=>m.cause===k).reduce((s,m)=>s+(typeof m.cost==='bigint'?m.cost:0n),0n))
  const totalMissCost=costs.reduce((s,x)=>s+x,0n)
  const maxCount=Math.max(1,...counts)
  label('CACHE CLIFF BREAKDOWN BY CAUSE',84,362,14,palette.sub,700,true,760)
  label(`${plural(misses.length,'cliff')}${totalMissCost>0n?' · '+money(totalMissCost):''}`,848,362,16,palette.ink,700,true,1136)
  line(84,378,1116,378,palette.divider,1)

  causes.forEach((cause,i)=>{
    const y=418+i*45
    const count=counts[i], cost=costs[i]
    label(cause,84,y,20,count?palette.ink:palette.sub,700,true,210)
    box(218,y-19,610,22,11,palette.track)
    if(count>0){
      const fillW=Math.max(18,Math.round(610*count/maxCount))
      box(218,y-19,fillW,22,11,palette.bars[i])
    }
    const stat=count>0?(cost>0n?`${plural(count,'cliff')} · ${money(cost)}`:plural(count,'cliff')):'0 cliffs'
    label(stat,848,y,19,count?palette.ink:palette.muted,600,true,1136)
  })

  // Footer: Left API disclaimer/diff, Right brand watermark
  const foot=d?`${Number(d.before)}% → ${Number(d.after)}% hit · ${money(d.saved)}/mo est. saved · API list-price estimate`:'API list-price estimate · not a bill · 100% local audit'
  label(foot,56,632,18,palette.sub,500,false,800)
  box(816,603,328,40,10,palette.brandSoft,palette.brand,1.2)
  label('cacheautopsy.dkvv.click',842,630,20,palette.brand,700,true,1136)
  return canvas
}
export function png(r,d,light){
  const canvas=draw(document.createElement('canvas'),r,d,light)
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('PNG unavailable')),'image/png'))
}
