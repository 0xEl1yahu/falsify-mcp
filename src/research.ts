import { readCategory, readSite, errorMessage } from './site.ts'
import { opportunityPoints, rankOpportunities, riskFramework, riskIndex, requiredPrice } from './scoring.ts'
import type { CategoryReader, CategoryStats, InferredOpportunity, ResearchInput, RiskAnswers, SearchSpec, SiteReader } from './types.ts'
export const base = 'https://www.loot-drop.io'
const norm=(s:string)=>s.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
const words=(s:string)=>s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]
export function plan({idea,proposalName,terms=[],category}:ResearchInput):SearchSpec{
 const implicit=idea.match(/^([A-Z][\w.-]*)\s+(?:is|helps|coordinates|orchestrates|provides|manages|builds|automates|lets|runs|schedules)\b/)?.[1]
 const name=(proposalName||implicit||'').trim()
 const description=name?idea.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'gi'),' '):idea
 const queries=terms.slice()
 if(!queries.length&&words(description).length>1){
  const stop=new Set('this that with from want build platform helps company make using would tool idea product startup project have will about'.split(' '))
  queries.push(...words(description).filter(w=>w.length>3&&!stop.has(w)))
 }
 const clean=[...new Set(queries.map(q=>q.trim().toLowerCase()).filter(q=>norm(q)&&(!name||!norm(q).includes(norm(name)))&&!/[:/@]/.test(q)))].slice(0,4)
 if(!clean.length)throw Error('Describe what the proposal does or supply functional terms. A name alone is insufficient.')
 // Never send the proposal name in a category path either.
 if(category&&name&&norm(category).includes(norm(name)))throw Error('Supply a generic Loot Drop product category.')
 return {name,queries:clean,category:category?.trim()||null}
}
export async function research(input:ResearchInput,read:SiteReader=readSite){
 const spec=plan(input)
 const seen=new Set<string>()
 const common={proposal:{name:spec.name||null,idea:input.idea,kind:'new proposal'},source:'Loot Drop',checked:new Date().toISOString(),queries:spec.queries,category:spec.category,framework:base+'/why-they-fail',riskFramework}
 try{
  // Only functional queries and category are sent to the retrieval layer.
  const {comparisons,stats,warnings}=await read({...spec,name:''})
  const matches=comparisons.filter(c=>{
   if(spec.name&&[c.company,c.rebuild].some(x=>norm(x)===norm(spec.name)))return false
   if(seen.has(c.url))return false
   seen.add(c.url)
   return true
  })
  return {...common,stats,opportunities:rankOpportunities(matches).slice(0,6),
   relevanceMatches:[...matches].sort((a,b)=>b.terms.length-a.terms.length||a.url.localeCompare(b.url)).slice(0,6),
   opportunityRanking:'Market potential, scalability, ease of building, phrase overlap, URL; unknown ratings last in each dimension.',
   retrievalLimit:'Bounded HTTP discovery from public HTML and sitemap, not a complete database search.',
   warnings,status:warnings.length?'partial':matches.length?'ok':'no_matches'}
 }catch(e){return {...common,stats:null,opportunities:[],relevanceMatches:[],warnings:[errorMessage(e)],status:'unavailable'}}
}
export interface AssessmentInput {
 category?:string
 answers:RiskAnswers
 opportunity?:InferredOpportunity
 unitCost?:number
}
export async function assess(input:AssessmentInput,read:CategoryReader=readCategory){
 let stats:CategoryStats|null=null
 const warnings:string[]=[]
 if(input.category){
  try{stats=await read(input.category)}catch(e){warnings.push(errorMessage(e))}
 }
 const inferred=input.opportunity?{
  provenance:'Falsify assessment; supplied by host from evidence, not a published Loot Drop rating',
  ratings:input.opportunity,
  points:opportunityPoints({market:input.opportunity.market.value,scalability:input.opportunity.scalability.value,difficulty:input.opportunity.difficulty.value})
 }:null
 return {source:'Loot Drop',checked:new Date().toISOString(),category:input.category??null,stats,opportunity:inferred,
  risk:riskIndex(input.answers,stats),
  ...(input.unitCost===undefined?{}:{requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction:requiredPrice(input.unitCost)}),
  warnings}
}
