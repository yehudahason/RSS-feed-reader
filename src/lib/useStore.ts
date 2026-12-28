import { useCallback, useEffect, useRef, useState } from 'react'
import { applyFeed, DuplicateFeedError, failFeed, fetchFeed, initialStore, readStoredStore, normalizeUrl, storageKey, writeStore, type Feed, type Store } from './model'

const storageWarning='Browser storage is full or unavailable. Changes may not survive a reload.'

export function useStore(){
 const [initial]=useState(()=>{
  try{const snapshot=readStoredStore();if(snapshot)return snapshot}catch{ /* storage unavailable */ }
  return {raw:null,store:initialStore()}
 })
 const [store,setStore]=useState(initial.store)
 const [refreshing,setRefreshing]=useState(false)
 const [notice,setNotice]=useState('')
 const [undo,setUndo]=useState<(()=>void)|null>(null)
 const [storageError,setStorageError]=useState('')
 const current=useRef(store),raw=useRef(initial.raw),dirty=useRef(false)
 const busy=useRef(false)
 // External snapshots are read-only: receiving a storage event must never
 // cause another write. Read the current value rather than the event payload,
 // which might already have been superseded by another tab.
 const sync=useCallback(()=>{
  let snapshot
  try{snapshot=readStoredStore()}catch{setStorageError(storageWarning);return false}
  const nextRaw=snapshot?.raw??null
  if(nextRaw===raw.current)return true
  raw.current=nextRaw
  if(dirty.current)setStorageError('Unsaved local changes could not be retained after another tab changed browser storage.')
  dirty.current=false
  current.current=snapshot?.store??initialStore()
  setStore(current.current)
  return true
 },[])
 useEffect(()=>{
  const onStorage=(event:StorageEvent)=>{if((!event.storageArea||event.storageArea===localStorage)&&(event.key===storageKey||event.key===null))sync()}
  window.addEventListener('storage',onStorage)
  // Catch writes that occurred between mounting and attaching this listener.
  sync()
  return()=>window.removeEventListener('storage',onStorage)
 },[sync])
 // Each mutation runs once, outside React's state updater, against the latest
 // persisted snapshot. A named Web Lock serializes read/modify/write across
 // tabs. Older browsers without Web Locks use best-effort synchronous writes.
 const update=useCallback((fn:(s:Store)=>Store):Promise<Store>=>{
  const commit=()=>{
   const readable=sync()
   const base=current.current
   const next=fn(base)
   if(next!==base||raw.current===null||dirty.current){
    const written=readable?writeStore(next):null
    if(written===null){dirty.current=true;setStorageError(storageWarning)}
    else{raw.current=written;dirty.current=false;setStorageError('')}
   }
   current.current=next
   setStore(next)
   return next
  }
  // If the browser refuses the lock itself, retain the best-effort local
  // path. Never rerun a mutation that already entered the lock callback.
  const fallback=()=>{try{return Promise.resolve(commit())}catch(error){return Promise.reject(error)}}
  if(typeof navigator.locks?.request==='function'){
   let entered=false
   try{return navigator.locks.request(storageKey,()=>{entered=true;return commit()}).catch(error=>{if(entered)throw error;return fallback()})}catch{if(!entered)return fallback();throw Error('Could not update browser storage.')}
  }
  return fallback()
 },[sync])
 useEffect(()=>{void update(s=>s)},[update])
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>{setNotice('');setUndo(null)},8000);return ()=>clearTimeout(timer)},[notice])
 const announce=useCallback((message:string)=>{setUndo(null);setNotice(message)},[])
 const refresh=useCallback(async(ids?:string[],force=false)=>{
  if(busy.current)return;busy.current=true;setRefreshing(true)
  const feeds=current.current.feeds.filter(f=>(!ids||ids.includes(f.id))&&(force||!f.retryAt||f.retryAt<=Date.now()))
  let success=0,errors=0
  const queue=[...feeds]
  const worker=async()=>{while(queue.length){const f=queue.shift()!;try{const result=await fetchFeed(f.feedUrl,force);await update(s=>applyFeed(s,f.id,result));success++}catch(e){await update(s=>failFeed(s,f.id,e instanceof Error?e.message:'Feed unavailable.'));errors++}}}
  try{await Promise.all(Array.from({length:Math.min(5,queue.length)},worker));if(feeds.length)announce(errors?('Updated '+success+' feeds · '+errors+' unavailable. Cached articles are retained.'):'Feeds refreshed.')}finally{setRefreshing(false);busy.current=false}
 },[update,announce])
 const started=useRef(false)
 useEffect(()=>{if(started.current)return;started.current=true;if(current.current.feeds.some(f=>!f.fetchedAt||Date.now()-Date.parse(f.fetchedAt)>15*60000))void refresh()},[refresh])
 useEffect(()=>{if(!store.preferences.refresh)return;const t=setInterval(()=>void refresh(),store.preferences.refresh*60000);return()=>clearInterval(t)},[store.preferences.refresh,refresh])
 const addFeed=useCallback(async(raw:string,category:string,customTitle?:string)=>{
  const url=normalizeUrl(raw)
  if(current.current.feeds.some(f=>f.feedUrl===url||f.id===url))throw new DuplicateFeedError()
  const result=await fetchFeed(url)
  const id=url
  const feed:Feed={id,title:customTitle||result.title,feedUrl:result.feedUrl||url,siteUrl:result.siteUrl,category,description:result.description,icon:result.icon,status:'active'}
  await update(s=>{
   if(s.feeds.some(f=>f.id===id||f.feedUrl===url||f.id===feed.feedUrl||f.feedUrl===feed.feedUrl))throw new DuplicateFeedError()
   return applyFeed({...s,feeds:[...s.feeds,feed],categories:category&&!s.categories.includes(category)?[...s.categories,category]:s.categories},id,result)
  })
  return feed
 },[update])
 // Use the intent shown in this tab, not a toggle of another tab's newer
 // value. Two users of the same bookmark button should not cancel each other.
 const mark=useCallback((id:string,read?:boolean)=>{
  const desired=read??!current.current.read[id]
  return update(s=>{if(!s.items.some(i=>i.id===id)||!!s.read[id]===desired)return s;const next={...s.read};if(desired)next[id]=Date.now();else delete next[id];return {...s,read:next}})
 },[update])
 const save=useCallback((id:string)=>{
  const desired=!current.current.saved[id]
  return update(s=>{if(!s.items.some(i=>i.id===id)||!!s.saved[id]===desired)return s;const next={...s.saved};if(desired)next[id]=Date.now();else delete next[id];return {...s,saved:next}})
 },[update])
 const markAll=useCallback((ids:string[])=>{
  void update(s=>{
   const existing=new Set(s.items.map(i=>i.id)),affected=ids.filter(id=>existing.has(id)&&!s.read[id]),time=Date.now()
   setNotice(affected.length+' articles marked as read.')
   setUndo(()=>()=>{void update(latest=>{const read={...latest.read};affected.forEach(id=>{if(read[id]===time)delete read[id]});return {...latest,read}});setUndo(null);setNotice('Read status restored.')})
   return {...s,read:{...s.read,...Object.fromEntries(affected.map(id=>[id,time]))}}
  })
 },[update])
 return {store,update,refreshing,refresh,notice,storageError,announce,undo,addFeed,mark,save,markAll}
}
