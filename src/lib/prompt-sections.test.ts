import { expect, test } from 'bun:test'
import { parsePromptSections, compilePromptSections } from './prompt-sections'

test('compiles independent art-direction fields in a stable order', () => {
  const sections = parsePromptSections(JSON.stringify({ lighting: 'Soft cyan rim light', scale: 'Oversized', subject: 'Futuristic cube', background: 'Matte charcoal studio' }))
  expect(sections).toEqual({ subject: 'Futuristic cube', background: 'Matte charcoal studio', scale: 'Oversized', lighting: 'Soft cyan rim light' })
  expect(compilePromptSections(sections!)).toBe('Futuristic cube. Matte charcoal studio. Oversized. Soft cyan rim light')
  expect(compilePromptSections({lighting: sections!.lighting})).toBe('Soft cyan rim light')
})

test('rejects empty, malformed and incorrectly typed output', () => {
  for (const value of ['{}', 'just a paragraph', '{"subject":42}', '{"style":"   "}', '{"unknown":"value"}']) {
    expect(parsePromptSections(value)).toBeUndefined()
  }
})
