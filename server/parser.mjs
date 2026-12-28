import { SaxesParser } from 'saxes'
import { parseFragment } from 'parse5'
import { createHash } from 'node:crypto'

// Lightweight XML/HTML parsing works in both Node and the Workers runtime.
const local = name => name.split(':').at(-1).toLowerCase()
const children = (node, name) => node?.children.filter(n => n.local === name.toLowerCase()) || []
const child = (node, ...names) => names.map(name => children(node, name)[0]).find(Boolean)
const attribute = (node, name) => node?.attributes[name]
const textValue = node => node ? node.parts.map(part => typeof part === 'string' ? part : textValue(part)).join('') : ''
const text = (node, ...names) => textValue(child(node, ...names)).trim()
const escapeXml = value => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c])
const serialize = node => '<' + node.name + Object.entries(node.attributes).map(([key, value]) => ' ' + key + '="' + escapeXml(value) + '"').join('') + '>' + node.parts.map(part => typeof part === 'string' ? escapeXml(part) : serialize(part)).join('') + '</' + node.name + '>'
const html = (node, ...names) => {
  const el = child(node, ...names)
  return el ? (el.children.length ? el.parts.map(part => typeof part === 'string' ? escapeXml(part) : serialize(part)).join('') : textValue(el)) : ''
}
const safeUrl = (value, base) => {
  if (!value?.trim()) return ''
  try {
    const url = new URL(value, base)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}
const ignoredHtml = new Set(['script', 'style', 'iframe', 'nav', 'aside', 'form', 'object', 'embed', 'template'])
const blocks = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'blockquote', 'pre'])
function inspectHtml(value, { text: wantText = true, image: wantImage = false } = {}) {
  const input = String(value || '')
  if (!/[<&]/.test(input)) return { text: wantText ? input.replace(/\s+/g, ' ').trim() : '', image: '' }
  // A summary is limited to 4,000 characters; avoid building a DOM for a huge article.
  // The complete bounded HTML is still returned separately for the reader.
  const root = parseFragment(input.slice(0, 40000))
  let image = ''
  const chunks = [], work = [root]
  while (work.length) {
    const node = work.pop()
    if (typeof node === 'string') { if (wantText) chunks.push(node); continue }
    if (ignoredHtml.has(node.tagName)) continue
    if (node.nodeName === '#text' && wantText) chunks.push(node.value)
    if (!image && wantImage && node.tagName === 'img') image = node.attrs.find(a => a.name === 'src')?.value || ''
    if (!wantText && image) break
    if (wantText && blocks.has(node.tagName)) work.push(' ')
    const nodes = node.childNodes || []
    for (let i = nodes.length - 1; i >= 0; i--) work.push(nodes[i])
  }
  return { text: chunks.join('').replace(/\s+/g, ' ').trim(), image }
}
export function plainText(value) { return inspectHtml(value).text }

