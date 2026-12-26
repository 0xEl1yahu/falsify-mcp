import type { CategoryStats, Cause, Difficulty, HttpReader, Market, Rebuild, Scalability, SearchSpec, SiteResult } from './types.ts'
const origin='https://www.loot-drop.io'
const indexUrl=origin+'/rebuilds'
const maxPlans=20
const maxResponse=4_000_000
const fold=(s:string)=>s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
const decode=(s:string)=>s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(m,k)=>{
 const table: Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '}
 if(k[0]!=='#')return table[k.toLowerCase()]??m
 const n=k[1].toLowerCase()==='x'?parseInt(k.slice(2),16):Number(k.slice(1))
 return n>=0&&n<=0x10ffff?String.fromCodePoint(n):m
})
export function htmlText(html:string){
 return decode(html.replace(/<!--[\s\S]*?-->/g,'').replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'')
  .replace(/<\/?(?:p|div|h[1-6]|li|tr|td|section|header|footer|main|article|br|span)\b[^>]*>/gi,'\n')
  .replace(/<[^>]+>/g,'')).split('\n').map(s=>s.trim()).filter(Boolean).join('\n')
}
function sameSite(value:string,base=origin){
 try {const u=new URL(value,base);return u.origin===origin&&!u.username&&!u.password?u.href:null}catch{return null}
}
function planUrl(value:string,base=origin){
 const url=sameSite(value,base)
 return url&&/^\/rebuild\/\d+-[a-z0-9-]+\/?$/i.test(new URL(url).pathname)?url.split(/[?#]/)[0].replace(/\/$/,''):null
}
export function planLinks(html:string,base:string){
 const result=[]
 for(const a of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)){
  const url=planUrl(decode(a[1]),base)
  if(url)result.push({url,text:htmlText(a[2])})
 }
 return result
}
export function parsePlan(text:string,url:string):Rebuild{
 const lines=text.split('\n').map(x=>x.trim()).filter(Boolean)
 const before=(label:string)=>{
  const i=lines.findIndex(s=>s.toUpperCase()===label)
  return i>0?lines[i-1]:null
 }
 const company=text.match(/Based on the failure of\s+(.+?)(?: ·|\n|$)/i)?.[1]
 const i=lines.findIndex(s=>s.toUpperCase()==='REBUILD PLAN')
 const rebuild=i>=0?lines[i+1]:null
 if(!company||!rebuild)throw Error('Unknown plan format')
 const rating=(label:string,re:RegExp)=>re.test(before(label)||'')?before(label):null
 const concept=text.match(/WHAT TO BUILD\s+([\s\S]*?)(?=\n(?:\d{2}\s*[—–-]|DIED FROM:|$)|$)/i)?.[1]||null
 return {url,company,rebuild,cause:text.match(/DIED FROM:\s*([^\n]+)/i)?.[1]||null,
  market:rating('MARKET POTENTIAL',/^(high|medium|low)$/i)?.toLowerCase() as Market || null,
  scalability:Number(rating('SCALABILITY',/^[1-5]\s*\/\s*5$/)?.[0]) as Scalability || null,
  difficulty:rating('BUILD DIFFICULTY',/^(easy|medium|hard)$/i)?.toLowerCase() as Difficulty || null,
  concept,terms:[]}
}
export function parseStats(text:string,url:string):CategoryStats{
 const failures=text.match(/([\d,]+)\s+failures\b/i)?.[1]
 if(!failures)throw Error('Missing category data')
 const shares:Partial<Record<Cause,number>>=Object.fromEntries([...text.matchAll(/^(Competition|No Market Need|Product\/Tech Failure|Unit Economics|Team\/Founder Conflict|Ran Out of Cash|Legal\/Regulatory)\s+([\d.]+)\s*%/gim)].map(m=>[m[1],Number(m[2])]))
 return {url,failures:Number(failures.replaceAll(',','')),sharesPercent:shares,capital:text.match(/(\$[\d.,]+[KMB]?)\s+capital burned/i)?.[1]||null,averageYears:text.match(/([\d.]+)\s*yr\s+avg lifespan/i)?.[1]||null}
}
export const errorMessage=(err:unknown)=>err instanceof Error?err.message:String(err)
export function httpReader(fetcher:typeof fetch=fetch):HttpReader{
 return async url=>{
  if(!sameSite(url))throw Error('Only Loot Drop URLs are allowed')
  let res
  try{res=await fetcher(url,{redirect:'manual',signal:AbortSignal.timeout(12000),headers:{accept:'text/html, application/xml, text/xml, text/plain'}})}
  catch(e){const cause=e instanceof Error?e.cause:undefined;const code=cause&&typeof cause==='object'&&'code' in cause?String(cause.code):errorMessage(e);throw Error('Loot Drop HTTP request failed: '+code)}
  if(!res.ok)throw Error('Loot Drop HTTP '+res.status)
  if(!res.body)throw Error('Empty HTTP response')
  let size=0
  const decoder=new TextDecoder()
  let html=''
  const reader=res.body.getReader()
  try {for(;;){
   const {done,value}=await reader.read()
   if(done)break
   size+=value.byteLength
   if(size>maxResponse){await reader.cancel();throw Error('HTTP response exceeded size limit')}
   html+=decoder.decode(value,{stream:true})
  }} finally {reader.releaseLock()}
  return html+decoder.decode()
 }
}
const locs=(xml:string)=>Array.from(xml.matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc>/gi),m=>decode(m[1].trim()))
async function sitemap(get:HttpReader){
 const robots=await get(origin+'/robots.txt').catch(()=> '')
 const roots=Array.from(robots.matchAll(/^Sitemap:\s*(\S+)/gim),m=>sameSite(m[1])).filter((v):v is string=>v!==null)
 if(!roots.length)roots.push(origin+'/sitemap.xml')
 const visited=new Set<string>(),plans=new Set<string>()
 const queue=[...new Set(roots)]
 while(queue.length&&visited.size<5){
  const url=queue.shift()!
  if(visited.has(url))continue
  visited.add(url)
  const xml=await get(url).catch(()=> '')
  for(const link of locs(xml)){
   const plan=planUrl(link)
   if(plan)plans.add(plan)
   else if(/<sitemapindex\b/i.test(xml)&&sameSite(link))queue.push(link)
  }
 }
 return [...plans]
}
function termMatches(text:string,queries:string[]){
 const clean=' '+fold(text)+' '
 return queries.filter(q=>clean.includes(' '+fold(q)+' '))
}
export function categoryUrl(category:string){
 const slug=category.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')
 if(!slug)throw Error('Invalid product category')
 return origin+'/deep-dive/'+slug
}
export async function readCategory(category:string,get=httpReader()):Promise<CategoryStats>{
 const url=categoryUrl(category)
 return parseStats(htmlText(await get(url)),url)
}
export async function readSite({queries,category}:SearchSpec,get=httpReader()):Promise<SiteResult>{
 // Read the public HTML and sitemap. Never guess private APIs or execute page scripts.
 const warnings:string[]=[],comparisons:Rebuild[]=[],candidates=new Map<string,string[]>()
 let stats:CategoryStats|null=null,categoryText=''
 let index
 try{index=await get(indexUrl)}
 catch(e){throw Error(errorMessage(e))}
 const indexLinks=planLinks(index,indexUrl)
 for(const {url,text} of indexLinks){
  const terms=termMatches(text,queries)
  if(terms.length)candidates.set(url,terms)
 }
 if(category){
  const url=categoryUrl(category)
  try{
   const html=await get(url)
   categoryText=htmlText(html)
   stats=parseStats(categoryText,url)
   if(!Object.keys(stats.sharesPercent).length)warnings.push('Category failure percentages could not be parsed')
   for(const link of planLinks(html,url))if(!candidates.has(link.url))candidates.set(link.url,[])
  }catch(e){warnings.push('Category unavailable: '+errorMessage(e))}
 }
 // When the index is client-rendered, find known company names in the category text
 // and match those names to real published rebuild URLs from the site's sitemap.
 if(categoryText){
  const text=' '+fold(categoryText)+' '
  const urls=await sitemap(get)
  for(const url of urls){
   const slug=new URL(url).pathname.split('/').pop()!.replace(/^\d+-/,'')
   const name=fold(slug)
   if(name.length>=3&&text.includes(' '+name+' ')&&!candidates.has(url))candidates.set(url,[])
  }
 }
 if(!indexLinks.length)warnings.push('The HTTP index did not expose rebuild links. Only category-linked or sitemap-matched plans can be checked.')
 if(candidates.size>maxPlans)warnings.push('Candidate limit reached; remaining plans were not read.')
 const ranked=[...candidates].sort((a,b)=>b[1].length-a[1].length).slice(0,maxPlans)
 for(let i=0;i<ranked.length;i+=4){
  await Promise.all(ranked.slice(i,i+4).map(async ([url])=>{
   try{
    const plan=parsePlan(htmlText(await get(url)),url)
    const terms=termMatches(plan.concept||'',queries)
    if(terms.length)comparisons.push({...plan,concept:plan.concept?.slice(0,480)??null,terms})
   }catch(e){warnings.push('Could not read '+url+': '+errorMessage(e))}
  }))
 }
 comparisons.sort((a,b)=>b.terms.length-a.terms.length||a.url.localeCompare(b.url))
 // Public HTML links may be paginated or incomplete, so never imply exhaustive search.
 if(!candidates.size)warnings.push('No candidate links discovered in the available HTTP pages.')
 return {comparisons,warnings,stats}
}
