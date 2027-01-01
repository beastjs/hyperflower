import { describe, expect, test } from 'bun:test'
import { colorMoodPrompt, extractColorMood } from './color-mood'
const pixels = (...colors: number[][]) => colors.flat()
describe('local color mood', () => {
  test('ranks coverage and ignores transparent pixels', () => {
    const m = extractColorMood(pixels([255,0,0,255],[255,0,0,255],[0,0,255,255],[0,255,0,0]),4,1)
    expect(m.colors).toEqual([{hex:'#FF0000',coverage:66.7},{hex:'#0000FF',coverage:33.3}])
    expect(m.transitions[0]).toMatchObject({kind:'contrasting edge'})
  })
  test('nearby gradient gives soft rather than hard transitions', () => {
    const rgb = Array.from({length:32},(_,i)=>[i*8,i*8,i*8,255])
    const mood = extractColorMood(pixels(...rgb),32,1)
    expect(mood.colors.length).toBe(8)
    expect(mood.transitions.every(t=>t.kind==='soft blend')).toBe(true)
  })
  test('solid image and absent mood', () => {
    const m = extractColorMood(pixels([29,44,66,255],[29,44,66,255]),2,1)
    expect(m.colors).toEqual([{hex:'#1D2C42',coverage:100}])
    expect(m.transitions).toEqual([])
    expect(colorMoodPrompt('shoe')).toBe('shoe')
    expect(colorMoodPrompt('shoe',m)).toContain('#1D2C42 (100% coverage)')
    expect(colorMoodPrompt('',m)).toBe('')
  })
  test('invalid and all-transparent image rejected', () => {
    expect(()=>extractColorMood([0],1,1)).toThrow()
    expect(()=>extractColorMood([0,0,0,0],1,1)).toThrow()
  })
})

test('eight real colors available for animation, only ranked five and their transitions enter the prompt', () => {
  const rgb = [[255,0,0],[0,255,0],[0,0,255],[255,255,0],[255,0,255],[0,255,255],[255,255,255],[0,0,0]]
  const rows = rgb.flatMap((c,i) => Array.from({length: 8-i}, () => [...c,255]))
  const mood = extractColorMood(pixels(...rows),rows.length,1)
  expect(mood.colors).toHaveLength(8)
  const prompt = colorMoodPrompt('shoe',mood)
  for (const color of mood.colors.slice(0,5)) expect(prompt).toContain(color.hex)
  for (const color of mood.colors.slice(5)) expect(prompt).not.toContain(color.hex)
})
