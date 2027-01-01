// Local-only gallery. SQLite stores metadata; generated media stays in durable files.
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, createReadStream, statSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createWriteStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Schema, Option } from 'effect'
import type { Job } from '../lib/generate'
import { isWorkflowId } from '../lib/generation-debug'
import { PromptSections } from '../lib/prompt-sections'
const hexColor = Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/i))
const ColorMood = Schema.Struct({ colors: Schema.Array(Schema.Struct({ hex: hexColor, coverage: Schema.Number })).check(Schema.isBetweenLength(1,8)), transitions: Schema.Array(Schema.Struct({ from: hexColor, to: hexColor, kind: Schema.Literals(['soft blend','contrasting edge']), share: Schema.Number })).check(Schema.isBetweenLength(0,4)) })

const CompletedJob = Schema.Struct({
  id: Schema.String, kind: Schema.Literals(['image', 'video', '3d']),
  label: Schema.String, prompt: Schema.String, aspect: Schema.String,
  enhancedPrompt: Schema.optionalKey(Schema.String.check(Schema.isBetweenLength(1,12000))), promptSections: Schema.optionalKey(PromptSections), colorMood: Schema.optionalKey(ColorMood),
  status: Schema.Literal('done'), stage: Schema.String,
  images: Schema.optionalKey(Schema.Array(Schema.String)),
  video: Schema.optionalKey(Schema.String),
  model3d: Schema.optionalKey(Schema.Struct({ url: Schema.String, format: Schema.Literals(['glb','obj','stl','fbx','usdz']) })),
  neurons: Schema.optionalKey(Schema.Number), createdAt: Schema.optionalKey(Schema.Number)
})
type CompletedJob = typeof CompletedJob.Type
const maxRequestBytes = 64 * 1024 * 1024
const maxMediaBytes = 256 * 1024 * 1024
const mediaHostSuffixes = ['.volces.com', '.bytepluses.com', '.byteplus.com', '.higgsfield.ai', '.higgsfield.com']
const imageTypes: Record<string,string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif' }
const formatTypes: Record<string,string> = { glb:'model/gltf-binary', obj:'text/plain', stl:'model/stl', fbx:'application/octet-stream', usdz:'model/vnd.usdz+zip' }
type MediaRecord = { name: string; type: string; source: string }
export const localMediaPrefix = '/api/local-library/media/'
const mediaUrl = (id: string, index: number) => `${localMediaPrefix}${id}/${index}`
const allowedRemote = (source: string) => {
  const url = URL.canParse(source) ? new URL(source) : undefined
  return Boolean(url && url.protocol === 'https:' && !url.username && !url.password && !url.port && mediaHostSuffixes.some(suffix => url.hostname.endsWith(suffix)))
}

