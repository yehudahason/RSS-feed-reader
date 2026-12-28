import {describe,it,expect} from 'vitest'
import {readFileSync} from 'node:fs'
import {applyFeed, catalog, emptyStore, exportOpml, failFeed, filterArticles, initialStore, loadStore, normalizeUrl, parseOpml, persist, sanitizeContent, type FeedResult} from '../src/lib/model'
describe('reading data',()=>{
 it('loads all 19 curated sources with five categories and sample content',()=>{const s=initialStore();expect(s.feeds).toHaveLength(19);expect(s.categories).toHaveLength(5);expect(s.items).toHaveLength(57);expect(s.items.every(i=>i.sample)).toBe(true)})
 it('filters, searches, sorts, and tracks saved and read items',()=>{const s=initialStore(),i=s.items[0];s.read[i.id]=1;s.saved[i.id]=2;expect(filterArticles(s,'saved','',false,'saved')).toEqual([i]);expect(filterArticles(s,'all','',true,'newest')).not.toContain(i);expect(filterArticles(s,'all',i.title,false,'newest')).toContain(i);expect(filterArticles(s,'feed:'+i.feedId,'',false,'newest')).toHaveLength(3);const list=filterArticles(s,'all','',false,'oldest');expect(Date.parse(list[0].publishedAt!)).toBeLessThan(Date.parse(list.at(-1)!.publishedAt!))})
 it('persists preferences and bookmarks',()=>{const s=initialStore();s.preferences.layout='grid';s.saved[s.items[0].id]=1;expect(persist(s)).toBe(true);expect(loadStore().preferences.layout).toBe('grid');expect(loadStore().saved).toEqual(s.saved)})
 it('migrates retired Figma and Netlify subscriptions without losing reading state',()=>{
  const s=initialStore()
  const urls=[['https://www.figma.com/blog/feed/','https://www.figma.com/blog/feed/atom.xml'],['https://www.netlify.com/blog/index.xml','https://www.netlify.com/feed.xml']]
  for(const [oldUrl,newUrl] of urls){
   const f=s.feeds.find(f=>f.feedUrl===newUrl)!
   const sample=s.items.find(i=>i.feedId===f.id)!
   s.items=s.items.map(i=>i.feedId===f.id?{...i,feedId:oldUrl}:i)
   const id=oldUrl+'::article-1'
   s.items.push({...sample,id,feedId:oldUrl,sample:false})
   s.saved[id]=5;s.read[id]=3;s.saved[sample.id]=4
   s.feeds=s.feeds.map(feed=>feed===f?{...f,id:oldUrl,feedUrl:oldUrl,title:'My '+f.title,status:'error',error:'404',fetchedAt:new Date().toISOString(),retryAt:Date.now()+60000,failures:2}:feed)
  }
  expect(persist(s)).toBe(true)
  const migrated=loadStore()
  expect(migrated.feeds).toHaveLength(19)
  for(const [oldUrl,newUrl] of urls){
   expect(migrated.feeds.find(f=>f.id===newUrl)).toMatchObject({feedUrl:newUrl,status:'pending',title:expect.stringMatching(/^My /),failures:0})
   expect(migrated.feeds.find(f=>f.id===newUrl)?.retryAt).toBeUndefined()
   expect(migrated.items.find(i=>i.id===newUrl+'::article-1')?.feedId).toBe(newUrl)
   expect(migrated.saved[newUrl+'::article-1']).toBe(5)
   expect(migrated.read[newUrl+'::article-1']).toBe(3)
   expect(migrated.items.some(i=>i.feedId===oldUrl)).toBe(false)
   expect(normalizeUrl(oldUrl)).toBe(newUrl)
  }
  expect(Object.keys(migrated.saved)).toHaveLength(4)
  persist(migrated);expect(loadStore()).toEqual(migrated)
 })
 it('does not duplicate corrected subscriptions or re-add removed feeds',()=>{
  const s=initialStore()
  const current=s.feeds.find(f=>f.title==='Figma Blog')!
  const old='https://www.figma.com/blog/feed/'
  s.feeds=[...s.feeds,{...current,id:old,feedUrl:old,status:'error'}]
  s.feeds=s.feeds.filter(f=>f.title!=='Netlify Blog')
  persist(s)
  const migrated=loadStore()
  expect(migrated.feeds.filter(f=>f.title==='Figma Blog')).toEqual([current])
  expect(migrated.feeds.some(f=>f.title==='Netlify Blog')).toBe(false)
  expect(parseOpml('<opml><body><outline xmlUrl="'+old+'"/></body></opml>',[current.feedUrl])[0]).toMatchObject({url:current.feedUrl,duplicate:true})
 })
 it('merges and deduplicates real articles, replaces feed samples',()=>{const s=initialStore(),feed=s.feeds[0],result:FeedResult={title:'Real feed',siteUrl:feed.siteUrl,feedUrl:feed.feedUrl,description:'desc',fetchedAt:new Date().toISOString(),items:[{id:'123',title:'Real title',description:'description',content:'',url:feed.siteUrl,author:'',publishedAt:new Date().toISOString()}]};const a=applyFeed(s,feed.id,result),b=applyFeed(a,feed.id,result);expect(b.items.filter(i=>i.feedId===feed.id)).toHaveLength(1);expect(b.items.find(i=>i.feedId===feed.id)?.sample).toBeUndefined();expect(b.feeds[0].status).toBe('active');expect(failFeed(b,feed.id,'404').feeds[0].fetchedAt).toBe(result.fetchedAt)})
 it('validates HTTP URLs',()=>{expect(normalizeUrl('https://example.com/a#foo')).toBe('https://example.com/a');expect(()=>normalizeUrl('javascript:alert(1)')).toThrow()})
 it('parses OPML duplicates, nested categories and case variations',()=>{const xml=readFileSync('data/sample-feeds.opml','utf8');const entries=parseOpml(xml,[]);expect(entries).toHaveLength(25);expect(entries.filter(e=>e.duplicate)).toHaveLength(5);expect(entries.find(e=>e.category==='Nested Category / Subcategory')?.duplicate).toBe(true);expect(entries.find(e=>e.title==='web.dev (no type)')).toBeDefined();expect(parseOpml(exportOpml(catalog,initialStore().categories),[])).toHaveLength(19)})
 it('sanitizes scripts, events, unsafe links, embeds and heading structure',()=>{const result=sanitizeContent('<h1>Hello</h1><script>alert(1)</script><img src="/pic" onerror="alert(1)"><a href="javascript:alert(1)">bad</a><iframe src="https://example.com"></iframe><pre><code>x</code></pre>','https://example.com');expect(result).toContain('<h2>Hello</h2>');expect(result).toContain('alt=""');expect(result).toContain('https://example.com/pic');expect(result).not.toMatch(/script|onerror|javascript|iframe/);expect(result).toContain('<pre><code>x</code></pre>')})
})
