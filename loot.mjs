import {readSite} from './site.mjs'
export const base='https://www.loot-drop.io'
const norm=s=>s.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
const words=s=>s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]
export function plan({idea,proposalName,terms=[],category}){
 const implicit=idea.match(/^([A-Z][\w.-]*)\s+(?:is|helps|coordinates|orchestrates|provides|manages|builds|automates|lets|runs|schedules)\b/)?.[1]
 const name=(proposalName||implicit||'').trim()
 const description=name?idea.split(name).join(' '):idea
 const queries=terms.slice()
 // Prefer the host's public functional phrases. Use a small lexical fallback.
 if(!queries.length&&words(description).length>1){
  const stop=new Set('this that with from want build platform helps company make using would tool idea product startup project have will about'.split(' '))
  queries.push(...words(description).filter(w=>w.length>3&&!stop.has(w)))
 }
 const clean=[...new Set(queries.map(q=>q.trim().toLowerCase()).filter(q=>norm(q)&&(!name||!norm(q).includes(norm(name)))&&!/[:/@]/.test(q)))].slice(0,4)
 if(!clean.length)throw Error('Describe what the proposal does or supply functional terms. A name alone is insufficient.')
 return {name,queries:clean,category:category?.trim()||null}
}
export async function lookup(input,read=readSite){
 const spec=plan(input)
 const {comparisons,stats,warnings}=await read(spec)
 const seen=new Set()
 const matches=comparisons.filter(c=>{
  if(spec.name&&[c.company,c.rebuild].some(x=>norm(x)===norm(spec.name)))return false
  if(seen.has(c.url))return false
  seen.add(c.url)
  return true
 })
 return {proposal:{name:spec.name||null,idea:input.idea,kind:'new proposal'},source:'Loot Drop',checked:new Date().toISOString(),queries:spec.queries,category:spec.category,stats,comparisons:matches,warnings,status:warnings.length?'partial':matches.length?'ok':'no_matches',framework:base+'/why-they-fail'}
}
