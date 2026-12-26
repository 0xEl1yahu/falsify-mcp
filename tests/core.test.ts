import test from 'node:test'
import assert from 'node:assert/strict'
import { CAUSES } from '../src/types.ts'
import type { CategoryStats, Rebuild, RiskAnswers } from '../src/types.ts'
import { riskIndex, opportunityPoints, rankOpportunities, requiredPrice } from '../src/scoring.ts'
import { research, assess, plan } from '../src/research.ts'
import { httpReader, readSite, parsePlan, parseStats } from '../src/site.ts'
const origin='https://www.loot-drop.io'
const url=origin+'/rebuild/1-example'
const stats:CategoryStats={url:origin+'/deep-dive/energy',failures:100,sharesPercent:{Competition:60,'No Market Need':30,'Unit Economics':10},capital:null,averageYears:null}
const row:Rebuild={url,company:'Original',rebuild:'Example',cause:'Competition',market:'high',scalability:3,difficulty:'hard',concept:'Solar marketplace',terms:['solar']}
const all=(level:0|1|2):RiskAnswers=>Object.fromEntries(CAUSES.map(c=>[c,{level,evidence:'Synthetic evidence for test only'}]))
test('native ratings and lexicographic opportunity rank',()=>{
 assert.deepEqual(opportunityPoints(row),{market:5,scalability:3,ease:2})
 const first={...row,url:origin+'/rebuild/2-priority',scalability:4 as const,difficulty:'medium' as const}
 const low={...row,url:origin+'/rebuild/3-low',market:'low' as const,scalability:5 as const,difficulty:'easy' as const}
 assert.deepEqual(rankOpportunities([low,row,first]).map(x=>x.url),[first.url,row.url,low.url])
 assert.deepEqual(opportunityPoints({market:null,scalability:null,difficulty:null}),{market:null,scalability:null,ease:null})
})
test('risk index extremes, mixed, missing, rounded shares and pricing',()=>{
 for(const r of [0,1,2] as const)assert.equal(riskIndex(all(r),stats).weighted?.score,r*50)
 const mixed=all(0);mixed.Competition={level:2,evidence:'fixture'}
 assert.equal(riskIndex(mixed,stats).weighted?.score,60)
 const partial=riskIndex({Competition:{level:2,evidence:'fixture'}},stats)
 assert.equal(partial.weighted?.score,null)
 assert.equal(partial.weighted?.coveragePercent,60)
 assert.deepEqual(partial.weighted?.possibleRange,[60,100])
 assert.deepEqual(riskIndex({},stats).weighted?.possibleRange,[0,100])
 assert.equal(riskIndex(all(0),{...stats,sharesPercent:{Competition:20}}).weighted,null)
 assert.equal(riskIndex(all(1),{...stats,sharesPercent:{Competition:60.1,'No Market Need':30,'Unit Economics':10}}).weighted?.score,50)
 assert.equal(requiredPrice(100),93.75)
})
test('proposal name and unknown evidence kept separate',async()=>{
 assert.deepEqual(plan({idea:'A solar marketplace',proposalName:'Example',terms:['Example','solar','solar']}).queries,['solar'])
 assert.throws(()=>plan({idea:'Example'}))
 const result=await research({idea:'A solar marketplace',proposalName:'Example',terms:['solar']},async spec=>{
  assert.equal(spec.name,'')
  return {comparisons:[row,{...row,rebuild:'Different'}, {...row,rebuild:'Different'}],stats,warnings:[]}
 })
 assert.equal(result.opportunities.length,1)
 assert.equal(result.opportunities[0].rebuild,'Different')
 assert.equal((await research({idea:'A solar marketplace'},async()=>{throw Error('offline')})).status,'unavailable')
 const assessed=await assess({category:'Energy',answers:{Competition:{level:2,evidence:'fixture'}}},async()=>stats)
 assert.equal(assessed.risk.weighted?.coveragePercent,60)
 assert.equal((await assess({category:'Energy',answers:{}},async()=>{throw Error('offline')})).risk.weighted,null)
})
test('HTTP only, native parsing, sitemap discovery and redirect rejection',async()=>{
 const html='<h1>REBUILD PLAN</h1><h2>Example</h2><p>Based on the failure of Original · UK</p><div>HIGH</div><div>MARKET POTENTIAL</div><div>3/5</div><div>SCALABILITY</div><div>HARD</div><div>BUILD DIFFICULTY</div><h3>WHAT TO BUILD</h3><p>A solar installation marketplace.</p><h3>02 — WHAT KILLED THE ORIGINAL</h3><p>DIED FROM: COMPETITION</p>'
 const pages=new Map([[origin+'/rebuilds','<a href="/rebuild/1-example">Solar installation</a><a href="https://example.org/rebuild/2-test">Solar</a>'],[url,html],[stats.url,'<p>100 FAILURES</p><p>Competition 60%</p><p>No Market Need 30%</p><p>Unit Economics 10%</p>'],[origin+'/robots.txt','Sitemap: '+origin+'/sitemap.xml'],[origin+'/sitemap.xml','<urlset></urlset>']])
 const seen:string[]=[]
 const get=httpReader(async(target)=>{const address=String(target);seen.push(address);return new Response(pages.get(address)||'',{status:pages.has(address)?200:404})})
 const output=await readSite({name:'',queries:['solar'],category:'Energy'},get)
 assert.equal(output.comparisons[0].market,'high')
 assert.equal(output.comparisons[0].scalability,3)
 assert.equal(output.stats?.sharesPercent.Competition,60)
 assert.ok(seen.every(x=>new URL(x).origin===origin))
 pages.set(origin+'/rebuilds','<script>dynamic</script>');pages.set(stats.url,'<p>100 FAILURES</p><p>Competition 100%</p><p>Example</p>');pages.set(origin+'/sitemap.xml','<urlset><url><loc>'+url+'</loc></url></urlset>')
 assert.equal((await readSite({name:'',queries:['solar'],category:'Energy'},get)).comparisons.length,1)
 assert.equal(parsePlan('REBUILD PLAN\nExample\nBased on the failure of Original · UK',url).market,null)
 assert.throws(()=>parseStats('error',url))
 await assert.rejects(httpReader(async()=>new Response('',{status:302,headers:{location:'https://example.org'}}))(url),/302/)
 await assert.rejects(httpReader(async()=>{throw Object.assign(new Error('network'),{cause:{code:'ENOTFOUND'}})})(url),/ENOTFOUND/)
})
