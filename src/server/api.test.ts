import { expect, test } from 'bun:test'
import { ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Schema } from 'effect'
import { buildRequest, type Settings } from '../lib/generate'
import { apiMiddleware, enhanceGenerationRequest, GenerateRequest } from './api'
import { runPromise } from '../lib/runtime'

const decode = Schema.decodeUnknownExit(GenerateRequest)

const settings: Settings = {
  mode: 'image',
  prompt: 'a lake at dawn',
  imageModel: 'fluxSchnell',
  videoModel: 'seedanceFast',
  aspect: '16:9',
  resolution: '720p',
  duration: 5,
  imageUrl: '',
  references: [],
  steps: 20,
  model3d: 'hitem3d',
  resolution3d: '1536',
  texture: true,
  format3d: 'glb'
}

test.each([
  { imageModel: 'fluxSchnell' },
  { imageModel: 'flux2Klein' },
  { imageModel: 'flux2Dev' },
  { imageModel: 'seedream5Pro' },
  { imageModel: 'soulv2' },
  { mode: 'video', videoModel: 'seedanceFast' },
  { mode: 'video', videoModel: 'seedanceText' },
  { mode: 'video', videoModel: 'wanReference', imageUrl: 'https://img/a.png' },
  { mode: '3d', references: ['data:image/png;base64,AAAA', 'https://img/back.png'] }
] as Partial<Settings>[])('accepts what the UI builds for %o', (overrides) => {
  const request = buildRequest({ ...settings, ...overrides })
  expect(typeof request).toBe('object')
  expect(decode(request)._tag).toBe('Success')
})

test('a 3D request needs 1-4 views and a views bitmap that matches them', () => {
  const request = (input: object) => ({ kind: '3d', model: 'hitem3d', input })
  expect(buildRequest({ ...settings, mode: '3d' })).toBe('Add 1–4 photos of the object: front, back, left, right.')
  expect(decode(request({ images: [] }))._tag).toBe('Failure')
  expect(decode(request({ images: Array(5).fill('https://img/a.png') }))._tag).toBe('Failure')
  expect(decode(request({ images: ['a', 'b'], views: '1010' }))._tag).toBe('Success')
  expect(decode(request({ images: ['a', 'b'], views: '1000' }))._tag).toBe('Failure')
  expect(decode(request({ images: ['a'], face: 50 }))._tag).toBe('Failure')
})

test('rejects an unknown model, a kind mismatch, and invalid input', () => {
  expect(decode({ kind: 'image', model: 'nope', input: { prompt: 'p' } })._tag).toBe('Failure')
  expect(decode({ kind: 'video', model: 'fluxSchnell', input: { prompt: 'p' } })._tag).toBe('Failure')
  expect(decode({ kind: 'image', model: 'fluxSchnell', input: { prompt: 'p', steps: 50 } })._tag).toBe('Failure')
  expect(decode({ kind: 'video', model: 'seedanceFast', input: { duration: 5 } })._tag).toBe('Failure')
})

test('strips unknown fields instead of forwarding them to providers', () => {
  const exit = decode({ kind: 'image', model: 'fluxSchnell', input: { prompt: 'p', extra: 1 }, other: true })
  expect(exit).toMatchObject({ _tag: 'Success', value: { kind: 'image', model: 'fluxSchnell', input: { prompt: 'p' } } })
})

test('answers bad requests with a short message', async () => {
  const send = async (body: string) => {
    const req = Object.assign(Readable.from([body]), { method: 'POST', url: '/api/generate' })
    const res = new ServerResponse(req as never)
    let out = ''
    res.end = ((chunk: string) => ((out = chunk), res)) as never
    await apiMiddleware(req as never, res, () => {})
    return [res.statusCode, JSON.parse(out).error]
  }
  expect(await send('not json')).toEqual([400, 'Expected a valid JSON string'])
  expect(await send('{"kind":"image","model":"nope","input":{}}')).toEqual([400, 'Unknown image model\n  at ["model"]'])
  expect(await send('{"kind":"video","model":"fluxSchnell","input":{}}')).toEqual([400, 'Unknown video model\n  at ["model"]'])
  expect(await send('{"kind":"audio"}')).toEqual([400, 'kind must be "image", "video" or "3d"'])
  expect(await send('{"kind":"image","model":"fluxSchnell","input":{"prompt":"p","steps":50}}')).toEqual([
    400,
    'Expected a value between 1 and 8\n  at ["input"]["steps"]'
  ])
})