export class LocalLibrary {
  readonly db: DatabaseSync
  readonly mediaDir: string
  private pending = new Map<string, Promise<Job>>()
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    this.mediaDir = join(root, 'assets')
    mkdirSync(this.mediaDir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(root, 'library.sqlite'))
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS generations (
        id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, job TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS media (
        job_id TEXT NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
        asset_index INTEGER NOT NULL, name TEXT NOT NULL, content_type TEXT NOT NULL,
        PRIMARY KEY(job_id, asset_index)
      );
    `)
  }
  list(): Job[] {
    return this.db.prepare('SELECT job FROM generations ORDER BY created_at DESC, rowid DESC').all().map(row => JSON.parse(String(row.job)) as Job)
  }
  get(id: string): Job | undefined {
    const row = this.db.prepare('SELECT job FROM generations WHERE id = ?').get(id)
    return row ? JSON.parse(String(row.job)) as Job : undefined
  }
  file(id: string, index: number) {
    const row = this.db.prepare('SELECT name, content_type FROM media WHERE job_id = ? AND asset_index = ?').get(id, index)
    return row ? { path: join(this.mediaDir, String(row.name)), contentType: String(row.content_type) } : undefined
  }
  save(input: unknown): Promise<Job> {
    const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(CompletedJob)(input))
    if (!parsed || !isWorkflowId(parsed.id) || parsed.prompt.length > 12000 || parsed.label.length > 200 || parsed.aspect.length > 20) throw Error('Invalid completed generation.')
    const existing = this.get(parsed.id)
    if (existing) return Promise.resolve(existing)
    const inFlight = this.pending.get(parsed.id)
    if (inFlight) return inFlight
    const saving = this.archive(parsed).finally(() => this.pending.delete(parsed.id))
    this.pending.set(parsed.id, saving)
    return saving
  }
  private async archive(job: CompletedJob): Promise<Job> {
    const sources = job.kind === 'image' ? job.images ?? [] : job.kind === 'video' ? (job.video ? [job.video] : []) : job.model3d ? [job.model3d.url] : []
    if (!sources.length || sources.length > 16) throw Error('No completed media to save.')
    const files: MediaRecord[] = []
    try {
      for (const [index, source] of sources.entries()) {
        files.push(await this.archiveMedia(job, index, source))
      }
      const stored: Job = { id: job.id, kind:job.kind, label:job.label, prompt:job.prompt, aspect:job.aspect, status:'done', stage:'Completed',
        ...(job.enhancedPrompt && { enhancedPrompt:job.enhancedPrompt }), ...(job.promptSections && { promptSections:job.promptSections }),
        ...(job.colorMood && { colorMood: { colors: [...job.colorMood.colors], transitions: [...job.colorMood.transitions] } }),
        ...(job.neurons !== undefined && { neurons:job.neurons }),
        createdAt: job.createdAt ?? Date.now(),
        ...(job.kind === 'image' && { images: files.map((_, i) => mediaUrl(job.id,i)) }),
        ...(job.kind === 'video' && { video: mediaUrl(job.id,0) }),
        ...(job.kind === '3d' && job.model3d && { model3d:{ url:mediaUrl(job.id,0), format:job.model3d.format } })
      }
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.prepare('INSERT INTO generations(id,created_at,job) VALUES(?,?,?)').run(job.id, stored.createdAt ?? Date.now(), JSON.stringify(stored))
        const insert = this.db.prepare('INSERT INTO media(job_id,asset_index,name,content_type) VALUES(?,?,?,?)')
        files.forEach((file, i) => insert.run(job.id, i, file.name, file.type))
        this.db.exec('COMMIT')
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
      return stored
    } catch (error) {
      await Promise.all(files.map(file => rm(join(this.mediaDir,file.name), { force:true })))
      throw error
    }
  }
  private async archiveMedia(job: CompletedJob, index: number, source: string): Promise<MediaRecord> {
    const data = /^data:(image\/(?:png|jpeg|webp|avif|gif));base64,([A-Za-z0-9+/=]+)$/.exec(source)
    if (data && job.kind === 'image') {
      const bytes = Buffer.from(data[2], 'base64')
      if (!bytes.length || bytes.length > maxMediaBytes) throw Error('Image exceeds local archive limit.')
      const type = data[1], name = `${job.id}-${index}.${imageTypes[type]}`
      const temp = join(this.mediaDir, name + '.tmp')
      try { await writeFile(temp,bytes,{ mode:0o600 }); await rename(temp,join(this.mediaDir,name)) }
      catch (error) { await rm(temp,{force:true}); throw error }
      return { name, type, source }
    }
    if (!allowedRemote(source)) throw Error('Generated media host is not approved for local archiving.')
    const response = await fetch(source, { redirect:'error', signal: AbortSignal.timeout(120000) })
    if (!response.ok || !response.body) throw Error(`Could not archive generated media (${response.status}).`)
    const contentType = response.headers.get('content-type')?.split(';')[0].trim() ?? ''
    const format = job.model3d?.format ?? ''
    const extension = job.kind === '3d' ? format : job.kind === 'video' ? (contentType === 'video/webm' ? 'webm' : 'mp4') : imageTypes[contentType]
    const type = job.kind === '3d' ? formatTypes[format] : job.kind === 'video' ? (extension === 'webm' ? 'video/webm' : 'video/mp4') : contentType
    if (!extension || !type || Number(response.headers.get('content-length') ?? 0) > maxMediaBytes) { await response.body.cancel(); throw Error('Unsupported or oversized generated media.') }
    const name = `${job.id}-${index}.${extension}`, temp = join(this.mediaDir,name+'.tmp')
    let bytes = 0
    try {
      const limiter = new Transform({ transform(chunk, _encoding, callback) { bytes += chunk.length; callback(bytes > maxMediaBytes ? Error('Media exceeds local archive limit.') : null, chunk) } })
      await pipeline(Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream), limiter, createWriteStream(temp,{mode:0o600}))
      if (!bytes) throw Error('Empty media file.')
      await rename(temp,join(this.mediaDir,name))
      return {name,type,source}
    } catch (error) { await rm(temp,{force:true}); throw error }
  }
  close() { this.db.close() }
}

let library: LocalLibrary | undefined
const getLibrary = () => library ??= new LocalLibrary(process.env.HYPERFLOWER_LOCAL_LIBRARY_DIR || join(process.cwd(), '.hyperflower'))
const sendJson = (res: ServerResponse, status:number, body:unknown) => {
  res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store' }); res.end(JSON.stringify(body))
}
async function readLimited(req: IncomingMessage):Promise<unknown> {
  const chunks:Buffer[] = []; let bytes=0
  for await (const chunk of req) {
    const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk); bytes+=buffer.length
    if(bytes>maxRequestBytes)throw Error('Local save request is too large.')
    chunks.push(buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
export async function localLibraryMiddleware(req:IncomingMessage,res:ServerResponse,path:string,store?:LocalLibrary) {
  try {
    const db = store ?? getLibrary()
    if(path==='/api/local-library' && req.method==='GET') return sendJson(res,200,{jobs:db.list()})
    if(path==='/api/local-library' && req.method==='POST') {
      const saved=await db.save(await readLimited(req)); return sendJson(res,200,{job:saved})
    }
    const match=path.match(/^\/api\/local-library\/media\/([0-9a-f-]+)\/(\d+)$/i)
    if(!match||!isWorkflowId(match[1])||!['GET','HEAD'].includes(req.method??''))return sendJson(res,404,{error:'Not found'})
    const file=db.file(match[1],Number(match[2]))
    if(!file)return sendJson(res,404,{error:'Media not found'})
    const size=statSync(file.path).size
    const headers:Record<string,string|number>={'Content-Type':file.contentType,'Content-Length':size,'Accept-Ranges':'bytes','Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff'}
    const range=req.headers.range
    let start=0,end=size-1,status=200
    if(range){
      const m=/^bytes=(\d*)-(\d*)$/.exec(range)
      if(!m||(!m[1]&&!m[2])){res.writeHead(416,{'Content-Range':`bytes */${size}`}).end();return}
      start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
      end=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||start>=size){res.writeHead(416,{'Content-Range':`bytes */${size}`}).end();return}
      status=206;headers['Content-Length']=end-start+1;headers['Content-Range']=`bytes ${start}-${end}/${size}`
    }
    res.writeHead(status,headers)
    if(req.method==='HEAD')return res.end()
    await pipeline(createReadStream(file.path,{start,end}),res)
  } catch(error) {
    if(res.headersSent){res.destroy();return}
    sendJson(res,400,{error:error instanceof Error?error.message:'Local archive failed.'})
  }
}
