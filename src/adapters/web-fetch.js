/**
 * Fetching one page of the public web, for `workbench_web_fetch`.
 *
 * The host's own web fetcher is not used here. It resolves a name again when
 * it connects, and a name can answer differently the second time: whoever
 * wrote the page a stage was told to read can point the first answer at a
 * public address and the second at 127.0.0.1, and whatever listens on the
 * loopback — a dev server, a container API, a cloud metadata service — is
 * then read by a stage that was granted nothing but the public web. A check
 * that is not the connection is not a check.
 *
 * So the name is resolved once, every address it answers with is checked, and
 * the connection is made to those addresses and to no others. A redirect is a
 * new request and gets the same treatment. Nothing is fetched on a port other
 * than 80 and 443, and no credentials are sent.
 *
 * The price is that this fetch does not go through the host's proxy policy:
 * it connects directly, with Node's own HTTP client.
 */

import { lookup as dnsLookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'

/**
 * Addresses that are not the public web: loopback, private, link-local,
 * carrier-grade NAT, documentation and reserved ranges, and the IPv6 forms
 * that embed them. A stage must not get a way to read the local workbench API
 * (or a cloud metadata service) through an HTTP client.
 */
const NOT_PUBLIC_WEB = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) NOT_PUBLIC_WEB.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [
  ['::', 96],            // unspecified, loopback and the deprecated IPv4-compatible form
  ['64:ff9b::', 96],     // NAT64
  ['64:ff9b:1::', 48],   // local-use NAT64
  ['100::', 64],         // discard-only
  ['2001::', 32],        // Teredo
  ['2001:db8::', 32],    // documentation
  ['2002::', 16],        // 6to4
  ['fc00::', 7],         // unique local
  ['fe80::', 10],        // link local
  ['ff00::', 8],         // multicast
]) NOT_PUBLIC_WEB.addSubnet(network, prefix, 'ipv6')

/** Whether an address is on the public web. `family` is 4 or 6, or what a resolver answers with. */
export const isPublicAddress = (address, family) =>
  !NOT_PUBLIC_WEB.check(address, family === 4 || family === 'ipv4' ? 'ipv4' : 'ipv6')

const DEFAULT_PORTS = Object.freeze({ 'http:': 80, 'https:': 443 })
const MAX_URL_LENGTH = 2048
const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const USER_AGENT = 'dsh-workbench (+workbench_web_fetch)'

/**
 * What one fetch may spend. `maxResponseBytes` bounds what arrives, compressed;
 * `maxBodyBytes` bounds what it is after decompression, so a small response
 * cannot expand into an unbounded one. Either cap being hit cuts the page
 * short and says so, rather than failing a fetch that did reach the public web.
 */
export const WEB_FETCH_LIMITS = Object.freeze({
  timeoutMs: 20_000,
  maxResponseBytes: 2 * 1024 * 1024,
  maxBodyBytes: 8 * 1024 * 1024,
})

/** The name a URL carries, without the brackets of an IPv6 literal or a trailing dot. */
function bareHost(hostname) {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

/**
 * Why this URL is not on the public web, or `null` when it may be fetched.
 * The WHATWG parser normalises `2130706433`, `0x7f000001` and `127.1` to
 * dotted decimal and `::ffff:127.0.0.1` to its hex form, so every numeric
 * spelling of a private address lands on the same check.
 *
 * This is everything that can be decided from the URL alone. A name is
 * decided when it is resolved (see `pin`), because what a name points at is
 * not a property of the URL.
 *
 * `ports` says which port each scheme is served on; a URL that names another
 * one is refused.
 */
export function publicWebRefusal(rawUrl, ports = DEFAULT_PORTS) {
  if (typeof rawUrl !== 'string' || rawUrl.length > MAX_URL_LENGTH) {
    return `url must be http(s) and at most ${MAX_URL_LENGTH} characters`
  }
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    return 'url must be http(s)'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'url must be http(s)'
  if (url.username !== '' || url.password !== '') return 'url must not carry credentials'
  const host = bareHost(url.hostname)
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return `url must be on the public web: ${host} is a local name`
  }
  const family = isIP(host)
  if (family !== 0 && !isPublicAddress(host, family)) {
    return `url must be on the public web: ${host} is a loopback, private or link-local address`
  }
  if (family === 0 && !host.includes('.')) return `url must be on the public web: ${host} is not a public domain name`
  // The host is one that may be fetched; the port has to be one it is served on.
  if (url.port !== '' && Number(url.port) !== ports[url.protocol]) {
    return `url must be on the public web: port ${url.port} is not served`
  }
  return null
}

/**
 * The `lookup` a request is made with: it answers with the addresses that
 * were checked and with nothing else, so the connection cannot land anywhere
 * the check did not see. Node asks for every address (to try them in turn) or
 * for one of a family.
 */