test('relays generated files from Ark storage only', async () => {
  const get = async (target: string, upstream?: Response) => {
    const originalFetch = globalThis.fetch
    const fetched: string[] = []
    globalThis.fetch = (async (url: URL) => (fetched.push(String(url)), upstream ?? new Response(null, { status: 500 }))) as never
    const req = Object.assign(Readable.from([]), { method: 'GET', url: `/api/files?url=${encodeURIComponent(target)}` })
    const res = new ServerResponse(req as never)
    const chunks: Buffer[] = []
    res.write = ((chunk: Buffer) => (chunks.push(Buffer.from(chunk)), true)) as never
    res.end = ((chunk?: string | Buffer) => (chunk && chunks.push(Buffer.from(chunk)), res.emit('finish'), res)) as never
    try {
      await apiMiddleware(req as never, res, () => {})
    } finally {
      globalThis.fetch = originalFetch
    }
    return { status: res.statusCode, body: Buffer.concat(chunks).toString(), fetched }
  }
  const file = 'https://ark-common-storage-prod-ap-southeast-1.tos-ap-southeast-1.volces.com/m.glb?X-Tos-Expires=604800'

  const ok = await get(file, new Response('glTF', { headers: { 'content-type': 'binary/octet-stream' } }))
  expect(ok).toEqual({ status: 200, body: 'glTF', fetched: [file] })

  const expired = await get(file, new Response(null, { status: 403 }))
  expect([expired.status, JSON.parse(expired.body).error]).toEqual([410, 'This file has expired'])

  for (const target of ['https://example.com/m.glb', 'http://x.volces.com/m.glb', 'https://volces.com.evil.io/m.glb', 'nope']) {
    const rejected = await get(target)
    expect([rejected.status, rejected.fetched]).toEqual([400, []])
  }
})

test('the prompt relay preserves model settings and never sends reference media to the agent', async () => {
  const originalFetch = globalThis.fetch
  const previousKey = process.env.ARK_API_KEY
  process.env.ARK_API_KEY = 'fixture-only'
  const calls: { url: string; body: unknown }[] = []
  globalThis.fetch = (async (url: string | URL, init: RequestInit = {}) => {
    const body = JSON.parse(new TextDecoder().decode(init.body as Uint8Array))
    calls.push({ url: String(url), body })
    return Response.json({ choices: [{ message: { content: JSON.stringify({ subject: 'Enhanced prompt' }) } }] })
  }) as typeof fetch
  try {
    const image = { kind: 'image', model: 'seedream5Pro', input: { prompt: 'original', size: '2K', image: ['https://img/reference.png'] } } as const
    const result = await runPromise(enhanceGenerationRequest(image))
    expect(result).toEqual({ request: { ...image, input: { ...image.input, prompt: 'Enhanced prompt' } }, enhancedPrompt: 'Enhanced prompt', promptSections: { subject: 'Enhanced prompt' } })
    expect(calls[0].url).toEndWith('/chat/completions')
    expect(JSON.stringify(calls[0].body)).not.toContain('https://img/reference.png')
    expect(JSON.stringify(calls[0].body)).toContain('referenceCount')
    const video = { kind: 'video', model: 'wanReference', input: { prompt: 'original', duration: 5, resolution: '720p', image_urls: ['https://img/frame.png'] } } as const
    expect((await runPromise(enhanceGenerationRequest(video))).request).toEqual({ ...video, input: { ...video.input, prompt: 'Enhanced prompt' } })
    const model3d = { kind: '3d', model: 'hitem3d', input: { images: ['https://img/model.png'] } } as const
    expect(await runPromise(enhanceGenerationRequest(model3d))).toEqual({ request: model3d, enhancedPrompt: undefined })
    const frameOnly = { kind: 'video', model: 'seedanceFast', input: { image_url: 'https://img/frame.png' } } as const
    expect(await runPromise(enhanceGenerationRequest(frameOnly))).toEqual({ request: frameOnly, enhancedPrompt: undefined })
    expect(calls).toHaveLength(2)
  } finally {
    globalThis.fetch = originalFetch
    if (previousKey === undefined) delete process.env.ARK_API_KEY
    else process.env.ARK_API_KEY = previousKey
  }
})

