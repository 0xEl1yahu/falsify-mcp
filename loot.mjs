export const base='https://www.loot-drop.io'
export const snapshot={
 checked:'2026-12-26',category:'Developer Tools',url:base+'/deep-dive/developer-tools',
 failures:65,reportedFundingUSD:702000000,averageYears:3.7,
 sharesPercent:{Competition:76.9,'No Market Need':15.4,'Product/Tech Failure':3.1,'Unit Economics':1.5,'Team/Founder Conflict':1.5,'Ran Out of Cash':1.5},
 examples:[
  {company:'Sider',rebuild:'ContextCode',cause:'Competition',market:'High',scalability:'4/5',difficulty:'Easy',url:base+'/rebuild/2494-sider',scope:'Automated code review'},
  {company:'Dev Tools AI',rebuild:'CodeGuard AI',cause:'Competition',market:'Medium',scalability:'3/5',difficulty:'Medium',url:base+'/rebuild/1256-dev-tools-ai',scope:'Code security and compliance'}
 ]
}
export function lookup({idea,category}){
 const dev=category?category.trim().toLowerCase()==='developer tools':/\b(developer tools?|coding agents?|git worktrees?|code review|software development|devtools)\b/i.test(idea)
 return {idea,source:'Loot Drop only',suggestedCategory:dev?snapshot.category:category||null,
   categoryBasis:category?'host supplied':'keyword suggestion; confirm fit',
   snapshot:dev?snapshot:null,ideaRating:null,
   evidenceStatus:dev?'Cached category and two adjacent examples. Check the database for an exact match.':'No cached category. Use the linked Loot Drop pages with host browsing.',
   browse:[base+'/database-view',base+'/deep-dives',base+'/rebuilds',base+'/why-they-fail',base+'/faq'],
   interpretation:'Percentages describe failures in this category. Ratings belong to individual rebuilds. Never infer a success probability or a score for an unlisted idea.'}
}
