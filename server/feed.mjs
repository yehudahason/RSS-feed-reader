import http from 'node:http'
import https from 'node:https'
import { resolve4 } from 'node:dns/promises'
import { isIP } from 'node:net'
import { decodeXml, parseFeed } from './parser.mjs'
import { isPublicIPv4, validateUrl, feedHeaders, feedCachePolicy, feedHttpError, MAX_FEED_BYTES, FEED_TIMEOUT_MS, MAX_REDIRECTS, REDIRECT_STATUSES } from './feed-policy.mjs'

export { isPublicIPv4, validateUrl }

const cache = new Map(), pending = new Map()
async function download(url, headersFor, deadline, redirects=0, permanentUrl='') {
  if (redirects>MAX_REDIRECTS) throw new Error('Too many feed redirects.')
  const timeout = deadline-Date.now()
  if (timeout<=0) throw new Error('Feed request timed out.')
  let timer
  let addresses
  try {
    addresses = await Promise.race([isIP(url.hostname) ? Promise.resolve([url.hostname]) : resolve4(url.hostname),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Feed request timed out.')),timeout)})])
  } finally { clearTimeout(timer) }
  if (!addresses.length || addresses.some(ip=>!isPublicIPv4(ip))) throw new Error('Only public feed hosts are allowed.')
  const result = await new Promise((resolve,reject)=>{
    const client = url.protocol==='https:' ? https : http
    const req = client.get(url,{headers:headersFor(url), family:4, lookup:(_hostname, options, callback)=>options.all ? callback(null,[{address:addresses[0],family:4}]) : callback(null,addresses[0],4)},res=>{
      const status = res.statusCode || 500
      if (REDIRECT_STATUSES.has(status)||status===304) { res.resume(); resolve({status,headers:res.headers}); return }
      if(status!==200){res.resume(); reject(feedHttpError(status));return}
      let size=0; const chunks=[]
      res.on('data',chunk=>{size+=chunk.length;if(size>MAX_FEED_BYTES){req.destroy(new Error('Feed exceeds the 3 MB size limit.'));return}chunks.push(chunk)})
      res.on('end',()=>resolve({status,headers:res.headers,body:Buffer.concat(chunks)}))
      res.on('error',reject)
    })
    const timer=setTimeout(()=>req.destroy(new Error('Feed request timed out.')),Math.max(1,deadline-Date.now()))
    req.on('close',()=>clearTimeout(timer)); req.on('error',reject)
  })
  if (REDIRECT_STATUSES.has(result.status)) {
    if(!result.headers.location) throw new Error('Feed redirect has no destination.')
    const next=validateUrl(new URL(result.headers.location,url).href)
    return download(next,headersFor,deadline,redirects+1,[301,308].includes(result.status)?next.href:permanentUrl)
  }
  return {...result, finalUrl:url.href, permanentUrl}
}
export async function getFeed(raw, force=false) {
  const url=validateUrl(raw), key=url.href, previous=cache.get(key), now=Date.now()
  if(previous?.data && now<previous.expires && (!force || now-(previous.checkedAt||0)<10000)) return previous.data
  if(previous?.error && now<previous.retryAt && (!force || now-(previous.checkedAt||0)<5000)) throw new Error(previous.error)
  if(pending.has(key)) return pending.get(key)
  const task=(async()=>{
    try {
      const response=await download(url,target=>feedHeaders(target,previous),Date.now()+FEED_TIMEOUT_MS)
      const unchanged=response.status===304
      if(unchanged&&(!previous?.data||previous.validatorUrl!==response.finalUrl))throw new Error('Feed returned HTTP 304 without cached content.')
      const data=unchanged?{...previous.data,fetchedAt:new Date().toISOString()}:{...parseFeed(decodeXml(response.body,response.headers['content-type']),response.finalUrl),feedUrl:response.permanentUrl||key,fetchedAt:new Date().toISOString()}
      const {cacheControl,ttl,store}=feedCachePolicy(response.headers,unchanged?previous.cacheControl:'')
      if(!store)cache.delete(key)
      else cache.set(key,{data,checkedAt:now,validatorUrl:response.finalUrl,cacheControl,etag:response.headers.etag??(unchanged?previous.etag:undefined),modified:response.headers['last-modified']??(unchanged?previous.modified:undefined),expires:Date.now()+ttl*1000})
      if(cache.size>200) cache.delete(cache.keys().next().value)
      return data
    } catch(error) {
      const message=error.code==='ENOTFOUND'?'Feed host could not be reached.':error.message||'Feed unavailable.'
      const failures=(previous?.failures||0)+1
      cache.set(key,{...previous,checkedAt:now,error:message,failures,retryAt:now+Math.min(3600000,30000*2**Math.min(failures-1,7))})
      if(cache.size>200) cache.delete(cache.keys().next().value)
      throw new Error(message)
    } finally { pending.delete(key) }
  })()
  pending.set(key,task);return task
}
export const isFeedServiceBusy=()=>pending.size>=24