test('generation sends enhanced prompt to provider; failure stops before media generation', async () => {
  const originalFetch = globalThis.fetch
  const previousKey = process.env.ARK_API_KEY
  process.env.ARK_API_KEY = 'fixture-only'
  const calls: { url: string; body: unknown }[] = []
  let fail = false
  globalThis.fetch = (async (url: string | URL, init: RequestInit = {}) => {
    const body = JSON.parse(new TextDecoder().decode(init.body as Uint8Array))
    calls.push({ url: String(url), body })
    if (String(url).endsWith('/chat/completions')) {
      return fail ? Response.json({ error: { message: 'fixture failure' } }, { status: 503 }) : Response.json({ choices: [{ message: { content: JSON.stringify({ subject: 'A refined image prompt' }) } }] })
    }
    if (String(url).endsWith('/images/generations')) return Response.json({ data: [{ url: 'https://img/generated.png' }] })
    throw Error('Unexpected request in offline fixture')
  }) as typeof fetch
  const send = async () => {
    const req = Object.assign(Readable.from([JSON.stringify({ kind: 'image', model: 'seedream5Pro', input: { prompt: 'original', size: '2K' } })]), { method: 'POST', url: '/api/generate' })
    const res = new ServerResponse(req as never)
    let out = ''
    res.end = ((chunk: string) => ((out = chunk), res)) as never
    await apiMiddleware(req as never, res, () => {})
    return { status: res.statusCode, body: JSON.parse(out) }
  }
  try {
    expect(await send()).toEqual({ status: 200, body: { images: ['https://img/generated.png'], enhancedPrompt: 'A refined image prompt', promptSections: { subject: 'A refined image prompt' } } })
    expect(calls.map(({ url }) => url.split('/api/v3')[1])).toEqual(['/chat/completions', '/images/generations'])
    expect(calls[1].body).toMatchObject({ prompt: 'A refined image prompt', size: '2K' })
    calls.length = 0
    fail = true
    const failed = await send()
    expect(failed.status).toBe(502)
    expect(failed.body.error).toContain('Prompt enhancement failed')
    expect(calls).toHaveLength(1)
  } finally {
    globalThis.fetch = originalFetch
    if (previousKey === undefined) delete process.env.ARK_API_KEY
    else process.env.ARK_API_KEY = previousKey
  }
})

