import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const timeout=setTimeout(()=>process.exit(1),15000)
for(const http of process.argv.includes("--live")?[false,true]:[false]){
 const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url)),...http?['--http']:[]],{env:{...process.env,EXA_API_KEY:'',PORT:'0'}})
 try{
 const lines=createInterface({input:http?child.stderr:child.stdout})[Symbol.asyncIterator]()
 const url=http?(await lines.next()).value:null
 if(http)assert.match(url,/^http:/,'Listener did not start: '+url)
 let id=0
 async function rpc(method,params={},notify=false){
 const body=JSON.stringify({jsonrpc:'2.0',method,params,...notify?{}:{id:++id}})
 let out
 if(http){
 const r=await fetch(url,{method:'POST',body,headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'}})
 assert.equal(r.status,notify?202:200);if(notify)return
 out=await r.json()
 }else{child.stdin.write(body+'\n');if(notify)return;out=JSON.parse((await lines.next()).value)}
 assert.equal(out.id,id);return out.result
 }
 const call=(name,args)=>rpc('tools/call',{name,arguments:args})
 const idea='Example developer tool'
 assert.equal((await rpc('initialize',{protocolVersion:'2025-06-18'})).protocolVersion,'2025-06-18')
 await rpc('notifications/initialized',{},true)
 assert.equal((await rpc('tools/list')).tools.length,1)
 const result=JSON.parse((await call('research_idea',{idea})).content[0].text)
 assert.equal(result.ideaRating,null)
 assert.equal(result.snapshot.failures,65)
 assert.equal(result.snapshot.examples[1].scalability,'3/5')
 for(const url of [...result.browse,result.snapshot.url,...result.snapshot.examples.map(e=>e.url)])assert.equal(new URL(url).hostname,'www.loot-drop.io')
 assert.equal(JSON.parse((await call('research_idea',{idea:'solar panels'})).content[0].text).snapshot,null)
 assert.ok((await call('research_idea',{idea,url:'https://example.org'})).isError)
 assert.equal(await call('search_public',{query:'test'}),undefined)
 console.log(result.snapshot.category,result.snapshot.sharesPercent)
 console.log(http?'HTTP':'stdio','passed')
 }finally{child.kill()}
}
process.argv.push('--handler-only')
const {httpHandler}=await import('./server.mjs')
import {Readable} from 'node:stream'
for(const [method,origin,expected] of [['GET',null,405],['POST','https://untrusted.invalid',403],['POST',null,200]]){
 const req=Object.assign(Readable.from([JSON.stringify({jsonrpc:'2.0',id:4,method:'tools/list'})]),{method,url:'/mcp',headers:{host:'localhost:8765',origin,'content-type':'application/json'}})
 let status,body
 await httpHandler(req,{writeHead(code){status=code},end(msg){body=msg}})
 assert.equal(status,expected);if(status===200)assert.equal(JSON.parse(body).result.tools.length,1)
}
console.log('HTTP handler passed in memory')
clearTimeout(timeout)
