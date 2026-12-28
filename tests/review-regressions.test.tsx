import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../src/App'
import { applyFeed, arrivalTime, initialStore, loadStore, persist, storageKey, type FeedResult } from '../src/lib/model'
import { useStore } from '../src/lib/useStore'

function fresh(){
 const s=initialStore()
 s.feeds=s.feeds.map(f=>({...f,fetchedAt:new Date().toISOString(),status:'active'}))
 s.items=s.items.map(i=>({...i,sample:false}))
 persist(s)
 return s
}

const originalLocks=Object.getOwnPropertyDescriptor(navigator,'locks')
function mockLocks(){
 let tail:Promise<unknown>=Promise.resolve()
 const request=vi.fn((_name:string,callback:()=>unknown)=>{
  const next=tail.then(callback)
  tail=next.catch(()=>{})
  return next
 })
 Object.defineProperty(navigator,'locks',{configurable:true,value:{request}})
 return request
}
afterEach(()=>{
 if(originalLocks)Object.defineProperty(navigator,'locks',originalLocks)
 else Reflect.deleteProperty(navigator,'locks')
 vi.restoreAllMocks()
})

function storageEvent(newValue=localStorage.getItem(storageKey)){
 window.dispatchEvent(new StorageEvent('storage',{key:storageKey,newValue,storageArea:localStorage}))
}

describe('cross-tab persistence regressions',()=>{
 it('preserves bookmarks, settings and read state when a stale tab refreshes, even without storage events',async()=>{
  const s=fresh(),a=renderHook(()=>useStore()),b=renderHook(()=>useStore()),id=s.items[0].id
  await act(async()=>{
   await a.result.current.save(id)
   await a.result.current.mark(id,true)
   await a.result.current.update(state=>({...state,preferences:{...state.preferences,layout:'grid'}}))
  })
  expect(b.result.current.store.saved[id]).toBeUndefined()
  await act(async()=>{await b.result.current.refresh([s.feeds[0].id],true)})
  expect(loadStore().saved[id]).toBeTruthy()
  expect(loadStore().read[id]).toBeTruthy()
  expect(loadStore().preferences.layout).toBe('grid')
  expect(b.result.current.store.saved[id]).toBeTruthy()
 })
 it('keeps a bookmark through a stale tab automatic refresh',async()=>{
  vi.useFakeTimers()
  try{
   const s=fresh()
   s.preferences.refresh=15;persist(s)
   const a=renderHook(()=>useStore()),b=renderHook(()=>useStore()),id=s.items[0].id
   await act(async()=>{await a.result.current.save(id)})
   a.unmount()
   await act(async()=>{await vi.advanceTimersByTimeAsync(15*60000)})
   expect(loadStore().saved[id]).toBeTruthy()
   expect(b.result.current.store.saved[id]).toBeTruthy()
   expect(b.result.current.store.feeds.every(f=>f.status==='error')).toBe(true)
  }finally{vi.useRealTimers()}
 })
 it('receives external snapshots without repersisting them, and uses the latest rather than stale event data',()=>{
  const s=fresh(),tab=renderHook(()=>useStore()),id=s.items[0].id
  const old=localStorage.getItem(storageKey)
  s.saved[id]=42
  persist(s)
  const writes=vi.spyOn(Storage.prototype,'setItem')
  act(()=>storageEvent(old))
  expect(tab.result.current.store.saved[id]).toBe(42)
  expect(writes).not.toHaveBeenCalled()
  act(()=>storageEvent())
  expect(writes).not.toHaveBeenCalled()
 })
 it('serializes simultaneous writes across instances with Web Locks',async()=>{
  const s=fresh(),request=mockLocks(),a=renderHook(()=>useStore()),b=renderHook(()=>useStore())
  const [first,second]=s.items
  await act(async()=>{await Promise.all([a.result.current.save(first.id),b.result.current.save(second.id)])})
  expect(loadStore().saved).toMatchObject({[first.id]:expect.any(Number),[second.id]:expect.any(Number)})
  expect(request).toHaveBeenCalledWith(storageKey,expect.any(Function))
  // Both tabs see the first bookmark and independently request its removal.
  act(()=>storageEvent())
  await act(async()=>{await Promise.all([a.result.current.save(first.id),b.result.current.save(first.id)])})
  expect(loadStore().saved[first.id]).toBeUndefined()
  expect(loadStore().saved[second.id]).toBeTruthy()
 })
 it('does not resurrect bookmarks or read state for an article removed in another tab',async()=>{
  const s=fresh(),a=renderHook(()=>useStore()),b=renderHook(()=>useStore()),id=s.items[0].id
  await act(async()=>{await a.result.current.update(state=>({...state,items:state.items.filter(i=>i.id!==id)}))})
  await act(async()=>{await b.result.current.save(id);await b.result.current.mark(id,true)})
  expect(loadStore().saved[id]).toBeUndefined()
  expect(loadStore().read[id]).toBeUndefined()
 })
 it('retains in-memory changes and reports storage errors if storage access fails',async()=>{
  const s=fresh(),tab=renderHook(()=>useStore()),id=s.items[0].id
  const read=vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new Error('denied')})
  await act(async()=>{await tab.result.current.save(id)})
  expect(tab.result.current.store.saved[id]).toBeTruthy()
  expect(tab.result.current.store.items).toHaveLength(s.items.length)
  expect(tab.result.current.storageError).toMatch(/unavailable/)
  read.mockRestore()
  await act(async()=>{await tab.result.current.update(state=>state)})
  expect(loadStore().saved[id]).toBeTruthy()
  expect(tab.result.current.storageError).toBe('')
 })
})

