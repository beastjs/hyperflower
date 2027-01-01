import { Schema, Option } from 'effect'

const section = Schema.optionalKey(Schema.String.check(Schema.isBetweenLength(1, 3000)))
export const PromptSections = Schema.Struct({
  subject: section, background: section, scale: section, composition: section,
  style: section, lighting: section, materials: section, palette: section,
  motion: section, constraints: section
})
export type PromptSections = typeof PromptSections.Type
export const promptSectionLabels: Record<keyof PromptSections, string> = {
  subject: 'Subject', background: 'Background', scale: 'Size / scale', composition: 'Composition',
  style: 'Style', lighting: 'Lighting', materials: 'Materials', palette: 'Color palette',
  motion: 'Motion / camera', constraints: 'Constraints'
}
export const promptSectionKeys = Object.keys(promptSectionLabels) as (keyof PromptSections)[]
export const compilePromptSections = (sections: PromptSections) =>
  promptSectionKeys.map(key => sections[key]?.trim()).filter(Boolean).join('. ')

export function parsePromptSections(content: string): PromptSections | undefined {
  try {
    const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(PromptSections)(JSON.parse(content)))
    if (!parsed) return
    const prompt = compilePromptSections(parsed)
    if (prompt && prompt.length <= 12000) return parsed
  } catch { /* Malformed response is handled by the existing operational fallback. */ }
}
