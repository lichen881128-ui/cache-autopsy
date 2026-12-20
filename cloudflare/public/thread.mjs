import {audit} from './audit.mjs'
function create(){
  const src=`const audit=${audit.toString()};onmessage=async e=>{try{postMessage({result:await audit(...e.data)})}catch(err){postMessage({error:err.constructor===Error?err.message:'Check JSONL input.'})}}`
  const url=URL.createObjectURL(new Blob([src],{type:'text/javascript'}))
  let worker
  try{worker=new Worker(url)}catch(err){URL.revokeObjectURL(url);throw err}
  // WebKit may still need the Blob URL after the constructor returns.
  const terminate=worker.terminate.bind(worker)
  const release=()=>{
    URL.revokeObjectURL(url)
    worker.removeEventListener('message',release)
    worker.removeEventListener('error',release)
    worker.terminate=terminate
  }
  worker.addEventListener('message',release)
  worker.addEventListener('error',release)
  worker.terminate=()=>{release();terminate()}
  return worker
}
export function engine(factory=create,timeout=30000){
  let worker
  return (...args)=>new Promise((resolve,reject)=>{
    let timer,done=false
    const fail=(message='Worker stopped. Retry the audit.')=>{
      if(done)return
      done=true;clearTimeout(timer);worker?.terminate();worker=null
      try{worker=factory()}catch{}
      reject(Error(message))
    }
    try{
      worker??=factory()
      worker.onerror=worker.onmessageerror=()=>fail()
      worker.onmessage=({data})=>{
        if(done)return
        if(!data?.result)return fail(data?.error)
        done=true;clearTimeout(timer);resolve(data.result)
      }
      timer=setTimeout(fail,timeout)
      worker.postMessage(args)
    }catch{fail()}
  })
}