describe('keyboard navigation regressions',()=>{
 it('scrolls only on a keyboard selection change, not after bookmarks or layout changes',()=>{
  fresh();render(<App/>)
  const scroll=vi.mocked(HTMLElement.prototype.scrollIntoView)
  fireEvent.keyDown(window,{key:'j'})
  const selected=document.querySelector('.keyboard-selected')
  expect(scroll.mock.contexts.at(-1)).toBe(selected)
  scroll.mockClear()
  const other=Array.from(document.querySelectorAll('.article-card')).find(x=>x!==selected)! as HTMLElement
  fireEvent.click(within(other).getByRole('button',{name:'Save article'}))
  fireEvent.click(screen.getByRole('button',{name:'Grid layout'}))
  expect(scroll).not.toHaveBeenCalled()
  fireEvent.keyDown(window,{key:'j'})
  expect(scroll).toHaveBeenCalledTimes(1)
  expect(document.querySelector('.keyboard-selected')).not.toBe(selected)
 })
 it('retains the selected article by ID after a refresh reorders the list',()=>{
  const s=fresh();render(<App/>)
  fireEvent.keyDown(window,{key:'j'})
  const selected=document.querySelector('.keyboard-selected')!.id
  const scroll=vi.mocked(HTMLElement.prototype.scrollIntoView);scroll.mockClear()
  s.items.push({...s.items[0],id:'new-article',publishedAt:new Date(Date.now()+60000).toISOString()})
  persist(s)
  act(()=>storageEvent())
  expect(document.querySelector('.keyboard-selected')?.id).toBe(selected)
  expect(scroll).not.toHaveBeenCalled()
  fireEvent.keyDown(window,{key:'s'})
  expect(loadStore().saved[selected.slice('article-'.length)]).toBeTruthy()
 })
})