function pinnedLookup(addresses) {
  return function lookupPinned(hostname, options, callback) {
    const family = options?.family
    const wanted = family === 4 || family === 'IPv4' ? 4 : family === 6 || family === 'IPv6' ? 6 : 0
    const list = wanted === 0 ? addresses : addresses.filter((entry) => entry.family === wanted)
    if (list.length === 0) {
      callback(Object.assign(new Error(`no checked ${wanted} address for ${hostname}`), { code: 'ENOTFOUND' }))
      return
    }
    if (options?.all === true) {
      callback(null, list.map((entry) => ({ address: entry.address, family: entry.family })))
      return
    }
    callback(null, list[0].address, list[0].family)
  }
}

/**
 * The response body as bytes, at most `maxBodyBytes` of it, and whether it was
 * cut short. A body that arrives compressed is capped after it is
 * decompressed as well as before.
 *
 * Answers through `callback` once. The returned function ends the read with
 * what has arrived so far, as a page that was cut short; a caller that learns
 * the connection died before the body was complete uses it.
 */
function readBody(response, { maxResponseBytes, maxBodyBytes }, callback) {
  const encoding = String(response.headers['content-encoding'] ?? 'identity').trim().toLowerCase()
  const chunks = []
  let received = 0
  let raw = 0
  let truncated = false
  let settled = false
  let decoder = null

  function finish(error) {
    if (settled) return
    settled = true
    decoder?.destroy()
    if (error) callback(error)
    else callback(null, { bytes: Buffer.concat(chunks), truncated })
  }

  /** Keep what fits, and what does not fit ends the page. */
  function take(chunk) {
    if (settled) return
    const room = maxBodyBytes - received
    if (chunk.length >= room) {
      if (room > 0) chunks.push(chunk.subarray(0, room))
      received = maxBodyBytes
      truncated = true
      response.destroy()
      finish(null)
      return
    }
    received += chunk.length
    chunks.push(chunk)
  }

  // A connection that dies under a response is a page that was cut short:
  // what arrived is kept, and `truncated` says it is not the whole page.
  const cutShort = () => {
    if (!response.complete) {
      truncated = true
      finish(null)
    }
  }
  response.on('error', cutShort)
  response.on('close', cutShort)
  response.on('data', (chunk) => {
    if (settled) return
    raw += chunk.length
    if (raw > maxResponseBytes) {
      truncated = true
      response.destroy()
    }
    // With a decoder the body comes out of it; without one this is the body.
    if (decoder === null) take(chunk)
    if (truncated) finish(null)
  })
  response.on('end', () => {
    // With a decoder the body is not complete until the decoder has given it.
    if (decoder === null) finish(null)
  })

  if (encoding === 'gzip' || encoding === 'x-gzip') decoder = createGunzip({ maxOutputLength: maxBodyBytes })
  else if (encoding === 'deflate') decoder = createInflate({ maxOutputLength: maxBodyBytes })
  else if (encoding === 'br') decoder = createBrotliDecompress({ maxOutputLength: maxBodyBytes })
  else if (encoding !== '' && encoding !== 'identity') {
    response.destroy()
    callback(new Error(`unsupported content encoding "${encoding}"`))
    return
  }
  if (decoder === null) return

  decoder.on('data', take)
  decoder.on('error', (error) => {
    // The decompressed body outgrew its cap: what was decoded is kept, as a
    // page that was cut short.
    if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
      truncated = true
      finish(null)
      return
    }
    finish(new Error(`decoding the response failed: ${error.message}`))
  })
  decoder.on('end', () => finish(null))
  response.pipe(decoder)

  return () => {
    truncated = true
    finish(null)
  }
}

/** The body as the kind of text it is, in the character set the response declares. */
function decodeBody(headers, bytes) {
  const type = String(headers['content-type'] ?? '')
  const mime = type.replace(/;.*$/s, '').trim().toLowerCase()
  const kind = mime === 'text/html' || mime === 'application/xhtml+xml' ? 'html'
    : mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml'
      || mime.endsWith('+json') || mime.endsWith('+xml')
      ? 'text'
      : null
  if (kind === null) throw new Error(`unsupported content type "${mime === '' ? 'unknown' : mime}"`)
  const charset = /;\s*charset\s*=\s*"?([^";]+)"?/i.exec(type)?.[1]?.trim().toLowerCase()
  let decoder
  try {
    decoder = new TextDecoder(charset ?? 'utf-8')
  } catch {
    throw new Error(`unsupported charset "${charset}"`)
  }
  return { kind, content: decoder.decode(bytes) }
}

/**
 * A fetcher for the public web.
 *
 * @param {object} [options]
 * @param {Function} [options.lookup] resolves a name to `{ address, family }[]`
 * @param {Function} [options.isPublic] whether an address is on the public web
 * @param {object} [options.ports] the port each scheme is served on
 * @param {object} [options.limits] overrides for `WEB_FETCH_LIMITS`
 */
