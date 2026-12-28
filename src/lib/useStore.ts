import { useCallback, useEffect, useRef, useState } from 'react'
import { applyFeed, DuplicateFeedError, failFeed, fetchFeed, loadStore, normalizeUrl, persist, type Feed, type Store } from './model'
export function useStore(){
 const [store,setStore]=useState(loadStore)
 const [refreshing,setRefreshing]=useState(false)
 const [notice,setNotice]=useState('')
 const [undo,setUndo]=useState<(()=>void)|null>(null)
 const current=useRef(store);current.current=store
 const busy=useRef(false)
 useEffect(()=>{if(!persist(store))setNotice('Browser storage is full or unavailable. Changes may not survive a reload.')},[store])
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>{setNotice('');setUndo(null)},8000);return ()=>clearTimeout(timer)},[notice])
 const update=useCallback((fn:(s:Store)=>Store)=>setStore(s=>fn(s)),[])
 const announce=useCallback((message:string)=>{setUndo(null);setNotice(message)},[])
 const refresh=useCallback(async(ids?:string[],force=false)=>{
  if(busy.current)return;busy.current=true;setRefreshing(true)
  const feeds=current.current.feeds.filter(f=>(!ids||ids.includes(f.id))&&(force||!f.retryAt||f.retryAt<=Date.now()))
  let success=0,errors=0
  const queue=[...feeds]
  const worker=async()=>{while(queue.length){const f=queue.shift()!;try{const result=await fetchFeed(f.feedUrl,force);update(s=>applyFeed(s,f.id,result));success++}catch(e){update(s=>failFeed(s,f.id,e instanceof Error?e.message:'Feed unavailable.'));errors++}}}
  try{await Promise.all(Array.from({length:Math.min(5,queue.length)},worker));if(feeds.length)announce(errors?('Updated '+success+' feeds · '+errors+' unavailable. Cached articles are retained.'):'Feeds refreshed.')}finally{setRefreshing(false);busy.current=false}
 },[update,announce])
 const started=useRef(false)
 useEffect(()=>{if(started.current)return;started.current=true;if(current.current.feeds.some(f=>!f.fetchedAt||Date.now()-Date.parse(f.fetchedAt)>15*60000))void refresh()},[refresh])
 useEffect(()=>{if(!store.preferences.refresh)return;const t=setInterval(()=>void refresh(),store.preferences.refresh*60000);return()=>clearInterval(t)},[store.preferences.refresh,refresh])
 const addFeed=useCallback(async(raw:string,category:string,customTitle?:string)=>{
  const url=normalizeUrl(raw)
  if(current.current.feeds.some(f=>f.feedUrl===url||f.id===url))throw new DuplicateFeedError()
  const result=await fetchFeed(url)
  if(current.current.feeds.some(f=>(f.feedUrl===result.feedUrl||f.id===result.feedUrl)))throw new DuplicateFeedError()
  const id=url
  const feed:Feed={id,title:customTitle||result.title,feedUrl:result.feedUrl||url,siteUrl:result.siteUrl,category,description:result.description,icon:result.icon,status:'active'}
  update(s=>s.feeds.some(f=>f.id===id||f.feedUrl===feed.feedUrl)?s:applyFeed({...s,feeds:[...s.feeds,feed],categories:category&&!s.categories.includes(category)?[...s.categories,category]:s.categories},id,result))
  return feed
 },[update])
 const mark=useCallback((id:string,read?:boolean)=>update(s=>{const next={...s.read};if(read??!next[id])next[id]=Date.now();else delete next[id];return {...s,read:next}}),[update])
 const save=useCallback((id:string)=>update(s=>{const next={...s.saved};if(next[id])delete next[id];else next[id]=Date.now();return {...s,saved:next}}),[update])
 const markAll=useCallback((ids:string[])=>{
  const affected=ids.filter(id=>!current.current.read[id])
  update(s=>({...s,read:{...s.read,...Object.fromEntries(affected.map(id=>[id,Date.now()]))}}))
  setNotice(affected.length+' articles marked as read.');setUndo(()=>()=>{update(s=>{const read={...s.read};affected.forEach(id=>delete read[id]);return {...s,read}});setUndo(null);setNotice('Read status restored.')})
 },[update])
 return {store,update,refreshing,refresh,notice,announce,undo,addFeed,mark,save,markAll}
}
