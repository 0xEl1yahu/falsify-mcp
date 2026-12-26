import {chromium} from 'playwright-core'
const origin='https://www.loot-drop.io'
export function parsePlan(text,url){
 const lines=text.split('\n').map(x=>x.trim()).filter(Boolean)
 const before=label=>lines[lines.indexOf(label)-1]||null
 const company=text.match(/Based on the failure of (.+?)(?: ·|\n)/i)?.[1]
 const rebuild=lines[lines.indexOf('REBUILD PLAN')+1]
 if(!company||!lines.includes('REBUILD PLAN')||!rebuild)throw Error('Unknown plan format')
 const rating=(label,re)=>re.test(before(label)||'')?before(label):null
 return {url,company,rebuild,cause:text.match(/DIED FROM:\s*([^\n]+)/i)?.[1]||null,
  market:rating('MARKET POTENTIAL',/^(high|medium|low)$/i),
  scalability:rating('SCALABILITY',/^[0-5]\s*\/\s*5$/),
  difficulty:rating('BUILD DIFFICULTY',/^(easy|medium|hard)$/i),
  concept:text.match(/WHAT TO BUILD\s+([^\n]+)/i)?.[1]?.slice(0,480)||null}
}
export function parseStats(text,url){
 const failures=text.match(/([\d,]+)\s+failures\b/i)?.[1]
 if(!failures)throw Error('Missing category data')
 const shares=Object.fromEntries([...text.matchAll(/^(Competition|No Market Need|Product\/Tech Failure|Unit Economics|Team\/Founder Conflict|Ran Out of Cash|Legal\/Regulatory)\s+([\d.]+)%/gim)].map(m=>[m[1],Number(m[2])]))
 return {url,failures:Number(failures.replaceAll(',','')),sharesPercent:shares,capital:text.match(/(\$[\d.,]+[KMB]?)\s+capital burned/i)?.[1]||null,averageYears:text.match(/([\d.]+)\s*yr\s+avg lifespan/i)?.[1]||null}
}
export async function readSite({queries,category}){
 const browser=await chromium.launch({channel:'chrome',headless:true,timeout:8000}).catch(()=>{throw Error('Cannot start headless Chrome for Loot Drop. Check Chrome installation and sandbox permissions.')})
 try{
  const context=await browser.newContext({serviceWorkers:'block'})
  await context.route('**/*',route=>{
   const req=route.request()
   if(req.isNavigationRequest()&&new URL(req.url()).origin!==origin)return route.abort()
   return route.continue()
  })
  const page=await context.newPage()
  page.setDefaultTimeout(9000)
  async function open(url){
   const response=await page.goto(url,{waitUntil:'domcontentloaded'})
   if(!response?.ok()||new URL(page.url()).origin!==origin)throw Error('Loot Drop unavailable')
  }
  await open(origin+'/rebuilds')
  const selector='a[href^="/rebuild/"]'
  await page.locator(selector).first().waitFor()
  const candidates=new Map(),warnings=[],comparisons=[]
  for(const term of queries){
   const search=page.getByPlaceholder('Search rebuild plans...')
   await search.fill(term)
   // The site debounces its client-side filter. Ignore stale or unrelated cards.
   await page.waitForTimeout(650)
   const cards=await page.locator(selector).evaluateAll(as=>as.map(a=>[a.pathname,a.innerText]))
   if(cards.length&&!cards.some(([,body])=>body.includes('Based on ')))throw Error('Unexpected Loot Drop card format')
   if(!cards.length&&!await page.getByText(/No rebuild opportunities match/i).isVisible())throw Error('Loot Drop search did not finish')
   let matched=false
   for(const [path,body] of cards){
    if(!/^\/rebuild\/\d+-[a-z0-9-]+$/i.test(path))continue
    const summary=body.split('\n')[3]?.toLowerCase()||''
    if(!summary.includes(term))continue
    matched=true
    const url=origin+path
    candidates.set(url,[...candidates.get(url)||[],term])
   }
   if(cards.length&&!matched)warnings.push('No visible summary confirmed the term '+term)
  }
  for(const [url,terms] of [...candidates].slice(0,6)){
   try{
    await open(url)
    await page.getByText(/^build difficulty$/i).first().waitFor({timeout:3500}).catch(()=>{})
    const plan=parsePlan(await page.locator('body').innerText(),url)
    comparisons.push({...plan,terms})
   }catch{warnings.push('Could not read '+url)}
  }
  let stats=null
  if(category){
   const slug=category.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')
   const url=origin+'/deep-dive/'+slug
   try{await open(url);stats=parseStats(await page.locator('body').innerText(),url)}
   catch{warnings.push('Category unavailable: '+url)}
  }
  return {comparisons,warnings,stats}
 }finally{await browser.close()}
}