export function decodeXml(buffer, contentType = '') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  // Use ASCII-compatible characters for the XML declaration; no Node Buffer required.
  const prefix = String.fromCharCode(...bytes.subarray(0, 512))
  const encoding = contentType.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1] || prefix.match(/encoding\s*=\s*["']([^"']+)/i)?.[1] || 'utf-8'
  try { return new TextDecoder(encoding).decode(bytes) } catch {
    // Some edge runtimes support fewer TextDecoder labels.
    if (/^(?:latin[-_]?1|iso-8859-1|windows-1252|cp1252)$/i.test(encoding)) {
      const special = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178'
      return Array.from(bytes, byte => byte >= 128 && byte <= 159 ? special[byte - 128] : String.fromCharCode(byte)).join('')
    }
    return new TextDecoder().decode(bytes)
  }
}

class FeedLimitError extends Error {}
class EntryLimitReached extends Error {}
function parseXml(input, maxEntries = Infinity) {
  const stack = []
  let root, nodes = 0, entries = 0
  const parser = new SaxesParser({ xmlns: false })
  parser.on('opentag', tag => {
    if (++nodes > 100000 || stack.length >= 64) throw new FeedLimitError('Feed XML is too complex.')
    const node = { name: tag.name, local: local(tag.name), attributes: tag.attributes, children: [], parts: [] }
    const parent = stack.at(-1)
    if (parent) { parent.children.push(node); parent.parts.push(node) }
    else root = node
    stack.push(node)
  })
  const addText = value => { if (stack.length) stack.at(-1).parts.push(value) }
  parser.on('text', addText)
  parser.on('cdata', addText)
  parser.on('closetag', () => {
    const node = stack.pop(), parent = stack.at(-1)
    const entry = (root?.local === 'feed' && parent === root && node.local === 'entry')
      || (root?.local === 'rdf' && parent === root && node.local === 'item')
      || (root?.local === 'rss' && parent?.local === 'channel' && stack.length === 2 && (node.local === 'item' || node.local === 'entry'))
    if (entry && ++entries >= maxEntries) throw new EntryLimitReached()
  })
  parser.on('doctype', () => { throw new FeedLimitError('Unsupported XML declaration in feed') })
  try { parser.write(input).close() }
  catch (error) { if (!(error instanceof EntryLimitReached)) throw error }
  return root
}
const atomLink = (node, base) => safeUrl(attribute(children(node, 'link').find(el => !attribute(el, 'rel') || attribute(el, 'rel') === 'alternate'), 'href'), base)
const date = value => { const n = Date.parse(value); return Number.isFinite(n) ? new Date(n).toISOString() : null }

export function parseFeed(input, url, { maxEntries = 200, stopAfterEntries = false } = {}) {
  if (/<!DOCTYPE|<!ENTITY/i.test(input)) throw new Error('Unsupported XML declaration in feed')
  // Repair common unescaped ampersands without altering CDATA article markup.
  const clean = input.replace(/^\uFEFF/, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>|&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-f]+;)/gi, match => match === '&' ? '&amp;' : match)
  let root, partial = false
  try { root = parseXml(clean, stopAfterEntries ? maxEntries : Infinity) } catch (error) {
    if (error instanceof FeedLimitError) throw error
    // Salvage complete entries from a partially malformed feed, as before.
    if (!/<(?:[\w-]+:)?(?:rss|feed|RDF)\b/i.test(clean)) throw new Error('This URL does not contain a valid RSS or Atom feed')
    const parts = clean.match(/<(?:[\w-]+:)?(?:item|entry)\b[\s\S]*?<\/(?:[\w-]+:)?(?:item|entry)>/gi) || []
    if (!parts.length) throw new Error('The feed contains malformed XML')
    try { root = parseXml('<rss><channel>' + parts.slice(0, maxEntries).join('') + '</channel></rss>') }
    catch (error) { if (error instanceof FeedLimitError) throw error; throw new Error('The feed contains malformed XML') }
    partial = true
  }
  const kind = root?.local
  if (!['rss', 'feed', 'rdf'].includes(kind)) throw new Error('This URL does not contain a valid RSS or Atom feed')
  const channel = kind === 'feed' ? root : child(root, 'channel')
  if (!channel) throw new Error('The feed is missing its channel')
  const siteUrl = atomLink(channel, url) || safeUrl(text(channel, 'link'), url) || new URL(url).origin
  const title = plainText(text(channel, 'title')) || new URL(url).hostname
  const entries = kind === 'rdf' ? children(root, 'item') : [...children(channel, 'item'), ...children(channel, 'entry')]
  const items = entries.slice(0, maxEntries).map(entry => {
    const guidLink = attribute(child(entry, 'guid'), 'isPermaLink') === 'false' ? '' : text(entry, 'guid')
    const link = atomLink(entry, siteUrl) || safeUrl(text(entry, 'link'), siteUrl) || (/^https?:\/\//i.test(guidLink) ? safeUrl(guidLink, siteUrl) : '')
    const itemTitle = plainText(text(entry, 'title')) || 'Untitled article'
    const content = html(entry, 'encoded', 'content')
    const summary = html(entry, 'description', 'summary') || content
    const guid = text(entry, 'guid', 'id') || link || itemTitle + text(entry, 'pubDate', 'published', 'date')
    const media = entry.children.find(el => ['thumbnail', 'content', 'enclosure'].includes(el.local) && (attribute(el, 'medium') === 'image' || attribute(el, 'type')?.startsWith('image/') || el.local === 'thumbnail'))
    const mediaUrl = safeUrl(attribute(media, 'url'), siteUrl)
    const summaryData = inspectHtml(summary, { image: !mediaUrl && (!content || content === summary) })
    const imageUrl = mediaUrl || safeUrl(summaryData.image || (content && content !== summary ? inspectHtml(content, { text: false, image: true }).image : ''), siteUrl)
    return {
      id: createHash('sha256').update(guid).digest('hex').slice(0, 24),
      title: itemTitle, url: link || siteUrl, description: summaryData.text.slice(0, 4000),
      content: content.slice(0, 100000),
      author: plainText(text(child(entry, 'author'), 'name') || text(entry, 'author', 'creator')),
      publishedAt: date(text(entry, 'pubDate', 'published', 'updated', 'date')), imageUrl
    }
  })
  return { title, siteUrl, description: plainText(html(channel, 'description', 'subtitle')), icon: safeUrl(text(child(channel, 'image'), 'url') || text(channel, 'icon', 'logo'), siteUrl), items: [...new Map(items.map(item => [item.id, item])).values()], partial }
}
