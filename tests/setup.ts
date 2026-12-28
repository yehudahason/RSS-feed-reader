import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
beforeEach(()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>({ok:false,json:async()=>({error:'Network unavailable in test'})})))
 if(typeof window==='undefined')return
 window.scrollTo=vi.fn()
 HTMLElement.prototype.scrollIntoView=vi.fn()
 if(!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')}
 if(!HTMLDialogElement.prototype.close) HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')}
 localStorage.clear()
 history.replaceState(null,'','/app#all')
})
afterEach(()=>{if(typeof window!=='undefined')cleanup();vi.unstubAllGlobals()})
