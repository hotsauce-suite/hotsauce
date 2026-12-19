// Sends www.hotsauce.work to https://hotsauce.work and serves the static pages with security headers.
// demo.hotsauce.work serves the live demo: the web app built with its in-browser mock API
// (docs/PLAN-live-demo.md) from /demo/, which only hotsauce.work may frame.

import { serveMacDownload } from './mac-download.js'

const DEMO_HOST = 'demo.hotsauce.work'
const FRAMERS = "frame-ancestors 'self' https://hotsauce.work http://localhost:*"
// Two years, subdomains included. While the zone's HSTS setting is on (12 months), Cloudflare replaces this
// header with the zone's; it takes effect only if that setting is turned off.
const HSTS = 'max-age=63072000; includeSubDomains'
// The install guide, its script and the map for language models (docs/PLAN-one-click-install.md):
// plain text that curl and agents read inline, always the newest copy.
const PLAIN = {
  '/install.md': 'text/markdown; charset=utf-8',
  '/install.sh': 'text/plain; charset=utf-8',
  '/llms.txt': 'text/plain; charset=utf-8',
}

/**
 * A 206 slice (or 416) for a Range request on a whole-file 200, which Safari needs to play audio
 * and video; null when there is nothing to slice.
 */
async function rangeResponse(request, res, headers) {
  const range = request.headers.get('range')
  if (request.method !== 'GET' || res.status !== 200 || !range) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(range)
  const buf = await res.arrayBuffer()
  const size = buf.byteLength
  let start = m && m[1] !== '' ? Number(m[1]) : NaN
  let end = m && m[2] !== '' ? Number(m[2]) : size - 1
  if (m && m[1] === '' && m[2] !== '') {
    start = Math.max(0, size - Number(m[2]))
    end = size - 1
  }
  if (!m || Number.isNaN(start) || start >= size || end < start) {
    headers.set('content-range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }
  end = Math.min(end, size - 1)
  headers.set('content-range', `bytes ${start}-${end}/${size}`)
  headers.set('content-length', String(end - start + 1))
  headers.set('accept-ranges', 'bytes')
  return new Response(buf.slice(start, end + 1), { status: 206, headers })
}

async function serveDemo(request, env, url) {
  // Built files come from /demo/; every other path is an app route and gets the app itself.
  const isFile =
    /^\/(assets|excalidraw|music|icons)\//.test(url.pathname) ||
    /^\/[^/]+\.(js|svg|png|ico|json|txt)$/.test(url.pathname)
  const asset = new URL(isFile ? `/demo${url.pathname}` : '/demo/', url)
  const res = await env.ASSETS.fetch(new Request(asset, request))
  const headers = new Headers(res.headers)
  headers.set('x-content-type-options', 'nosniff')
  headers.set('referrer-policy', 'strict-origin-when-cross-origin')
  headers.set('content-security-policy', FRAMERS)
  if (env.SITE_VERSION) headers.set('x-site-version', env.SITE_VERSION)
  if (url.protocol === 'https:') headers.set('strict-transport-security', HSTS)
  if (url.pathname.startsWith('/assets/')) {
    headers.set('cache-control', 'public, max-age=31536000, immutable')
  } else if (!isFile || url.pathname === '/mockServiceWorker.js') {
    headers.set('cache-control', 'no-cache')
  }
  // The background music (docs/PLAN-background-music.md): Safari plays audio only in byte ranges.
  if (url.pathname.startsWith('/music/')) {
    headers.set('accept-ranges', 'bytes')
    const sliced = await rangeResponse(request, res, headers)
    if (sliced) return sliced
  }
  return new Response(res.body, { status: res.status, headers })
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.hostname === 'www.hotsauce.work') {
      url.hostname = 'hotsauce.work'
      url.protocol = 'https:'
      return Response.redirect(url.toString(), 301)
    }
    if (url.hostname === DEMO_HOST) return serveDemo(request, env, url)
    if (
      url.pathname === '/download/mac' ||
      url.pathname === '/download/voice-mac' ||
      url.pathname === '/download/mac.json'
    ) {
      return serveMacDownload(url, env, ctx)
    }
    // The demo only lives on its own address.
    if (url.pathname === '/demo' || url.pathname.startsWith('/demo/')) {
      return env.ASSETS.fetch(new Request(new URL('/404-does-not-exist', url), request))
    }
    const res = await env.ASSETS.fetch(request)
    const headers = new Headers(res.headers)
    headers.set('x-content-type-options', 'nosniff')
    headers.set('referrer-policy', 'strict-origin-when-cross-origin')
    headers.set('x-frame-options', 'DENY')
    // The commit GitHub deployed (docs/PLAN-site-deploy.md), so the deploy can check it went live.
    if (env.SITE_VERSION) headers.set('x-site-version', env.SITE_VERSION)
    if (url.protocol === 'https:') headers.set('strict-transport-security', HSTS)
    if (res.ok && PLAIN[url.pathname]) {
      headers.set('content-type', PLAIN[url.pathname])
      headers.set('content-disposition', 'inline')
      headers.set('cache-control', 'no-cache')
      headers.set('access-control-allow-origin', '*')
    }
    if (
      (res.ok || res.status === 304) &&
      (url.pathname.startsWith('/img/') || url.pathname.startsWith('/video/'))
    ) {
      headers.set('cache-control', 'public, max-age=86400')
    }
    // Safari only plays video served in byte ranges; answer a Range request with a 206 slice.
    if (url.pathname.startsWith('/video/')) {
      const sliced = await rangeResponse(request, res, headers)
      if (sliced) return sliced
    }
    if (url.pathname.startsWith('/video/')) headers.set('accept-ranges', 'bytes')
    return new Response(res.body, { status: res.status, headers })
  },
}
