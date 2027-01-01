/** Local, deterministic color analysis. Input photographs never leave the browser. */
export type MoodColor = { hex: string; coverage: number }
export type MoodTransition = { from: string; to: string; kind: 'soft blend' | 'contrasting edge'; share: number }
export type ColorMood = { colors: MoodColor[]; transitions: MoodTransition[] }

type Vec3 = readonly [number, number, number]
type Sample = { rgb: Vec3; lab: Vec3; weight: number }

const linear = (n: number) => {
  const s = n / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
function oklab([r, g, b]: Vec3): Vec3 {
  const R = linear(r), G = linear(g), B = linear(b)
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
const distance = (a: Vec3, b: Vec3) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
const hex = (rgb: Vec3) => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()
const nearest = (lab: Vec3, centers: Vec3[]) => {
  let best = 0, d = Infinity
  for (let i = 0; i < centers.length; i++) {
    const next = distance(lab, centers[i])
    if (next < d) { best = i; d = next }
  }
  return best
}

/** Works with a bounded, downsampled RGBA raster; transparent pixels contribute no color. */
export function extractColorMood(rgba: ArrayLike<number>, width: number, height: number): ColorMood {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 65536 || rgba.length !== width * height * 4)
    throw new Error('Invalid mood image pixels.')
  const bins = new Map<number, Sample>()
  const pixels: (Sample | undefined)[] = []
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3]
    if (a < 32) { pixels.push(undefined); continue }
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
    const weight = a / 255
    const rgb: Vec3 = [r, g, b]
    const sample: Sample = { rgb, lab: oklab(rgb), weight }
    pixels.push(sample)
    const previous = bins.get(key)
    if (previous) {
      const w = previous.weight + weight
      const mean: Vec3 = [(previous.rgb[0] * previous.weight + r * weight) / w, (previous.rgb[1] * previous.weight + g * weight) / w, (previous.rgb[2] * previous.weight + b * weight) / w]
      bins.set(key, { rgb: mean, lab: oklab(mean), weight: w })
    } else bins.set(key, sample)
  }
  const samples = [...bins.values()].sort((a, b) => b.weight - a.weight)
  if (!samples.length) throw new Error('This image has no visible colors.')
  const centers: Vec3[] = [samples[0].lab]
  while (centers.length < Math.min(8, samples.length)) {
    let best: Sample | undefined, score = 0
    for (const sample of samples) {
      const d = Math.min(...centers.map(center => distance(sample.lab, center)))
      if (d < 0.0025) continue // avoid splitting virtually identical colors
      const value = d * Math.sqrt(sample.weight)
      if (value > score) { score = value; best = sample }
    }
    if (!best) break
    centers.push(best.lab)
  }
  for (let step = 0; step < 10; step++) {
    const accum = centers.map(() => ({ v: [0, 0, 0], w: 0 }))
    for (const s of samples) {
      const item = accum[nearest(s.lab, centers)]
      item.w += s.weight
      for (let k = 0; k < 3; k++) item.v[k] += s.lab[k] * s.weight
    }
    for (let j = 0; j < centers.length; j++) if (accum[j].w) {
      const { v, w } = accum[j]
      centers[j] = [v[0] / w, v[1] / w, v[2] / w]
    }
  }
  const assigned = pixels.map(s => s ? nearest(s.lab, centers) : -1)
  const sums = centers.map(() => ({ r: 0, g: 0, b: 0, w: 0 }))
  let total = 0
  for (let i = 0; i < pixels.length; i++) {
    const s = pixels[i]
    if (!s) continue
    const item = sums[assigned[i]]
    item.r += s.rgb[0] * s.weight; item.g += s.rgb[1] * s.weight; item.b += s.rgb[2] * s.weight; item.w += s.weight
    total += s.weight
  }
  const swatches = sums.map((s, i) => ({ id: i, hex: s.w ? hex([s.r / s.w, s.g / s.w, s.b / s.w]) : '#000000', coverage: s.w * 100 / total }))
  const ranked = swatches.filter(s => s.coverage > 0).sort((a, b) => b.coverage - a.coverage)
  const edges = new Map<string, { from: number; to: number; weight: number; soft: number }>()
  let edgeTotal = 0
  const edge = (i: number, j: number) => {
    const a = pixels[i], b = pixels[j], ia = assigned[i], ib = assigned[j]
    if (!a || !b || ia === ib) return
    const from = Math.min(ia, ib), to = Math.max(ia, ib), key = from + ':' + to
    const w = Math.min(a.weight, b.weight)
    const e = edges.get(key) ?? { from, to, weight: 0, soft: 0 }
    e.weight += w
    if (distance(a.lab, b.lab) < 0.0064 || Math.max(...a.rgb.map((v, k) => Math.abs(v - b.rgb[k]))) <= 20) e.soft += w
    edgeTotal += w
    edges.set(key, e)
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x
    if (x + 1 < width) edge(i, i + 1)
    if (y + 1 < height) edge(i, i + width)
  }
  const topIds = new Set(ranked.slice(0, 5).map(color => color.id))
  return {
    colors: ranked.map(({ hex, coverage }) => ({ hex, coverage: Math.round(coverage * 10) / 10 })),
    transitions: [...edges.values()].filter(edge => topIds.has(edge.from) && topIds.has(edge.to)).sort((a, b) => b.weight - a.weight).slice(0, 4).map(e => ({
      from: swatches[e.from].hex, to: swatches[e.to].hex,
      kind: e.soft / e.weight >= 0.5 ? 'soft blend' : 'contrasting edge',
      share: Math.round(e.weight * 100 / edgeTotal)
    }))
  }
}

export async function analyzeColorMood(file: File): Promise<{ mood: ColorMood; preview: string }> {
  if (!file.type.startsWith('image/') || file.size > 30 * 1024 * 1024) throw new Error('Choose an image smaller than 30 MB.')
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 128 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Image analysis is unavailable.')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return { mood: extractColorMood(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height), preview: canvas.toDataURL('image/png') }
  } finally { bitmap.close() }
}

/** No file name, URL, pixels or identifying metadata is serialized. */
export function colorMoodPrompt(prompt: string, mood?: ColorMood): string {
  if (!mood?.colors.length || !prompt.trim()) return prompt
  const top = mood.colors.slice(0, 5)
  const allowed = new Set(top.map(color => color.hex))
  const colors = top.map((c, i) => `${i === 0 ? 'dominant ' : ''}${c.hex} (${c.coverage}% coverage)`).join(', ')
  const transitions = mood.transitions.filter(t => allowed.has(t.from) && allowed.has(t.to)).map(t => `${t.from} ↔ ${t.to}: ${t.kind}`).join('; ')
  return `${prompt}\n\nColor mood guidance only (locally measured reference palette, not an image reference or subject): ${colors}.${transitions ? ' Observed adjacent color transitions: ' + transitions + '.' : ''} Match the palette, relative emphasis, and color relationships where consistent with the explicit creative request; do not copy objects from a reference or mention the palette analysis process.`
}
