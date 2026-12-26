import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { CAUSES } from './types.ts'
import type { Cause, SiteReader, CategoryReader } from './types.ts'
import { research, assess } from './research.ts'

const method = readFileSync(new URL('../prompt.md', import.meta.url), 'utf8')
const text = z.string().trim().min(1).max(6000)
const reason = z.string().trim().min(1).max(2000)
const category = z.string().trim().min(1).max(80)
const risk = z.object({level:z.union([z.literal(0),z.literal(1),z.literal(2),z.null()]),evidence:reason}).strict()
const responses = z.object(Object.fromEntries(CAUSES.map(c=>[c,risk.optional()])) as Record<Cause, ReturnType<typeof risk.optional>>).strict()
const inferredOpportunity=z.object({
 market:z.object({value:z.enum(['low','medium','high']).nullable(),evidence:reason}).strict(),
 scalability:z.object({value:z.union([z.literal(1),z.literal(2),z.literal(3),z.literal(4),z.literal(5),z.null()]),evidence:reason}).strict(),
 difficulty:z.object({value:z.enum(['easy','medium','hard']).nullable(),evidence:reason}).strict(),
}).strict()
const result=(payload:unknown,isError=false)=>({content:[{type:'text' as const,text:JSON.stringify(payload)}],isError})
const annotations={readOnlyHint:true,destructiveHint:false,idempotentHint:false,openWorldHint:true}
export function createFalsifyServer(deps:{site?:SiteReader;category?:CategoryReader}={}){
 const server=new McpServer({name:'falsify',version:'0.7.0'},{instructions:method})
 server.registerPrompt('falsify_assessment',{description:'Falsify a new business proposal using the Loot Drop research workflow',argsSchema:{idea:text}},({idea})=>({
  messages:[{role:'user',content:{type:'text',text:method+'\n\nUser proposal:\n'+idea}}]
 }))
 server.registerTool('research_idea',{
  description:'Investigate a NEW proposal using only Loot Drop. Separate the proposal name; provide the product function, up to four generic search phrases, and a Loot Drop product type. Returns native ranked opportunities, historical failure shares, and the assessment method.',
  annotations,
  inputSchema:z.object({idea:text,proposalName:text.optional(),category:category.optional(),terms:z.array(z.string().trim().min(1).max(60)).max(4).optional()}).strict()
 },async input=>{
  const output=await research(input,deps.site)
  return result({method,...output},output.status==='unavailable')
 })
 server.registerTool('score_assessment',{
  description:'Calculate separate evidence-based native questionnaire risk and inferred opportunity assessments. Use null for unsupported answers. Category percentages are retrieved directly from Loot Drop. Never invent evidence.',
  annotations,
  inputSchema:z.object({category:category.optional(),answers:responses,opportunity:inferredOpportunity.optional(),unitCost:z.number().finite().nonnegative().optional()}).strict()
 },async input=>result(await assess(input,deps.category)))
 return server
}
