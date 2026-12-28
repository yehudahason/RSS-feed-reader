// @vitest-environment node
import {describe,it,expect} from 'vitest'
import {createHash} from 'node:crypto'
import {parseFeed,decodeXml} from '../server/parser.mjs'
import {validateUrl,isPublicIPv4} from '../server/feed.mjs'
describe('RSS endpoint parsing and egress rules',()=>{
 const url='https://example.com/feed'
 it('parses RSS 2.0, CDATA, entities, dates and missing fields',()=>{const xml='<rss version="2.0"><channel><title>A &amp; B</title><link>https://example.com</link><item><guid>1</guid><title>Test &mdash; Title</title><description><![CDATA[<p>Hello &amp; goodbye</p>]]></description><pubDate>Mon, 15 Jan 2024 10:30:00 GMT</pubDate><link>/article</link></item><item><title>Missing fields</title></item></channel></rss>';const feed=parseFeed(xml,url);expect(feed.title).toBe('A & B');expect(feed.items[0].title).toBe('Test — Title');expect(feed.items[0].description).toBe('Hello & goodbye');expect(feed.items[0].publishedAt).toBe('2024-01-15T10:30:00.000Z');expect(feed.items[0].url).toBe('https://example.com/article');expect(feed.items[1].publishedAt).toBe(null)})
 it('parses Atom links, authors and full content',()=>{const f=parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><link href="https://example.com"/><entry><id>abc</id><title>Article</title><link rel="alternate" href="https://example.com/a"/><author><name>Ada</name></author><published>2024-02-01T00:00:00Z</published><content type="html">&lt;p&gt;Article&lt;/p&gt;</content></entry></feed>',url);expect(f.items[0].author).toBe('Ada');expect(f.items[0].content).toBe('<p>Article</p>')})
 it('parses RDF and namespaced dates',()=>{const f=parseFeed('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns="http://purl.org/rss/1.0/"><channel><title>RDF</title><link>https://example.com</link></channel><item><title>Article</title><link>https://example.com/a</link><dc:date>2024-01-01</dc:date></item></rdf:RDF>',url);expect(f.items[0].publishedAt).toContain('2024-01-01')})
 it('salvages completed entries, rejects broken/non-feed XML and DTDs',()=>{expect(parseFeed('<rss><channel><item><title>OK</title></item><item><title>Broken',url).partial).toBe(true);expect(()=>parseFeed('<html><body>Not RSS</body></html>',url)).toThrow();expect(()=>parseFeed('<rss><channel><item>',url)).toThrow();expect(()=>parseFeed('<!DOCTYPE rss [<!ENTITY foo SYSTEM "file:///etc/passwd">]><rss/>',url)).toThrow()})
 it('decodes Windows-1252 and Latin-1 declarations',()=>{expect(decodeXml(Buffer.from([0xe9]),'text/xml; charset=windows-1252')).toBe('é');expect(decodeXml(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?>é','latin1'))).toContain('é')})
 it('preserves article identifiers, CDATA entities, images and embedded XHTML during parsing',()=>{
  const f=parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>Test</title><link href="https://example.com"/><entry><id>stable-id</id><title>Test &amp; article</title><summary><![CDATA[<p>A &mdash; B</p><img src="/cover.png">]]></summary><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Hello <em>world</em></p></div></content></entry></feed>',url)
  expect(f.items[0].id).toBe(createHash('sha256').update('stable-id').digest('hex').slice(0,24))
  expect(f.items[0].description).toBe('A — B')
  expect(f.items[0].title).toBe('Test & article')
  expect(f.items[0].content).toContain('<em>world</em>')
  const image=parseFeed('<rss><channel><title>Test</title><item><title>Image</title><description><![CDATA[<img src="/cover.png">A picture]]></description></item></channel></rss>',url)
  expect(image.items[0].imageUrl).toBe('https://example.com/cover.png')
 })
 it('bounds Worker entry processing without changing the IDs or marking a deliberate cap malformed',()=>{
  const body='<rss><channel><title>Fixture</title>'+Array.from({length:6},(_,i)=>'<item><guid>'+i+'</guid><title>Article '+i+'</title></item>').join('')+'</channel></rss>'
  const full=parseFeed(body,url),limited=parseFeed(body,url,{maxEntries:2,stopAfterEntries:true})
  expect(limited.items).toEqual(full.items.slice(0,2))
  expect(limited.partial).toBe(false)
 })
 it('rejects excessively nested XML and never exposes non-HTTP links',()=>{
  const deep='<rss><channel>'+ '<x>'.repeat(70) + '</x>'.repeat(70)+'</channel></rss>'
  expect(()=>parseFeed(deep,url)).toThrow(/too complex/)
  const f=parseFeed('<rss><channel><title>Test</title><link>javascript:alert(1)</link><item><title>Unsafe</title><link>file:///tmp/file</link></item></channel></rss>',url)
  expect(f.items[0].url).toBe('https://example.com')
 })
 it('rejects loopback, private, link local, credentials, alternate ports and non-http',()=>{for(const ip of ['127.0.0.1','10.0.0.2','169.254.169.254','192.168.1.1','172.16.0.1','100.64.0.1','::1','224.0.0.1'])expect(isPublicIPv4(ip)).toBe(false);expect(isPublicIPv4('8.8.8.8')).toBe(true);for(const u of ['file:///etc/passwd','http://localhost','http://127.0.0.1','https://example.com:8080','https://user@example.com'])expect(()=>validateUrl(u)).toThrow()})
})

