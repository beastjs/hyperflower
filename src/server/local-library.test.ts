import { test, expect } from 'bun:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { LocalLibrary, localLibraryMiddleware } from './local-library'

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/m5sAAAAASUVORK5CYII='
const image = {id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', kind:'image', label:'FLUX 1', prompt:'test astronaut', aspect:'1:1', status:'done', stage:'Generating', images:[png], neurons:57.6, createdAt:1234}

test('archives image bytes in local files, deduplicates and reopens SQLite history', async () => {
  const dir = await mkdtemp(join(tmpdir(),'hyperflower-store-'))
  let store = new LocalLibrary(dir)
  try {
    const metadata = { enhancedPrompt: 'Astronaut. Cool rim lighting', promptSections: { subject: 'Astronaut', lighting: 'Cool rim lighting' }, colorMood: { colors: [{ hex: '#123456', coverage: 100 }], transitions: [] } }
    const job = await store.save({ ...image, ...metadata })
    expect(job.enhancedPrompt).toBe(metadata.enhancedPrompt)
    expect(job.promptSections).toEqual(metadata.promptSections)
    expect(job.colorMood).toEqual(metadata.colorMood)
    expect(job.images?.[0]).toBe(`/api/local-library/media/${image.id}/0`)
    expect(job.prompt).toBe(image.prompt)
    expect(job.neurons).toBe(57.6)
    expect(await store.save(image)).toEqual(job)
    expect(store.list()).toEqual([job])
    const file = store.file(image.id,0)!
    expect(await readFile(file.path)).toEqual(Buffer.from(png.split(',')[1], 'base64'))
    store.close()
    store = new LocalLibrary(dir)
    expect(store.list()).toEqual([job])
    expect(store.file(image.id,0)?.contentType).toBe('image/png')
  } finally { store.close(); await rm(dir,{recursive:true,force:true}) }
})

test('archives remote video bytes locally; rejects arbitrary sources', async () => {
  const dir = await mkdtemp(join(tmpdir(),'hyperflower-store-'))
  const store = new LocalLibrary(dir)
  const original = globalThis.fetch
  let requested = 0
  globalThis.fetch = (async () => { requested++; return new Response(new Uint8Array([1,2,3,4,5]), { headers:{'content-type':'video/mp4'} }) }) as unknown as typeof fetch
  try {
    const video = { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', kind:'video', label:'Seedance', prompt:'test', aspect:'16:9', status:'done', stage:'Generating', video:'https://assets.bytepluses.com/video.mp4' }
    const saved = await store.save(video)
    expect(saved.video).toContain('/api/local-library/media/')
    expect(await readFile(store.file(video.id,0)!.path)).toEqual(Buffer.from([1,2,3,4,5]))
    expect(requested).toBe(1)
    await expect(store.save({...video,id:'cccccccc-cccc-cccc-cccc-cccccccccccc',video:'https://example.org/file'})).rejects.toThrow('not approved')
    expect(requested).toBe(1)
  } finally { globalThis.fetch=original;store.close();await rm(dir,{recursive:true,force:true}) }
})

test('local HTTP endpoint returns the gallery and supports range reads', async () => {
  const dir = await mkdtemp(join(tmpdir(),'hyperflower-store-'))
  const store = new LocalLibrary(dir)
  const server = createServer((req,res)=>void localLibraryMiddleware(req,res,new URL(req.url??'/', 'http://localhost').pathname,store))
  try {
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    const address=server.address()
    if(!address||typeof address==='string')throw Error('No server address')
    const origin=`http://127.0.0.1:${address.port}`
    const saved=await fetch(origin+'/api/local-library',{method:'POST',body:JSON.stringify(image)})
    expect(saved.status).toBe(200)
    const list=await (await fetch(origin+'/api/local-library')).json() as {jobs:{images:string[]}[]}
    expect(list.jobs).toHaveLength(1)
    const part=await fetch(origin+list.jobs[0].images[0],{headers:{range:'bytes=0-3'}})
    expect(part.status).toBe(206)
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(new Uint8Array([137,80,78,71]))
  } finally { server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();await rm(dir,{recursive:true,force:true}) }
})
