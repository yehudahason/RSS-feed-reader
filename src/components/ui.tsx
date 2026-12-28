import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { Rss, X, Bookmark, CircleCheck, CircleAlert, Clock, ArrowUpRight, Check, EyeOff, BookOpen } from 'lucide-react'
import { type Article, type Feed, getCategoryColor, relativeTime } from '../lib/model'
export function Logo(){return <span className="logo"><img src="/favicon.svg" width="28" height="28" alt=""/><span>Frontpage</span></span>}
export function IconButton({label,children,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{label:string;children:ReactNode}){return <button type="button" {...props} className={'icon-button '+(props.className||'')} aria-label={label} title={label}>{children}</button>}
export function FeedIcon({feed}:{feed:Feed}){
 const color=getCategoryColor(feed.category)
 return <span className={'feed-icon '+color} aria-hidden="true">{feed.icon?<img src={feed.icon} loading="lazy" alt="" onError={e=>{e.currentTarget.style.display='none'}}/>:null}{feed.title.trim().charAt(0).toUpperCase()||'F'}</span>
}
export function Tag({category}:{category:string}){return category?<span className={'category-tag '+getCategoryColor(category)}>{category}</span>:null}
export function Health({feed}:{feed:Feed}){
 const Icon=feed.status==='active'?CircleCheck:feed.status==='error'?CircleAlert:feed.status==='stale'?Clock:Rss
 const label=feed.status==='active'?'Healthy':feed.status==='error'?'Unavailable':feed.status==='stale'?'Stale':'Not fetched'
 return <span className={'health '+feed.status}><Icon size={15} aria-hidden="true"/>{label}</span>
}
export function Empty({title,description,action,icon=<Rss size={26}/>}:{title:string;description:string;action?:ReactNode;icon?:ReactNode}){return <section className="empty"><span className="empty-icon">{icon}</span><h2>{title}</h2><p>{description}</p>{action}</section>}
export function Modal({title,onClose,children,wide=false}:{title:string;onClose:()=>void;children:ReactNode;wide?:boolean}){
 const ref=useRef<HTMLDialogElement>(null);const closer=useRef(onClose);closer.current=onClose
 useEffect(()=>{const dialog=ref.current;const prior=document.activeElement as HTMLElement|null;dialog?.showModal();return()=>{dialog?.close();prior?.focus()}},[])
 return <dialog ref={ref} className={'modal '+(wide?'wide':'')} aria-labelledby="modal-title" onCancel={e=>{e.preventDefault();closer.current()}} onClick={e=>{if(e.target===ref.current)closer.current()}}><div className="modal-inner"><div className="modal-heading"><h2 id="modal-title">{title}</h2><IconButton label="Close dialog" onClick={onClose}><X size={20}/></IconButton></div>{children}</div></dialog>
}
export function Highlight({text,query}:{text:string;query:string}){
 const q=query.trim();if(!q)return <>{text}</>
 const lower=text.toLowerCase(),needle=q.toLowerCase(),chunks:ReactNode[]=[];let pos=0,index=lower.indexOf(needle)
 while(index>=0){chunks.push(text.slice(pos,index),<mark key={index}>{text.slice(index,index+q.length)}</mark>);pos=index+q.length;index=lower.indexOf(needle,pos)}
 chunks.push(text.slice(pos));return <>{chunks}</>
}
export function ArticleCard({article,feed,read,saved,query,selected,onOpen,onRead,onSave}:{article:Article;feed:Feed;read:boolean;saved:boolean;query:string;selected:boolean;onOpen:()=>void;onRead:()=>void;onSave:()=>void}){
 return <li className={'article-card '+(read?'is-read':'is-unread')+(selected?' keyboard-selected':'')} id={'article-'+article.id}>
  <span className="unread-dot" aria-hidden="true"/>
  <div className="article-body">
   <div className="article-meta"><FeedIcon feed={feed}/><span>{feed.title}</span><span aria-hidden="true">·</span><time title={article.publishedAt?new Date(article.publishedAt).toLocaleString():undefined} dateTime={article.publishedAt||undefined}>{relativeTime(article.publishedAt)}</time>{article.sample&&<span className="sample-label">Sample</span>}</div>
   <h3><a href={article.url} target="_blank" rel="noopener noreferrer" onClick={()=>{if(!read)onRead()}}><span className="sr-only">{read?'Read: ':'Unread: '}</span><Highlight text={article.title} query={query}/></a></h3>
   <p className="excerpt"><Highlight text={article.description||'No description provided.'} query={query}/></p>
   <Tag category={feed.category}/>
  </div>
  {article.imageUrl&&<img className="article-image" alt="" src={article.imageUrl} loading="lazy" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.style.display='none'}}/>}
  <div className="article-actions">
   <IconButton label="Read article in Frontpage" onClick={onOpen}><BookOpen size={17}/></IconButton>
   <IconButton label={saved?'Remove bookmark':'Save article'} aria-pressed={saved} onClick={onSave}><Bookmark size={17} fill={saved?'currentColor':'none'}/></IconButton>
   <IconButton label={read?'Mark as unread':'Mark as read'} onClick={onRead}>{read?<EyeOff size={17}/>:<Check size={17}/>}</IconButton>
   <a className="icon-button" aria-label="Open original article in new tab" title="Open original article" href={article.url} target="_blank" rel="noopener noreferrer" onClick={()=>{if(!read)onRead()}}><ArrowUpRight size={17}/></a>
  </div>
 </li>
}
