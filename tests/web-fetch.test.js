import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { createPublicWebFetcher, isPublicAddress, publicWebRefusal } from '../src/adapters/web-fetch.js'

/**
 * A local HTTP server, and fetchers that treat it as the public web: names
 * are resolved from a table instead of DNS, the loopback address it listens on
 * counts as public, and its port is the one http is served on. Everything
 * else — the URL checks, the pinning, the redirects, the caps — is the real
 * thing.
 */
async function withServer(handler, run) {
  const requests = []
  const lookups = []
  let server = null
  server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, host: request.headers.host })
    handler(request, response, server.address().port)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const build = (overrides = {}) => createPublicWebFetcher({
    lookup: async (host) => {
      lookups.push(host)
      return [{ address: '127.0.0.1', family: 4 }]
    },
    isPublic: () => true,
    ports: { 'http:': port, 'https:': 443 },
    limits: { timeoutMs: 2000 },
    ...overrides,
  })
  const url = (path, host = 'public.test') => `http://${host}:${port}${path}`
  try {
    return await run({ build, requests, lookups, url, port })
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
}

const text = (response, body, headers = {}) => {
  response.writeHead(200, { 'content-type': 'text/plain', ...headers })
  response.end(body)
}

test('a URL is refused for what can be seen in it, and only the public web passes', () => {
  const allowed = [
    'https://example.com/gold', 'http://example.com/', 'http://example.com:80/x', 'https://example.com:443/x',
    'http://93.184.216.34/', 'http://[2606:4700::1111]/', 'https://sub.example.co.uk/a?b=c#d',
  ]
  for (const url of allowed) assert.equal(publicWebRefusal(url), null, url)

  const refused = {
    'file:///etc/passwd': /http\(s\)/,
    'ftp://example.com/': /http\(s\)/,
    'example.com': /http\(s\)/,
    'http://user:secret@example.com/': /credentials/,
    'http://example.com:8080/': /port 8080/,
    'https://example.com:80/': /port 80/,
    'http://localhost/workbench/api/queries/overview': /local name/,
    'http://anything.localhost/': /local name/,
    'http://printer.local/': /local name/,
    'http://intranet/': /not a public domain name/,
    'http://127.0.0.1:3080/workbench/api/queries/overview': /loopback, private or link-local/,
    'http://[::1]:3080/': /loopback, private or link-local/,
    'http://0.0.0.0:3080/': /loopback, private or link-local/,
    'http://10.1.2.3/': /loopback, private or link-local/,
    'http://192.168.1.10/': /loopback, private or link-local/,
    'http://172.16.0.5/': /loopback, private or link-local/,
    'http://169.254.169.254/latest/meta-data/': /loopback, private or link-local/,
    'http://100.64.0.1/': /loopback, private or link-local/,
    'http://198.18.1.215/': /loopback, private or link-local/,
    'http://192.0.2.1/': /loopback, private or link-local/,
    'http://203.0.113.1/': /loopback, private or link-local/,
    'http://224.0.0.1/': /loopback, private or link-local/,
    'http://240.0.0.1/': /loopback, private or link-local/,
    'http://[fc00::1]/': /loopback, private or link-local/,
    'http://[fe80::1]/': /loopback, private or link-local/,
    // Spellings of one address are one address.
    'http://2130706433/': /127\.0\.0\.1 is a loopback/,
    'http://0x7f000001/': /127\.0\.0\.1 is a loopback/,
    'http://127.1/': /127\.0\.0\.1 is a loopback/,
    'http://[::ffff:127.0.0.1]/': /loopback, private or link-local/,
    [`http://example.com/${'a'.repeat(2048)}`]: /at most 2048 characters/,
  }
  for (const [url, pattern] of Object.entries(refused)) assert.match(publicWebRefusal(url), pattern, url)
  assert.match(publicWebRefusal(null), /http\(s\)/)
  assert.match(publicWebRefusal(undefined), /http\(s\)/)

  assert.equal(publicWebRefusal('http://example.com:8080/', { 'http:': 8080 }), null, 'a fetcher serves the port it was built for')
  assert.equal(isPublicAddress('93.184.216.34', 4), true)
  assert.equal(isPublicAddress('10.0.0.1', 4), false)
  assert.equal(isPublicAddress('::1', 6), false)
})