test('dev trace shows real stages and enhanced prompt before media completes; production hides trace', async () => {
  const previousFetch = globalThis.fetch
  const previousKey = process.env.ARK_API_KEY
  process.env.ARK_API_KEY = 'fixture-only'
  let releaseEnhancer!: () => void
  let releaseProvider!: () => void
  let enhancerReached!: () => void
  let providerReached!: () => void
  const enhancerGate = new Promise<void>(resolve => { releaseEnhancer = resolve })
  const providerGate = new Promise<void>(resolve => { releaseProvider = resolve })
  const atEnhancer = new Promise<void>(resolve => { enhancerReached = resolve })
  const atProvider = new Promise<void>(resolve => { providerReached = resolve })
  globalThis.fetch = (async (url: string | URL) => {
    if (String(url).endsWith('/chat/completions')) {
      enhancerReached()
      await enhancerGate
      return Response.json({ choices: [{ message: { content: JSON.stringify({ subject: 'Debug enhanced prompt' }) } }] })
    }
    if (String(url).endsWith('/images/generations')) {
      providerReached()
      await providerGate
      return Response.json({ data: [{ url: 'https://img/generated.png' }] })
    }
    throw Error('Unexpected offline fixture request')
  }) as typeof fetch
  const id = '12345678-1234-1234-1234-123456789abc'
  const request = async (method: string, url: string, body = '', debug = true) => {
    const req = Object.assign(Readable.from([body]), { method, url, headers: { 'x-hyperflower-debug-id': id } })
    const res = new ServerResponse(req as never)
    let out = '', next = false
    res.end = ((chunk: string) => ((out = chunk), res)) as never
    await apiMiddleware(req as never, res, () => { next = true }, debug)
    return { status: res.statusCode, body: out ? JSON.parse(out) : undefined, next }
  }
  const url = `/api/debug/generation/${id}`
  const pushed: { events: { stage: string; at: number }[]; enhancedPrompt?: string }[] = []
  const streamReq = Object.assign(Readable.from([]), { method: 'GET', url: `${url}/events` })
  const streamRes = new ServerResponse(streamReq as never)
  streamRes.flushHeaders = (() => {}) as never
  streamRes.write = ((chunk: string) => {
    if (chunk.startsWith('data: ')) pushed.push(JSON.parse(chunk.slice(6)))
    return true
  }) as never
  streamRes.end = (() => { streamRes.emit('close'); return streamRes }) as never
  await apiMiddleware(streamReq as never, streamRes, () => { throw Error('Expected debug stream') }, true)
  const pending = request('POST', '/api/generate', JSON.stringify({ kind: 'image', model: 'seedream5Pro', input: { prompt: 'original' } }))
  try {
    await atEnhancer
    const enhancing = await request('GET', url)
    expect(enhancing.body.events.map((e: {stage:string}) => e.stage)).toEqual(['received','validating','enhancing'])
    expect(enhancing.body.enhancedPrompt).toBeUndefined()
    expect(pushed.map(trace => trace.events.at(-1)?.stage)).toEqual(['received', 'validating', 'enhancing'])
    releaseEnhancer()
    await atProvider
    const generating = await request('GET', url)
    expect(generating.body.events.map((e: {stage:string}) => e.stage)).toEqual(['received','validating','enhancing','enhanced','generating'])
    expect(generating.body.enhancedPrompt).toBe('Debug enhanced prompt')
    expect(pushed.at(-2)?.enhancedPrompt).toBe('Debug enhanced prompt')
    expect(pushed.at(-1)?.events.at(-1)?.stage).toBe('generating')
    expect((await request('GET', url, '', false)).next).toBe(true)
    releaseProvider()
    const completed = await pending
    expect(completed.body).toEqual({ images: ['https://img/generated.png'], enhancedPrompt: 'Debug enhanced prompt', promptSections: { subject: 'Debug enhanced prompt' } })
    expect((await request('GET', url)).body.events.at(-1).stage).toBe('complete')
    expect(pushed.map(trace => trace.events.at(-1)?.stage)).toEqual(['received', 'validating', 'enhancing', 'enhanced', 'generating', 'complete'])
    expect((await request('GET', `${url}/events`, '', false)).next).toBe(true)
  } finally {
    streamRes.emit('close')
    releaseEnhancer()
    releaseProvider()
    await pending
    globalThis.fetch = previousFetch
    if (previousKey === undefined) delete process.env.ARK_API_KEY
    else process.env.ARK_API_KEY = previousKey
  }
})

test('FLUX operational enhancement failures retain exact validated raw input; refusals fail closed', async () => {
  const originalFetch = globalThis.fetch
  const previousKey = process.env.ARK_API_KEY
  process.env.ARK_API_KEY = 'fixture-only'
  const raw = { kind: 'image', model: 'fluxSchnell', input: { prompt: 'A running shoe\nColor mood: #DD7733' } } as const
  try {
    for (const response of [
      () => Response.json({ error: { message: 'Service unavailable' } }, { status: 503 }),
      () => Response.json({ error: { message: 'Rate limit exceeded' } }, { status: 429 }),
      () => Response.json({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] }),
      () => Response.json({ choices: [{ message: { content: '```invalid format' } }] }),
      () => { throw Error('Network unreachable') }
    ]) {
      globalThis.fetch = (async (_url: string | URL, _init: RequestInit = {}) => response()) as typeof fetch
      const result = await runPromise(enhanceGenerationRequest(raw))
      expect(result).toEqual({ request: raw, enhancedPrompt: undefined, fallbackPrompt: raw.input.prompt })
    }
    for (const response of [
      () => Response.json({ error: { code: 'ContentFilter', message: 'Request blocked by policy' } }, { status: 429 }),
      () => Response.json({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }),
      () => Response.json({ choices: [{ message: { refusal: 'The request was refused', content: 'Sorry, I cannot help.' } }] }),
      () => Response.json({ error: { message: 'Bad request' } }, { status: 400 }),
      () => Response.json({ error: { message: 'Unauthorized' } }, { status: 401 })
    ]) {
      globalThis.fetch = (async (_url: string | URL, _init: RequestInit = {}) => response()) as typeof fetch
      await expect(runPromise(enhanceGenerationRequest(raw))).rejects.toThrow()
    }
  } finally {
    globalThis.fetch = originalFetch
    if (previousKey === undefined) delete process.env.ARK_API_KEY
    else process.env.ARK_API_KEY = previousKey
  }
})
