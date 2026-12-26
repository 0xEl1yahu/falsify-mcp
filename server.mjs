import {lookup} from './loot.mjs'
import {readFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {createServer} from 'node:http'
const prompt=readFileSync(new URL('./prompt.md',import.meta.url),'utf8')
const str={type:'string',minLength:1,maxLength:6000}
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
const tools=[]
const handlers=new Map()
function add(name,description,inputSchema,fn,remote=false){
 tools.push({name,description,inputSchema,annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:!remote,openWorldHint:remote}})
 handlers.set(name,fn)
}
function validate(v,s){
 if(s.type==='object'){
  if(!v||typeof v!=='object'||Array.isArray(v)||s.required.some(k=>!Object.hasOwn(v,k)))throw Error('Missing required fields: '+s.required.join(', '))
  for(const [k,x] of Object.entries(v)){if(!Object.hasOwn(s.properties,k))throw Error('Unknown field'); validate(x,s.properties[k])}
 }else if(s.type==='array'){
  if(!Array.isArray(v)||v.length>s.maxItems) throw Error('Expected up to '+s.maxItems+' entries')
  v.forEach(x=>validate(x,s.items))
 }else if(typeof v!=='string'||!v.trim()||v.length>s.maxLength||(s.enum&&!s.enum.includes(v)))throw Error('Invalid text or enum value')
}
add('research_idea','Research a NEW proposal. Pass only the product function in idea. Keep the name separate in proposalName. Derive up to four public search phrases in terms and a Loot Drop product type in category. Never search a company name.',obj({idea:str,proposalName:str,category:str,terms:{type:'array',items:{type:'string',maxLength:60},maxItems:4}},['idea']),async input=>({method:prompt,...await lookup(input)}),true)
const versions=['2025-11-25','2025-06-18','2025-03-26','2024-11-05']
const err=(id,code,message)=>({jsonrpc:'2.0',id,error:{code,message}})
async function handle(raw){
 let m
 try{m=JSON.parse(raw)}catch{return err(null,-32700,'Parse error')}
 if(m?.jsonrpc!=='2.0'||typeof m.method!=='string')return err(null,-32600,'Invalid request')
 const {id,method,params:p}=m
 if(id===undefined)return
 const ok=result=>({jsonrpc:'2.0',id,result})
 if(method==='initialize')return ok({protocolVersion:versions.includes(p?.protocolVersion)?p.protocolVersion:versions[0],serverInfo:{name:'falsify',version:'0.6.0'},capabilities:{tools:{}}})
 if(method==='ping')return ok({})
 if(method==='tools/list')return ok({tools})
 if(method!=='tools/call')return err(id,-32601,'Method not found')
 const tool=tools.find(t=>t.name===p?.name)
 if(!tool)return err(id,-32602,'Unknown tool')
 try{validate(p.arguments,tool.inputSchema);const result=await handlers.get(tool.name)(p.arguments)
 return ok({content:[{type:'text',text:JSON.stringify(result)}]})}
 catch(e){return ok({isError:true,content:[{type:'text',text:e.message}]})}
}
export async function httpHandler(req,res){
 const end=(code,msg='')=>{res.writeHead(code,{'content-type':'application/json'});res.end(msg)}
 if(req.headers.origin||!['127.0.0.1','localhost'].includes(req.headers.host?.split(':')[0]))return end(403)
 if(req.url!=='/mcp')return end(404)
 if(req.method!=='POST')return end(405)
 if(!req.headers['content-type']?.startsWith('application/json'))return end(415)
 try{let body='';req.setEncoding('utf8');for await(const part of req){body+=part;if(body.length>1000000)return end(413)}
 const result=await handle(body);return result?end(200,JSON.stringify(result)):end(202)}catch{end(400)}
}
if(process.argv.includes('--http')){
 const port=Number(process.env.PORT||8765)
 const server=createServer(httpHandler)
 server.on('error',e=>{console.error(e.message);process.exitCode=1})
 server.listen(port,'127.0.0.1',()=>console.error('http://127.0.0.1:'+server.address().port+'/mcp'))
}else if(!process.argv.includes('--handler-only')){
 createInterface({input:process.stdin}).on('line',async line=>{const result=await handle(line);if(result)console.log(JSON.stringify(result))})
}