test('a name is decided by what it resolves to, and a name that cannot be resolved is refused', async () => {
  await withServer(() => {}, async ({ requests }) => {
    const fetcher = createPublicWebFetcher({
      lookup: async (host) => {
        if (host === 'rebind.test') return [{ address: '127.0.0.1', family: 4 }]
        if (host === 'mixed.test') return [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }]
        if (host === 'empty.test') return []
        throw new Error('getaddrinfo ENOTFOUND')
      },
    })
    await assert.rejects(() => fetcher('http://rebind.test/'), /rebind\.test resolves to a loopback, private or link-local address/)
    await assert.rejects(() => fetcher('http://mixed.test/'), /mixed\.test resolves to a loopback, private or link-local address/)
    await assert.rejects(() => fetcher('http://empty.test/'), /empty\.test could not be resolved/)
    await assert.rejects(() => fetcher('http://gone.test/'), /gone\.test could not be resolved/)
    assert.deepEqual(requests, [], 'nothing was connected')
  })
})

test('the name is resolved once per request, and the connection goes where the check said', async () => {
  await withServer((request, response) => text(response, `served ${request.headers.host}`), async ({ requests, lookups, url }) => {
    let answers = 0
    const fetcher = createPublicWebFetcher({
      // The second answer is an address nothing listens on. A fetch that
      // resolved again for the connection — the way a rebinding name is
      // answered — would not reach the server.
      lookup: async () => {
        answers += 1
        return [{ address: answers === 1 ? '127.0.0.1' : '127.0.0.2', family: 4 }]
      },
      isPublic: () => true,
      ports: { 'http:': Number(new URL(url('/')).port) },
    })
    const page = await fetcher(url('/gold'))
    assert.equal(page.statusCode, 200)
    assert.match(page.body.content, /^served public\.test:\d+$/)
    assert.equal(answers, 1, 'the name was resolved once')
    assert.deepEqual(lookups, [])
    assert.deepEqual(requests.map((entry) => entry.url), ['/gold'])
    assert.equal(requests[0].host, new URL(url('/gold')).host, 'the Host header carries the name, not the address')
  })
})

test('a redirect is a new request: it is checked, resolved and pinned like the first', async () => {
  await withServer((request, response, port) => {
    if (request.url === '/start') {
      response.writeHead(302, { location: '/next' })
      response.end()
      return
    }
    if (request.url === '/next') {
      response.writeHead(307, { location: `http://other.test:${port}/end` })
      response.end()
      return
    }
    text(response, 'the end')
  }, async ({ build, requests, lookups, url }) => {
    const page = await build()(url('/start'))
    assert.equal(page.statusCode, 200)
    assert.equal(page.body.content, 'the end')
    assert.equal(page.url, url('/end', 'other.test'), 'the final URL is the one that was fetched')
    assert.deepEqual(lookups, ['public.test', 'public.test', 'other.test'], 'each hop is resolved on its own')
    assert.deepEqual(requests.map((entry) => entry.url), ['/start', '/next', '/end'])
  })
})

test('a redirect to an address that is not the public web is refused before it is asked for', async () => {
  await withServer((request, response, port) => {
    const target = {
      '/literal': 'http://127.0.0.1/',
      '/local': 'http://localhost/',
      '/creds': 'http://user:secret@public.test/',
      '/elsewhere': `http://public.test:${port + 1}/`,
    }[request.url]
    if (target === undefined) {
      text(response, 'the end')
      return
    }
    response.writeHead(302, { location: target })
    response.end()
  }, async ({ build, requests, url }) => {
    for (const path of ['/literal', '/local', '/creds', '/elsewhere']) {
      await assert.rejects(() => build()(url(path)), /redirected to an address that is not the public web/, path)
    }
    assert.deepEqual(requests.map((entry) => entry.url), ['/literal', '/local', '/creds', '/elsewhere'], 'only the first hop was asked for')
  })
})

test('a redirect to a name that resolves privately is refused before it is asked for', async () => {
  await withServer((request, response, port) => {
    response.writeHead(302, { location: `http://rebind.test:${port}/end` })
    response.end()
  }, async ({ build, requests, url }) => {
    const fetcher = build({
      lookup: async (host) => (host === 'rebind.test'
        ? [{ address: '10.0.0.1', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }]),
      isPublic: (address, family) => address === '127.0.0.1' || isPublicAddress(address, family),
    })
    await assert.rejects(() => fetcher(url('/start')), /rebind\.test resolves to a loopback, private or link-local address/)
    assert.deepEqual(requests.map((entry) => entry.url), ['/start'], 'only the first hop was asked for')
  })
})

