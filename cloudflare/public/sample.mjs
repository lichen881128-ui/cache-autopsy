function horrorSession(){
  const lines=[], base=Date.UTC(2026,2,18,14,0,0)
  let minute=0
  const turn=(dt,model,read,write,out=520,content=[],fresh=220)=>{
    minute+=dt
    lines.push({type:'assistant',sessionId:'horror-session-1',timestamp:new Date(base+minute*60000).toISOString(),
      message:{model,content,usage:{cache_read_input_tokens:read,cache_creation_input_tokens:write,input_tokens:fresh,output_tokens:out}}})
  }
  const tool=(id,name,input)=>({type:'tool_use',id,name,input})
  const result=(id,content,is_error=false)=>({type:'user',sessionId:'horror-session-1',message:{content:[{type:'tool_result',tool_use_id:id,is_error,content}]}})
  const editInput={file_path:'src/billing/invoice.ts',old_string:'return subtotal * rate',new_string:'return Math.round(subtotal * rate)'}
  const bigLog='FAIL src/billing/invoice.spec.ts\n'+('  at assertTotals (src/billing/invoice.spec.ts:142:11)\n').repeat(900)
  const bigDump='TRACE sql-query-plan\n'+('  Seq Scan on ledger_entries (cost=0.00..48210.00 rows=912040)\n').repeat(560)

  // Cold start + warm hit
  turn(0,'claude-opus-4-6',0,152000,610)
  turn(1,'claude-opus-4-6',124000,1200,440)
  // 5m TTL cliff #1 (7m pause) + oversized 48 KB Bash output
  turn(7,'claude-opus-4-6',6000,174000,690,[tool('b1','Bash',{command:'npm test -- --verbose'})])
  lines.push(result('b1',bigLog,false))
  turn(1,'claude-opus-4-6',128000,1400,470)
  // 5m TTL cliff #2 (9m pause)
  turn(9,'claude-opus-4-6',4000,182000,720)
  turn(1,'claude-opus-4-6',132000,900,420)
  // Model switch #1 (Opus -> Sonnet within 1m)
  turn(1,'claude-sonnet-4',4000,184000,590)
  turn(1,'claude-sonnet-4',126000,800,380)
  // Model switch #2 (Sonnet -> Opus within 1m)
  turn(1,'claude-opus-4-6',5000,186000,660)
  turn(1,'claude-opus-4-6',134000,1100,450)
  // Prefix drift cliff #1 (same model, 1m elapsed, no compaction)
  turn(1,'claude-opus-4-6',10000,182000,580)
  turn(1,'claude-opus-4-6',136000,1000,430)
  // 5m TTL cliff #3 (11m pause) + oversized 35 KB Bash dump
  turn(11,'claude-opus-4-6',4000,190000,740,[tool('b2','Bash',{command:'psql -c "EXPLAIN ANALYZE SELECT * FROM ledger_entries"'})])
  lines.push(result('b2',bigDump,false))
  turn(1,'claude-opus-4-6',130000,900,410)
  // 5m TTL cliff #4 (8m pause) + 3x blind Edit dead loop (no prior Read on target)
  turn(8,'claude-opus-4-6',6000,192000,640,[tool('e1','Edit',editInput)])
  lines.push(result('e1','Error: old_string not found in file',true))
  turn(1,'claude-opus-4-6',14000,186000,610,[tool('e2','Edit',editInput)])
  lines.push(result('e2','Error: old_string not found in file',true))
  turn(1,'claude-opus-4-6',12000,188000,630,[tool('e3','Edit',editInput)])
  lines.push(result('e3','Error: old_string not found in file',true))
  turn(1,'claude-opus-4-6',126000,1000,420)
  // Compaction cliff #1
  lines.push({type:'system',sessionId:'horror-session-1',subtype:'compact_boundary'})
  turn(1,'claude-opus-4-6',8000,158000,540)
  turn(1,'claude-opus-4-6',118000,900,390)
  // 5m TTL cliff #5 (10m pause)
  turn(10,'claude-opus-4-6',4000,178000,620)
  turn(1,'claude-opus-4-6',122000,800,400)
  // 5m TTL cliff #6 (8m pause)
  turn(8,'claude-opus-4-6',5000,184000,650)
  turn(1,'claude-opus-4-6',120000,900,380)
  // Prefix drift cliff #2 (1m elapsed)
  turn(1,'claude-opus-4-6',8000,180000,590)

  return [new Blob([lines.map(x=>JSON.stringify(x)).join('\n')])]
}

function preset(kind){
  const lines=[]
  for(let n=0;n<6;n++){
    const cliff=kind===1&&n===3, loop=kind===2&&n>1
    const content=loop?[{type:'tool_use',id:n,name:'Bash',input:{command:'npm test'}}]:[]
    lines.push({type:'assistant',timestamp:new Date(Date.UTC(2026,0,5,10,n+(kind===1&&n>=3?7:0))).toISOString(),
      message:{model:'claude-sonnet-4',content,usage:{cache_read_input_tokens:cliff||!n?0:84000,cache_creation_input_tokens:cliff||!n?84000:200,input_tokens:160,output_tokens:250}}})
    if(loop)lines.push({type:'user',message:{content:[{type:'tool_result',tool_use_id:n,is_error:true,content:'Error: failed'+(n===2?'!'.repeat(50000):'')}]}})
  }
  return [new Blob([lines.map(x=>JSON.stringify(x)).join('\n')])]
}

export function sample(index=0){
  if(index===0)return horrorSession()
  return preset(index-1)
}