describe('visit tracking regressions',()=>{
 it('advances the visit timestamp on each dashboard entry but not banner dismissal',()=>{
  const now=Date.now(),s=fresh()
  s.lastVisit=now-86400000
  s.items=[{...s.items[0],publishedAt:new Date(now-1000).toISOString(),firstSeenAt:now-1000}]
  persist(s)
  const first=render(<App/>)
  expect(screen.getByRole('button',{name:'1 new items since your last visit'})).toBeInTheDocument()
  const visited=loadStore().lastVisit
  expect(visited).toBeGreaterThan(s.lastVisit)
  fireEvent.click(screen.getByRole('button',{name:/new items since your last visit/}))
  expect(screen.queryByRole('button',{name:/new items since your last visit/})).not.toBeInTheDocument()
  expect(loadStore().lastVisit).toBe(visited)
  first.unmount()
  render(<App/>)
  expect(screen.queryByRole('button',{name:/new items since your last visit/})).not.toBeInTheDocument()
 })
 it('does not advance lastVisit on the landing page and resets it on return even without dismissing the banner',()=>{
  const s=fresh();s.lastVisit=Date.now()-7*86400000;persist(s)
  history.replaceState(null,'','/')
  const first=render(<App/>)
  expect(loadStore().lastVisit).toBe(s.lastVisit)
  fireEvent.click(screen.getByRole('button',{name:'Get started'}))
  expect(screen.getByRole('button',{name:/new items since your last visit/})).toBeInTheDocument()
  expect(loadStore().lastVisit).toBeGreaterThan(s.lastVisit)
  first.unmount()
  render(<App/>)
  expect(screen.queryByRole('button',{name:/new items since your last visit/})).not.toBeInTheDocument()
 })
 it('tracks discovery time for old or undated incoming articles without counting them again on refresh',()=>{
  const s=fresh(),f=s.feeds[0],now=Date.now()
  const result:FeedResult={title:f.title,feedUrl:f.feedUrl,siteUrl:f.siteUrl,description:'',fetchedAt:new Date(now).toISOString(),items:[{id:'undated',title:'Undated',url:f.siteUrl,description:'',content:'',author:'',publishedAt:null},{id:'old',title:'Old',url:f.siteUrl,description:'',content:'',author:'',publishedAt:new Date(now-86400000).toISOString()}]}
  const clock=vi.spyOn(Date,'now').mockReturnValue(now)
  const first=applyFeed(s,f.id,result)
  clock.mockReturnValue(now+60000)
  const second=applyFeed(first,f.id,result)
  for(const id of ['undated','old']){
   const article=second.items.find(i=>i.id===f.id+'::'+id)!
   expect(arrivalTime(article)).toBe(now)
  }
 })
})

describe('landing theme regressions',()=>{
 it('switches system dark to light on the first click and tracks system theme changes',()=>{
  fresh();history.replaceState(null,'','/')
  const media=new EventTarget() as EventTarget&{matches:boolean}
  media.matches=false
  vi.stubGlobal('matchMedia',vi.fn(()=>media))
  render(<App/>)
  const toggle=screen.getByRole('button',{name:'Toggle theme'})
  expect(toggle.querySelector('.lucide-moon')).toBeTruthy()
  act(()=>{media.matches=true;media.dispatchEvent(new Event('change'))})
  expect(toggle.querySelector('.lucide-sun')).toBeTruthy()
  fireEvent.click(toggle)
  expect(document.documentElement.dataset.theme).toBe('light')
  expect(toggle.querySelector('.lucide-moon')).toBeTruthy()
  fireEvent.click(toggle)
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(toggle.querySelector('.lucide-sun')).toBeTruthy()
 })
})


describe('settings navigation regressions',()=>{
 it('toggles Settings from the header and returns to the previous view',()=>{
  fresh();render(<App/>)
  fireEvent.click(within(screen.getByRole('navigation',{name:'Feed navigation'})).getByRole('button',{name:/^Saved/}))
  const settings=within(screen.getByRole('banner')).getByRole('button',{name:'Settings'})
  expect(settings).toHaveAttribute('aria-pressed','false')
  fireEvent.click(settings)
  expect(screen.getByRole('heading',{name:'Settings',level:1})).toBeInTheDocument()
  expect(settings).toHaveAttribute('aria-pressed','true')
  expect(location.hash).toBe('#settings')
  fireEvent.click(settings)
  expect(screen.getByRole('heading',{name:'Saved',level:1})).toBeInTheDocument()
  expect(settings).toHaveAttribute('aria-pressed','false')
  expect(location.hash).toBe('#saved')
 })
 it('toggles Settings through the sidebar as well',()=>{
  fresh();render(<App/>)
  const settings=within(screen.getByRole('navigation',{name:'Feed navigation'})).getByRole('button',{name:'Settings'})
  fireEvent.click(settings)
  expect(settings).toHaveAttribute('aria-current','page')
  fireEvent.click(settings)
  expect(screen.getByRole('heading',{name:'All Items',level:1})).toBeInTheDocument()
  expect(settings).not.toHaveAttribute('aria-current')
 })
 it('returns to All Items when Settings was opened directly',()=>{
  fresh();history.replaceState(null,'','/app#settings');render(<App/>)
  fireEvent.click(within(screen.getByRole('banner')).getByRole('button',{name:'Settings'}))
  expect(screen.getByRole('heading',{name:'All Items',level:1})).toBeInTheDocument()
  expect(location.hash).toBe('#all')
 })
})