test('a page that keeps redirecting is given up on', async () => {
  await withServer((request, response) => {
    response.writeHead(302, { location: '/again' })
    response.end()
  }, async ({ build, requests, url }) => {
    await assert.rejects(() => build()(url('/start')), /redirected more than 5 times/)
    assert.equal(requests.length, 6, 'five redirects are followed, the sixth is not')
  })
})

test('a redirect without a location is an error, not a page', async () => {
  await withServer((request, response) => {
    response.writeHead(302)
    response.end()
  }, async ({ build, url }) => {
    await assert.rejects(() => build()(url('/start')), /redirected without saying where/)
  })
})

test('a page arrives decoded, whatever it was compressed with, and a status is a result', async () => {
  await withServer((request, response) => {
    if (request.url === '/gzip') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' })
      response.end(gzipSync(Buffer.from('<h1>Gold</h1><p>4000 USD</p>')))
      return
    }
    if (request.url === '/latin') {
      response.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' })
      response.end(Buffer.from('café', 'latin1'))
      return
    }
    if (request.url === '/json') {
      response.writeHead(200, { 'content-type': 'application/vnd.api+json' })
      response.end('{"a":1}')
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain' })
    response.end('nothing here')
  }, async ({ build, url }) => {
    const page = build()
    const gz = await page(url('/gzip'))
    assert.deepEqual(gz.body, { kind: 'html', content: '<h1>Gold</h1><p>4000 USD</p>' })
    assert.equal(gz.truncated, false)
    assert.equal((await page(url('/latin'))).body.content, 'café')
    assert.deepEqual((await page(url('/json'))).body, { kind: 'text', content: '{"a":1}' })
    const missing = await page(url('/missing'))
    assert.equal(missing.statusCode, 404)
    assert.equal(missing.body.content, 'nothing here')
  })
})

test('what a page cannot be decoded from is refused', async () => {
  await withServer((request, response) => {
    if (request.url === '/pdf') {
      response.writeHead(200, { 'content-type': 'application/pdf' })
      response.end('%PDF-1.7')
      return
    }
    if (request.url === '/encoding') {
      response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'compress' })
      response.end('x')
      return
    }
    if (request.url === '/charset') {
      response.writeHead(200, { 'content-type': 'text/html; charset=nonsense-8' })
      response.end('x')
      return
    }
    response.writeHead(200)
    response.end('x')
  }, async ({ build, url }) => {
    const page = build()
    await assert.rejects(() => page(url('/pdf')), /unsupported content type "application\/pdf"/)
    await assert.rejects(() => page(url('/none')), /unsupported content type "unknown"/)
    await assert.rejects(() => page(url('/encoding')), /unsupported content encoding "compress"/)
    await assert.rejects(() => page(url('/charset')), /unsupported charset "nonsense-8"/)
  })
})

test('a page is cut short at the caps instead of being read whole', async () => {
  await withServer((request, response) => {
    if (request.url === '/bomb') {
      response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' })
      response.end(gzipSync(Buffer.alloc(5 * 1024 * 1024, 97)))
      return
    }
    text(response, 'b'.repeat(5000))
  }, async ({ build, url }) => {
    const page = build({ limits: { maxBodyBytes: 1000, maxResponseBytes: 4096, timeoutMs: 5000 } })
    const big = await page(url('/big'))
    assert.equal(big.truncated, true)
    assert.equal(big.body.content.length, 1000, 'what fits is kept')
    // A small response that is large once decompressed is capped after it is
    // decompressed, not before.
    const bomb = await page(url('/bomb'))
    assert.equal(bomb.truncated, true)
    assert.ok(bomb.body.content.length <= 1000)
    assert.equal(bomb.body.content, 'a'.repeat(bomb.body.content.length))
  })
})

test('a server that does not answer is given up on', async () => {
  await withServer(() => {}, async ({ build, url }) => {
    await assert.rejects(() => build({ limits: { timeoutMs: 150 } })(url('/slow')), /timed out after 150 ms/)
  })
})

test('a server that hangs up half way leaves a page that says it was cut short', async () => {
  await withServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain', 'content-length': '100' })
    response.write('only this much')
    // Long enough for the client to have read the head and that much of the
    // body, so what it sees is a connection that dies under a response.
    setTimeout(() => response.destroy(), 100)
  }, async ({ build, url }) => {
    const page = await build()(url('/half'))
    assert.equal(page.body.content, 'only this much')
    assert.equal(page.truncated, true)
  })
})
