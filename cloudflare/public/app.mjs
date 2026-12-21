import {engine} from './thread.mjs'
import {prices,money} from './prices.mjs'
import {hash,snapshot,valid,key,merge,diff} from './history.mjs'
import {sample} from './sample.mjs'
import {hook,settings} from './hook.mjs'
import {summary,findings,csv,csvPreview,markdown,preview,png,draw,bottleneck} from './report.mjs'
const $=id=>document.getElementById(id),say=s=>$('status').textContent=s
const compute=engine(),memory=new Map()
const store={getItem(k){try{return localStorage.getItem(k)??memory.get(k)}catch{return memory.get(k)}},
  setItem(k,v){memory.set(k,v);try{localStorage.setItem(k,v)}catch{say('Storage unavailable; history lasts only for this page.')}}}
let files=[],report,anchor,comparison,payload,generation=0,busy=false,demo=false,cmdMode='desktop'
const post=(path,data)=>fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),referrerPolicy:'no-referrer'})
const send=data=>{if(navigator.onLine&&data)post('telemetry',data).catch(()=>{})}
const bucket=n=>n===1?'1':n<=10?'2-10':n<=100?'11-100':'101+'
const toneFor=g=>g==='F'||g==='D'?'bad':g==='C'?'warn':'good'
function setTone(id,tone){
  const el=$(id)
  if(el?.dataset)el.dataset.tone=tone
}
function start(){
  if(!navigator.onLine)return
  let session_hash=store.getItem('ca.id')
  if(!/^[a-f0-9]{64}$/.test(session_hash??'')){
    session_hash=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('')
    store.setItem('ca.id',session_hash)
  }
  const today=new Date().toISOString().slice(0,10)
  if(store.getItem('ca.start')!==today){
    send({event:'start',real:true,session_hash});store.setItem('ca.start',today)
  }
  return session_hash
}
function refresh(list=merge(store)){
  $('save').disabled=!list.length
  comparison=demo?null:diff(list,anchor??list[0])
  $('diff').textContent=demo?'Sample excluded from comparisons.':comparison?.text??`${list.length}/4 snapshots · Reimport dated logs within 7 days of the baseline.`
  if(report)render()
}
function remember(incoming){
  const save=()=>refresh(merge(store,incoming,anchor))
  return navigator.locks?navigator.locks.request('ca.history',save):save()
}
window.addEventListener('storage',e=>{if(e.key===key)refresh()})
function clear(){
  generation++;report=anchor=payload=null;demo=false
  $('results').hidden=true
  for(const id of ['copy','download','png'])$(id).disabled=true
  for(const id of ['summary','estimate','findings','report','kpiWaste','kpiWasteSub','kpiHit','kpiGrade','kpiHitSub','kpiWorst','kpiWorstSub'])$(id).textContent=''
  for(const id of ['kpiWasteCard','kpiHitCard','kpiGrade','kpiWorstCard'])setTone(id,'')
  $('card').width=0;say('');refresh()
}
function controls(){
  $('run').disabled=busy||!files.length;$('demo').disabled=busy
}
function select(list){
  clear();files=Array.from(list);$('files').value=''
  const bytes=files.reduce((n,x)=>n+x.size,0)
  if(!bytes||bytes>100*1024*1024||files.length>20||files.some(x=>!x.name.toLowerCase().endsWith('.jsonl'))){
    files=[];say('Choose 1–20 nonempty JSONL files, up to 100 MB total.')
  }
  $('selection').textContent=files.length?`${files.length} selected · ${bytes.toLocaleString()} bytes`:'No files selected'
  controls()
}
$('files').onchange=e=>select(e.target.files)
$('aDrop').onclick=()=>$('files').click()
$('aDrop').ondragover=e=>{e.preventDefault();$('aDrop').classList.add('over')}
$('aDrop').ondragleave=()=>$('aDrop').classList.remove('over')
$('aDrop').ondrop=e=>{e.preventDefault();$('aDrop').ondragleave();select(e.dataTransfer.files)}
$('ttl').onchange=clear
function updateCommand(){
  const codex=!!$('kind').selectedIndex
  const src=codex?'$HOME/.codex/sessions':'$HOME/.claude/projects'
  const dest=codex?'$HOME/Desktop/codex-logs':'$HOME/Desktop/claude-logs'
  $('command').textContent=cmdMode==='desktop'
    ?`mkdir -p "${dest}" && find "${src}" -type f -name '*.jsonl' -exec ls -t {} + | head -n 5 | while IFS= read -r f; do cp "$f" "${dest}/"; done && (open "${dest}" 2>/dev/null || echo "Ready: ${dest}")`
    :`find "${src}" -type f -name '*.jsonl' -print`
  $('cmdHint').textContent=cmdMode==='desktop'
    ?`Copies your 5 newest .jsonl logs to ${codex?'~/Desktop/codex-logs':'~/Desktop/claude-logs'} so you bypass hidden ${codex?'~/.codex':'~/.claude'} folders in Finder. Read-only on source logs.`
    :'Lists matching .jsonl file paths in Terminal without copying files. No commands, paths, messages or tool output leave your browser.'
  $('cmdDesktop').classList?.toggle?.('active',cmdMode==='desktop')
  $('cmdFind').classList?.toggle?.('active',cmdMode==='find')
  $('cmdDesktop').setAttribute?.('aria-pressed',String(cmdMode==='desktop'))
  $('cmdFind').setAttribute?.('aria-pressed',String(cmdMode==='find'))
}
$('kind').onchange=updateCommand
$('cmdDesktop').onclick=()=>{cmdMode='desktop';updateCommand()}
$('cmdFind').onclick=()=>{cmdMode='find';updateCommand()}
updateCommand()
$('rates').textContent=Object.entries(prices).map(([k,a])=>k+'  '+a.map(n=>n/1000).join(' / ')).join('\n')
const presets=['claudeRate','codexRate']
for(const id of presets){
  const value=store.getItem('ca.'+id)
  if(value&&Array.from($(id).options).some(x=>x.value===value))$(id).value=value
  $(id).onchange=clear
}
function exportText(type){
  return type==='csv'?csv(report):type==='hook'?hook(report):type==='settings'?settings:markdown(report,comparison)
}
function output(){
  if(!report)return
  const type=$('type').value
  $('report').textContent=type==='csv'?csvPreview(report):preview(exportText(type))
}
function render(){
  if(!report)return
  const quota=$('view').selectedIndex===1
  const tone=toneFor(report.grade)
  const missed=report.misses.reduce((n,m)=>n+m.rebuilt,0)
  const pct=(a,b)=>b?Number(a*10000n/b)/100:0
  $('summary').textContent=`${demo?'Sample · ':''}${report.hit}% cache hit · Grade ${report.grade}`
  $('kpiWaste').textContent=quota?`${missed.toLocaleString()} tok`:money(report.gap)
  $('kpiWasteSub').textContent=quota
    ?`${pct(BigInt(missed),BigInt(report.input))}% of input rebuilt across cliffs`
    :`of ${money(report.total)} API list-price total (${pct(report.gap,report.total)}%)`
  setTone('kpiWasteCard',report.gap>0n||missed>0?tone:'good')
  $('kpiHit').textContent=`${report.hit}%`
  $('kpiGrade').textContent=`Grade ${report.grade}`
  $('kpiHitSub').textContent=`${report.read.toLocaleString()} / ${report.input.toLocaleString()} cached input`
  setTone('kpiHitCard',tone);setTone('kpiGrade',tone)
  const top=bottleneck(report)
  $('kpiWorst').textContent=top.title
  $('kpiWorstSub').textContent=top.detail
  setTone('kpiWorstCard',top.title==='None detected'?'good':tone)
  $('estimate').textContent=summary(report,quota)
  $('findings').textContent=findings(report)
  draw($('card'),report,comparison,!!$('theme').selectedIndex)
  output();$('results').hidden=false
  for(const id of ['copy','download','png'])$(id).disabled=false
}
async function run(isDemo){
  if(busy||!isDemo&&!files.length)return
  clear();busy=true;controls();demo=isDemo
  const current=generation
  try{
    const sid=isDemo?null:start()
    say('Reading locally…')
    const fallback=presets.map(id=>$(id).value)
    if(!isDemo)presets.forEach((id,i)=>store.setItem('ca.'+id,fallback[i]))
    const r=await compute(isDemo?sample($('sample').selectedIndex):files,Number($('ttl').value),prices,fallback)
    if(current!==generation)return
    if(!r.turns){say(`No valid usage records. ${r.skipped} skipped lines.`);return}
    if(!isDemo){
      const snap=await snapshot(r),audit_id=sid&&await hash([sid,snap.fingerprint,snap.capturedAt])
      if(current!==generation)return
      if(valid(snap)){anchor=snap;await remember([snap])}
      if(current!==generation)return
      if(sid){
        payload={event:'run',real:true,session_hash:sid,audit_id,run_type:anchor&&comparison?'recheck_diff':'initial',session_bucket:bucket(files.length),turn_bucket:bucket(r.turns),rules_hit:r.rules}
        send(payload)
      }
    }else refresh()
    report=r;render();say(isDemo?'Sample only.':anchor?'Audit complete.':'No valid log timestamp; snapshot not saved.')
    if(isDemo)$('results').scrollIntoView?.({behavior:'smooth',block:'start'})
  }catch{if(current===generation){clear();say('Audit failed. Retry with a valid session log.')}}
  finally{busy=false;controls()}
}
$('demo').onclick=()=>run(true);$('run').onclick=()=>run(false)
$('view').onchange=$('theme').onchange=render;$('type').onchange=output
function download(name,data){
  const link=document.createElement('a'),url=URL.createObjectURL(data instanceof Blob?data:new Blob([data],{type:'text/plain;charset=utf-8'}))
  link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
async function copy(text){
  try{await navigator.clipboard.writeText(text);say('Copied.');return true}catch{say('Clipboard unavailable; use Download.');return false}
}
$('copyCmd').onclick=()=>copy($('command').textContent)
function adopted(type,token){
  if(token===generation&&payload)send({...payload,exported_action:type})
}
$('copy').onclick=async()=>{
  const token=generation,type=$('type').value
  if(report&&await copy(exportText(type))&&type==='hook')adopted(type,token)
}
$('download').onclick=()=>{
  if(!report)return
  const type=$('type').value
  download(({hook:'anti-loop-guard.sh',settings:'settings-fragment.json',markdown:'brief.md',csv:'turns.csv'})[type],exportText(type))
}
$('png').onclick=async()=>{
  if(!report)return
  const token=generation
  try{const blob=await png(report,comparison,!!$('theme').selectedIndex)
    if(token===generation&&blob.size){download('cache-audit.png',blob);adopted('png',token)}
  }catch{say('Could not export PNG.')}
}
$('save').onclick=()=>download('cache-history.json',JSON.stringify(merge(store)))
$('load').onclick=()=>$('history').click()
$('history').onchange=async e=>{
  const file=e.target.files[0];e.target.value=''
  if(!file)return
  try{
    const data=JSON.parse(await file.text())
    if(!Array.isArray(data)||!data.length||!data.every(valid))throw Error()
    await remember(data);say('Imported redacted snapshots.')
  }catch{say('Choose an exported snapshot JSON.')}
}
$('feedback').onclick=async()=>{
  if(!navigator.onLine)return say('Offline. Feedback not sent.')
  try{const res=await post('feedback',{agent_client:$('agent').value,rule_name:$('rule').value,expected:$('expected').value,actual:$('actual').value})
    say(res.ok?'Feedback received.':'Choose different expected and actual outcomes.')
  }catch{say('Feedback not sent.')}
}
refresh()