export function createPublicWebFetcher({
  lookup = dnsLookup, isPublic = isPublicAddress, ports = DEFAULT_PORTS, limits = {},
} = {}) {
  const bounds = { ...WEB_FETCH_LIMITS, ...limits }

  /**
   * The addresses this URL may be connected to: every one checked, and the
   * only ones the connection may use. A name that cannot be resolved is not
   * a name that is known to be public, so it is refused rather than left to
   * fail at the connection.
   */
  async function pin(url) {
    const host = bareHost(url.hostname)
    let addresses
    if (isIP(host) !== 0) {
      addresses = [{ address: host, family: isIP(host) }]
    } else {
      try {
        addresses = await lookup(host, { all: true, verbatim: true })
      } catch {
        throw new Error(`url must be on the public web: ${host} could not be resolved`)
      }
    }
    if (!Array.isArray(addresses) || addresses.length === 0) {
      throw new Error(`url must be on the public web: ${host} could not be resolved`)
    }
    const checked = addresses.map(({ address, family }) => ({
      address,
      family: family === 4 || family === 'ipv4' ? 4 : 6,
    }))
    if (checked.some((entry) => !isPublic(entry.address, entry.family))) {
      throw new Error(`url must be on the public web: ${host} resolves to a loopback, private or link-local address`)
    }
    return checked
  }

  /** One request to the pinned addresses, with the whole exchange on one clock. */
  function exchange(url, addresses) {
    const transport = url.protocol === 'https:' ? https : http
    const request = transport.request({
      method: 'GET',
      // The name stays: the certificate, SNI and the Host header are checked
      // against it, while the address the socket goes to is the pinned one.
      host: bareHost(url.hostname),
      port: url.port === '' ? ports[url.protocol] : Number(url.port),
      path: `${url.pathname}${url.search}`,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,text/*;q=0.9,application/json;q=0.8',
        'accept-encoding': 'gzip, deflate, br',
        connection: 'close',
      },
      // No pooled socket: it would have been connected for another request,
      // and this request's addresses are the only ones that were checked.
      agent: false,
      lookup: pinnedLookup(addresses),
    })
    return new Promise((resolve, reject) => {
      let settled = false
      let reading = null
      function finish(error, value) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        request.destroy()
        if (error) reject(error)
        else resolve(value)
      }
      const timer = setTimeout(() => {
        finish(new Error(`fetching ${url.origin} timed out after ${bounds.timeoutMs} ms`))
      }, bounds.timeoutMs)
      request.on('error', (error) => {
        // A connection that dies while the body is being read leaves a page
        // that was cut short, like one that hit a cap; a connection that dies
        // before there was a response is a failure.
        if (reading !== null) {
          reading()
          return
        }
        finish(new Error(`fetching ${url.origin} failed: ${error.message}`))
      })
      request.on('response', (response) => {
        const statusCode = response.statusCode
        const headers = response.headers
        if (REDIRECT_STATUSES.has(statusCode)) {
          response.resume()
          finish(null, { statusCode, headers, bytes: null, truncated: false })
          return
        }
        reading = readBody(response, bounds, (error, body) => {
          if (error) finish(error)
          else finish(null, { statusCode, headers, ...body })
        })
      })
      request.end()
    })
  }

  /**
   * Fetch one page. Answers with what the host's fetcher used to answer
   * with — `{ url, statusCode, body: { kind, content }, truncated }` — and
   * throws when the URL, or a URL it redirects to, is not on the public web.
   */
  return async function fetchPage(rawUrl) {
    const refusal = publicWebRefusal(rawUrl, ports)
    if (refusal !== null) throw new Error(refusal)
    let url = new URL(rawUrl)
    for (let hop = 0; ; hop += 1) {
      const result = await exchange(url, await pin(url))
      if (!REDIRECT_STATUSES.has(result.statusCode)) {
        return {
          url: url.toString(),
          statusCode: result.statusCode,
          body: decodeBody(result.headers, result.bytes),
          truncated: result.truncated,
        }
      }
      if (hop >= MAX_REDIRECTS) throw new Error(`the page redirected more than ${MAX_REDIRECTS} times`)
      const location = result.headers.location
      if (typeof location !== 'string' || location === '') throw new Error('the page redirected without saying where')
      let next
      try {
        next = new URL(location, url).toString()
      } catch {
        throw new Error('the page redirected to something that is not a URL')
      }
      // A redirect is a new request: it is checked as one, and its own name
      // is resolved and pinned when it is asked for.
      const nextRefusal = publicWebRefusal(next, ports)
      if (nextRefusal !== null) {
        throw new Error(`the page redirected to an address that is not the public web: ${nextRefusal}`)
      }
      url = new URL(next)
    }
  }
}

export const fetchPublicPage = createPublicWebFetcher()
