export function sample(index){
  const lines=[]
  for(let n=0;n<6;n++){
    const cliff=index===1&&n===3, loop=index===2&&n>1
    const content=loop?[{type:'tool_use',id:n,name:'Bash',input:{command:'npm test'}}]:[]
    lines.push({type:'assistant',timestamp:new Date(Date.UTC(2026,0,5,10,n+(index===1&&n>=3?7:0))).toISOString(),
      message:{model:'claude-sonnet-4',content,usage:{cache_read_input_tokens:cliff||!n?0:84000,cache_creation_input_tokens:cliff||!n?84000:200,input_tokens:160,output_tokens:250}}})
    if(loop)lines.push({type:'user',message:{content:[{type:'tool_result',tool_use_id:n,is_error:true,content:'Error: failed'+(n===2?'!'.repeat(50000):'')}]}})
  }
  return [new Blob([lines.map(x=>JSON.stringify(x)).join('\n')])]
}
