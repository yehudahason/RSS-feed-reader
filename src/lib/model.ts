import samples from '../../data/sample-feeds.json'
export type Layout = 'list'|'grid'|'compact'
export type Theme = 'light'|'dark'|'system'|'contrast'
export type Feed = {id:string; title:string; feedUrl:string; siteUrl:string; description:string; icon?:string; category:string; status:'pending'|'active'|'stale'|'error'; fetchedAt?:string; error?:string; retryAt?:number; failures?:number}
export type Article = {id:string; feedId:string; title:string; url:string; description:string; content:string; author:string; publishedAt:string|null; firstSeenAt?:number; imageUrl?:string; sample?:boolean}
export type Preferences = {layout:Layout; theme:Theme; refresh:number; fontSize:number; lineHeight:number; lineLength:number; readerFont:'serif'|'sans'; reducedMotion:boolean}
export type Store = {feeds:Feed[]; categories:string[]; items:Article[]; read:Record<string,number>; saved:Record<string,number>; preferences:Preferences; lastUpdated?:string; lastVisit:number}
export type FeedResult = {title:string; feedUrl:string; siteUrl:string; description:string; icon?:string; fetchedAt:string; items:Omit<Article,'feedId'>[]; partial?:boolean}
export const defaults:Preferences={layout:'list',theme:'system',refresh:30,fontSize:19,lineHeight:1.7,lineLength:720,readerFont:'serif',reducedMotion:false}
export const catalog:Feed[]=samples.categories.flatMap(c=>c.feeds.map(f=>({...f,id:f.feedUrl,category:c.name,status:'pending' as const})))
export const initialCategories=samples.categories.map(c=>c.name)
const topics:Record<string,[string,string][]> = {
 'Frontend':[
 ['A more resilient approach to responsive layouts','Explore flexible grids, container queries and layout patterns that make interfaces work with real content.'],
 ['Building interfaces that work for everyone','A reading prompt on keyboard interaction, semantic HTML, and making visual design more inclusive.'],
 ['Understanding the modern CSS cascade','Consider how layers, specificity and component styles work together in a maintainable codebase.'],
 ['Better feedback in React applications','Explore loading states, optimistic updates and the small details that make a product feel responsive.']],
 'Design':[
 ['Designing for the way people actually read','A reading prompt on information hierarchy, contrast, and creating interfaces that are easy to scan.'],
 ['From design tokens to a consistent interface','Consider how a small system of spacing, typography and color supports consistent product decisions.'],
 ['The quiet details of great product design','Explore purposeful whitespace, meaningful feedback and the art of removing distractions.']],
 'Backend & DevOps':[
 ['A practical look at edge caching','Explore strategies for reducing latency, handling stale responses and making distributed services resilient.'],
 ['Making deployments more predictable','A reading prompt on observability, incremental rollouts and repeatable infrastructure.'],
 ['Choosing the right boundaries for your services','Consider how to balance simplicity, performance and operational complexity.']],
 'General Tech':[
 ['Building software that is easier to maintain','Explore the tradeoffs between new features, technical debt and long-term developer experience.'],
 ['What makes a useful engineering tool?','A reading prompt about practical workflows, reliability and the human side of software development.']],
 'AI & ML':[
 ['Making retrieval systems more useful','Explore the tradeoffs between indexing, retrieval quality and evaluation for AI-assisted tools.'],
 ['A closer look at practical AI workflows','Consider where language models help, how to measure their output and when simpler tools are better.']]
}
function sampleItems():Article[]{
 const order=[7,11,17,2,8,0,15,3,12,6,18,1,13,9,4,16,10,14,5]
 return order.flatMap((fi,i)=>{
  const feed=catalog[fi], ts=topics[feed.category]
  return Array.from({length:3},(_,j)=>{
   const [title,description]=ts[(i+j)%ts.length]
   const time=Date.now()-(i+2+j*20)*3600000
   return {id:'sample-'+fi+'-'+j,feedId:feed.id,title,url:feed.siteUrl,description,content:'<p>'+description+'</p><p>This is an illustrative reading prompt, not an article from the named source. Refresh feeds to replace samples with real articles.</p>',author:'',publishedAt:new Date(time).toISOString(),sample:true}
  })
 })
}
export const emptyStore=():Store=>({feeds:[],categories:[],items:[],read:{},saved:{},preferences:{...defaults},lastVisit:Date.now()})
export const initialStore=():Store=>({...emptyStore(),feeds:catalog,categories:initialCategories,items:sampleItems()})
export const storageKey='frontpage-v1'
// Retired curated endpoints: keep existing subscriptions and imported OPML files working.
const feedUrlUpdates=new Map([
 ['https://www.figma.com/blog/feed/','https://www.figma.com/blog/feed/atom.xml'],
 ['https://www.netlify.com/blog/index.xml','https://www.netlify.com/feed.xml']
])
function migrateFeedUrls(s:Store):Store {
 const ids=new Map<string,string>(),feeds=new Map<string,Feed>()
 for(const f of s.feeds){
  const url=feedUrlUpdates.get(f.feedUrl)||f.feedUrl
  const id=url!==f.feedUrl?url:feedUrlUpdates.get(f.id)||f.id
  if(id!==f.id)ids.set(f.id,id)
  const next:Feed=url!==f.feedUrl?{...f,id,feedUrl:url,status:'pending',fetchedAt:undefined,error:undefined,retryAt:undefined,failures:0}:{...f,id}
  // Prefer the subscription already using the replacement URL if both exist.
  if(!feeds.has(id)||id===f.id)feeds.set(id,next)
 }
 if(!ids.size&&s.feeds.every(f=>!feedUrlUpdates.has(f.feedUrl)))return s
 const rekey=(id:string)=>{
  for(const [oldId,newId] of ids)if(id.startsWith(oldId+'::'))return newId+id.slice(oldId.length)
  return id
 }
 const items=[...new Map(s.items.map(i=>{
  const next={...i,id:rekey(i.id),feedId:ids.get(i.feedId)||i.feedId}
  return [next.id,next] as const
 })).values()]
 const rekeyState=(values:Record<string,number>)=>{
  const next:Record<string,number>={}
  for(const [key,time] of Object.entries(values)){const id=rekey(key);next[id]=Math.max(next[id]||0,time)}
  return next
 }
 return {...s,feeds:[...feeds.values()],items,read:rekeyState(s.read),saved:rekeyState(s.saved)}
}
// Return the raw value as well, so a tab can distinguish its own last write
// from a newer external snapshot without comparing entire object graphs.
export function readStoredStore():{raw:string;store:Store}|null {
 const raw=localStorage.getItem(storageKey) // access errors must not look like a deliberate clear
 try { if(raw){const s=JSON.parse(raw);if(Array.isArray(s.feeds)&&Array.isArray(s.items)&&Array.isArray(s.categories)&&s.read&&s.saved)return {raw,store:migrateFeedUrls({...s,preferences:{...defaults,...s.preferences},lastVisit:s.lastVisit||Date.now()})}} } catch { /* corrupted/unavailable storage */ }
 return null
}
export function loadStore():Store {try{return readStoredStore()?.store??initialStore()}catch{return initialStore()}}
export function writeStore(store:Store):string|null {
 for(const includeContent of [true,false]){
  try{const raw=JSON.stringify({...store,items:store.items.map(i=>({...i,content:includeContent?i.content.slice(0,30000):''}))});localStorage.setItem(storageKey,raw);return raw}catch{ /* retry without cached article bodies */ }
 }
 return null
}
export function persist(store:Store){return writeStore(store)!==null}
export function normalizeUrl(raw:string) {
 const u=new URL(raw.trim());if(!['http:','https:'].includes(u.protocol)||u.username||u.password) throw Error('Enter a valid HTTP or HTTPS feed URL.')
 u.hash='';return feedUrlUpdates.get(u.href)||u.href
}
export async function fetchFeed(url:string,refresh=false):Promise<FeedResult>{
 const endpoint=new URL('/api/feed',location.origin);endpoint.searchParams.set('url',url);if(refresh)endpoint.searchParams.set('refresh','1')
 const res=await fetch(endpoint,{signal:AbortSignal.timeout(13000)})
 let data;try{data=await res.json()}catch{throw Error('The feed service is currently unavailable.')}
 if(!res.ok)throw Error(data.error||'Feed could not be fetched.')
 return data
}
export function applyFeed(s:Store,id:string,result:FeedResult):Store{
 const feed=s.feeds.find(f=>f.id===id);if(!feed)return s
 const old=s.items.filter(i=>i.feedId===id&&!i.sample)
 const previous=new Map(old.map(i=>[i.id,i])),now=Date.now()
 const incoming=result.items.map(i=>{const articleId=id+'::'+i.id,existing=previous.get(articleId);return {...i,id:articleId,feedId:id,firstSeenAt:existing?existing.firstSeenAt??dateValue(existing):now}})
 const merged=[...new Map([...old,...incoming].map(i=>[i.id,i])).values()].sort((a,b)=>dateValue(b)-dateValue(a))
 const keep=merged.filter((i,index)=>index<150||s.saved[i.id])
 const latest=merged.find(i=>i.publishedAt)?.publishedAt
 const keptIds=new Set(keep.map(i=>i.id));const discarded=new Set(s.items.filter(i=>i.feedId===id&&!keptIds.has(i.id)).map(i=>i.id))
 const read=Object.fromEntries(Object.entries(s.read).filter(([key])=>!discarded.has(key)));const saved=Object.fromEntries(Object.entries(s.saved).filter(([key])=>!discarded.has(key)))
 return {...s,read,saved,feeds:s.feeds.map(f=>f.id===id?{...f,feedUrl:result.feedUrl||f.feedUrl,siteUrl:result.siteUrl,description:result.description,icon:result.icon,status:latest&&Date.now()-Date.parse(latest)>30*86400000?'stale':'active',error:result.partial?'Some malformed entries were skipped.':undefined,fetchedAt:result.fetchedAt,retryAt:undefined,failures:0}:f),items:[...s.items.filter(i=>i.feedId!==id),...keep],lastUpdated:result.fetchedAt}
}
export function failFeed(s:Store,id:string,error:string):Store {
 return {...s,feeds:s.feeds.map(f=>{if(f.id!==id)return f;const failures=(f.failures||0)+1;return {...f,status:'error',error,failures,retryAt:Date.now()+Math.min(3600000,30000*2**Math.min(failures-1,7))}})}
}
export const dateValue=(i:Article)=>i.publishedAt?Date.parse(i.publishedAt)||0:0
export const arrivalTime=(i:Article)=>i.firstSeenAt??dateValue(i)
export function relativeTime(value:string|null|undefined) {
 if(!value)return 'No date'
 const delta=Date.now()-Date.parse(value);if(!Number.isFinite(delta))return 'No date'
 if(delta<60000)return 'Just now';if(delta<3600000)return Math.floor(delta/60000)+'m ago';if(delta<86400000)return Math.floor(delta/3600000)+'h ago';if(delta<7*86400000)return Math.floor(delta/86400000)+'d ago'
 return new Date(value).toLocaleDateString('en',{month:'short',day:'numeric',year:new Date(value).getFullYear()!==new Date().getFullYear()?'numeric':undefined})
}
export function countLabel(count:number){return count>99?'99+':String(count)}
export function getCategoryColor(category:string){const colors=['blue','pink','amber','indigo','purple'];const index=initialCategories.indexOf(category);return colors[index>=0?index:0]}
export function filterArticles(s:Store,scope:string,query:string,unread:boolean,sort:string,category='',feed='',days=0){
 const q=query.trim().toLocaleLowerCase()
 const feeds=new Map(s.feeds.map(f=>[f.id,f]))
 return s.items.filter(i=>{
  const f=feeds.get(i.feedId)
  return !!f&&(scope==='all'||scope==='saved'&&!!s.saved[i.id]||scope==='unread'&&!s.read[i.id]||scope==='category:'+f.category||scope==='feed:'+f.id)&&(!unread||!s.read[i.id])&&(!category||f.category===category)&&(!feed||i.feedId===feed)&&(!days||dateValue(i)>=Date.now()-days*86400000)&&(!q||(i.title+' '+i.description+' '+f.title).toLocaleLowerCase().includes(q))
 }).sort((a,b)=>sort==='oldest'?dateValue(a)-dateValue(b):sort==='saved'?(s.saved[b.id]||0)-(s.saved[a.id]||0):dateValue(b)-dateValue(a))
}
export class DuplicateFeedError extends Error { constructor(){super('You already follow this feed.');this.name='DuplicateFeedError'} }
export type ImportEntry={title:string;url:string;category:string;duplicate:boolean;invalid?:boolean}
export function parseOpml(xml:string,existing:string[]):ImportEntry[]{
 const doc=new DOMParser().parseFromString(xml,'application/xml')
 if(doc.querySelector('parsererror')||doc.documentElement.localName.toLowerCase()!=='opml')throw Error('Choose a valid OPML file.')
 const seen=new Set(existing),result:ImportEntry[]=[]
 const visit=(node:Element,parents:string[])=>{
  for(const el of Array.from(node.children).filter(e=>e.localName.toLowerCase()==='outline')){
   const attr=Object.fromEntries(Array.from(el.attributes).map(a=>[a.name.toLowerCase(),a.value]))
   const name=attr.title||attr.text||''
   if(attr.xmlurl){let url=attr.xmlurl,invalid=false;try{url=normalizeUrl(url)}catch{invalid=true}const duplicate=seen.has(url);seen.add(url);result.push({title:name||url,url,category:parents.join(' / '),duplicate,invalid})}
   else visit(el,name?[...parents,name]:parents)
  }
 }
 const body=doc.querySelector('body');if(!body)throw Error('The OPML file has no subscription list.');visit(body,[]);return result
}
export function exportOpml(feeds:Feed[],categories:string[]){
 const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!))
 const row=(f:Feed)=>'<outline type="rss" text="'+escape(f.title)+'" title="'+escape(f.title)+'" xmlUrl="'+escape(f.feedUrl)+'" htmlUrl="'+escape(f.siteUrl)+'"/>'
 return '<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>Frontpage subscriptions</title></head><body>'+categories.map(c=>'<outline text="'+escape(c)+'">'+feeds.filter(f=>f.category===c).map(row).join('')+'</outline>').join('')+feeds.filter(f=>!categories.includes(f.category)).map(row).join('')+'</body></opml>'
}
export function sanitizeContent(html:string,base:string){
 const doc=new DOMParser().parseFromString(html,'text/html')
 const allowed=new Set(['P','DIV','SPAN','H1','H2','H3','H4','H5','H6','UL','OL','LI','BLOCKQUOTE','PRE','CODE','STRONG','B','EM','I','U','S','A','IMG','FIGURE','FIGCAPTION','HR','BR','TABLE','THEAD','TBODY','TR','TH','TD','DL','DT','DD','SUP','SUB'])
 doc.querySelectorAll('script,style,iframe,object,embed,form,button,nav,aside,header,footer,svg,math,template,[role="advertisement"],.advertisement,.ad,.ads').forEach(e=>e.remove())
 for(const el of Array.from(doc.body.querySelectorAll('*'))){
  if(!allowed.has(el.tagName)){el.replaceWith(...el.childNodes);continue}
  const attrs=['A','IMG'].includes(el.tagName)?(el.tagName==='A'?['href']:['src','alt']):[]
  for(const a of Array.from(el.attributes))if(!attrs.includes(a.name))el.removeAttribute(a.name)
  const attr=el.tagName==='A'?'href':el.tagName==='IMG'?'src':''
  if(attr){try{const url=new URL(el.getAttribute(attr)||'',base);if(!['http:','https:'].includes(url.protocol))throw Error();el.setAttribute(attr,url.href)}catch{el.removeAttribute(attr)}}
  if(el.tagName==='A'){el.setAttribute('target','_blank');el.setAttribute('rel','noopener noreferrer')}
  if(el.tagName==='IMG'){el.setAttribute('alt',el.getAttribute('alt')||'');el.setAttribute('loading','lazy');el.setAttribute('referrerpolicy','no-referrer')}
  if(/^H[1-6]$/.test(el.tagName)){const h=doc.createElement('h'+Math.min(6,Number(el.tagName[1])+1));h.append(...el.childNodes);el.replaceWith(h)}
 }
 return doc.body.innerHTML
}
