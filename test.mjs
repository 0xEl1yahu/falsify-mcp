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
 const idea="A solar panel installation marketplace"
 assert.equal((await rpc("initialize",{protocolVersion:"2025-06-18"})).protocolVersion,"2025-06-18")
 await rpc("notifications/initialized",{},true)
 assert.equal((await rpc("tools/list")).tools.length,1)
 assert.ok((await call("research_idea",{idea:"Placeholder"})).isError)
 assert.ok((await call("research_idea",{idea,url:"https://example.org"})).isError)
 console.log(http?"HTTP":"stdio","passed")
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
const {lookup,plan}=await import('./loot.mjs')
const {parsePlan,parseStats}=await import('./site.mjs')
const input={proposalName:'Placeholder',idea:'A new marketplace',terms:['Placeholder','solar','solar']}
assert.deepEqual(plan(input).queries,['solar'])
assert.throws(()=>plan({idea:'Placeholder'}))
const url='https://www.loot-drop.io/rebuild/1-example'
const record=parsePlan('REBUILD PLAN\nExample\nBased on the failure of Original · UK\nHIGH\nMARKET POTENTIAL\n3/5\nSCALABILITY\nHARD\nBUILD DIFFICULTY\nDIED FROM: COMPETITION',url)
assert.deepEqual([record.market,record.scalability,record.difficulty],['HIGH','3/5','HARD'])
assert.equal(parsePlan('REBUILD PLAN\nExample\nBased on the failure of Original · UK\n',url).market,null)
assert.equal(parseStats('10 FAILURES\nCompetition 20%',url).sharesPercent.Competition,20)
const mock=rows=>async()=>({comparisons:rows,warnings:[],stats:null})
const result=await lookup(input,mock([{...record,company:input.proposalName},{...record,rebuild:input.proposalName},record,record]))
assert.deepEqual(result.comparisons,[record])
assert.equal(result.proposal.kind,'new proposal')
assert.equal((await lookup(input,mock([]))).status,'no_matches')
await assert.rejects(lookup(input,async()=>{throw Error('unavailable')}),/unavailable/)
console.log('Native ratings, proposal separation, deduplication, no matches and retrieval errors passed')
const {readSite,httpReader}=await import('./site.mjs')
const origin='https://www.loot-drop.io'
const planPage='<h1>REBUILD PLAN</h1><h2>Example</h2><p>Based on the failure of Original · UK</p><div>HIGH</div><div>MARKET POTENTIAL</div><div>3/5</div><div>SCALABILITY</div><div>HARD</div><div>BUILD DIFFICULTY</div><h3>WHAT TO BUILD</h3><p>A solar installation marketplace.</p><h3>02 — WHAT KILLED THE ORIGINAL</h3><p>DIED FROM: COMPETITION</p>'
const fixturePages=new Map([
 [origin+'/rebuilds','<a href="/rebuild/1-example">Solar installation</a><a href="https://example.org/rebuild/2-test">Solar</a>'],
 [url,planPage],
 [origin+'/deep-dive/energy','<p>10 FAILURES</p><p>Competition 20%</p>'],
 [origin+'/robots.txt','Sitemap: '+origin+'/sitemap.xml'],
 [origin+'/sitemap.xml','<urlset></urlset>']
])
const seen=[]
const reader=httpReader(async target=>{
 seen.push(target)
 return new Response(fixturePages.get(target)||'',{status:fixturePages.has(target)?200:404})
})
const liveFixture=await readSite({queries:['solar'],category:'Energy'},reader)
assert.equal(liveFixture.comparisons[0].market,'HIGH')
assert.equal(liveFixture.stats.failures,10)
assert.equal(liveFixture.warnings.length,0)
assert.ok(seen.every(u=>new URL(u).origin===origin))
fixturePages.set(origin+'/rebuilds','<script>dynamic</script>')
fixturePages.set(origin+'/deep-dive/energy','<p>10 FAILURES</p><p>Competition 20%</p><p>Example</p>')
fixturePages.set(origin+'/sitemap.xml','<urlset><url><loc>'+url+'</loc></url></urlset>')
const rendered=await readSite({queries:['solar'],category:'Energy'},reader)
assert.equal(rendered.comparisons.length,1)
assert.ok(rendered.warnings.length)
await assert.rejects(httpReader(async()=>new Response('',{status:302,headers:{location:'https://example.org'}}))(url),/302/)
await assert.rejects(httpReader(async()=>{throw Object.assign(new Error('network'),{cause:{code:'ENOTFOUND'}})})(url),/ENOTFOUND/)
console.log('HTTP index, category, sitemap, same-origin and network error fixtures passed')
