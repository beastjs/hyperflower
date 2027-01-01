import { expect, test } from 'bun:test'
import { bounceAxis, reboundVelocity, splitRebound, glowImpactStrength, withBounceSpeed, randomGlowSpawn, proximityDeflections, easeBounceSpeed, softenedWallPosition, loadingBallColors } from './bouncing-glow'

test('reflects at both walls and preserves overshoot and speed', () => {
  expect(bounceAxis(90, 20, 1, 0, 100)).toEqual({ position: 90, velocity: -20, collided: true })
  expect(bounceAxis(10, -20, 1, 0, 100)).toEqual({ position: 10, velocity: 20, collided: true })
  expect(bounceAxis(50, 250, 1, 0, 100)).toEqual({ position: 100, velocity: -250, collided: true })
  expect(bounceAxis(25, 20, 1, 0, 100)).toEqual({ position: 45, velocity: 20, collided: false })
})

test('every wall can slow or accelerate an impact with different bounded ranges', () => {
  for (const wall of ['left', 'right', 'top', 'bottom'] as const) {
    expect(reboundVelocity(100, wall, 0)).toBeLessThan(100)
    expect(reboundVelocity(100, wall, 1)).toBeGreaterThan(100)
    expect(reboundVelocity(-100, wall, 0)).toBeLessThan(0)
  }
  expect(reboundVelocity(100, 'left', 1)).toBe(153.6)
  expect(reboundVelocity(100, 'right', 1)).toBe(153.6)
  expect(reboundVelocity(100, 'top', 1)).toBe(153.6)
  expect(reboundVelocity(100, 'bottom', 1)).toBe(153.6)
  expect(reboundVelocity(180, 'left', 1)).toBe(153.6)
  expect(reboundVelocity(-20, 'right', 0)).toBe(-35)
  expect(reboundVelocity(240, 'left', 0.5)).toBeLessThan(240)
})

test('splits two distinct shallow paths pointing away from the wall', () => {
  const { parent, child } = splitRebound(100, 30, true, false)
  expect(parent.vx).toBeGreaterThan(0)
  expect(child.vx).toBeGreaterThan(0)
  const separation = Math.abs(Math.atan2(parent.vy, parent.vx) - Math.atan2(child.vy, child.vx))
  expect(separation).toBeCloseTo(Math.PI / 12)
  const corner = splitRebound(-100, -2, true, true)
  expect(corner.parent.vx).toBeLessThan(0)
  expect(corner.child.vx).toBeLessThan(0)
  expect(corner.parent.vy).toBeLessThan(0)
  expect(corner.child.vy).toBeLessThan(0)
})

test('fluid burst strength follows the outgoing speed and remains bounded', () => {
  expect(glowImpactStrength(36, 0)).toBe(0.35)
  expect(glowImpactStrength(120, 0)).toBe(1)
  expect(glowImpactStrength(180, 0)).toBe(1.5)
  expect(glowImpactStrength(240, 240)).toBe(2.1)
})

test('temporary speed boost preserves the rebound heading', () => {
  const boosted = withBounceSpeed(-95, 73, 380)
  expect(Math.hypot(boosted.vx, boosted.vy)).toBeCloseTo(380)
  expect(boosted.vx).toBeLessThan(0)
  expect(boosted.vy).toBeGreaterThan(0)
  expect(boosted.vy / boosted.vx).toBeCloseTo(73 / -95)
})

test('spawn coordinates are independently sampled away from the walls', () => {
  const values = [0, 1, 0.8, 0.2]
  const random = () => values.shift()!
  const a = randomGlowSpawn(random), b = randomGlowSpawn(random)
  expect(a.x).toBeCloseTo(0.15)
  expect(a.y).toBeCloseTo(0.85)
  expect(b.x).toBeCloseTo(0.71)
  expect(b.y).toBeCloseTo(0.29)
})

test('parallel nearby balls steer together and gain equal proximity speed', () => {
  const a = { x: 0, y: 0, vx: 0, vy: 120, color: 'blue' }
  const b = { x: 20, y: 0, vx: 0, vy: 120, color: 'pink' }
  const [left, right] = proximityDeflections([a, b], 0.1, 80)
  expect(left.vx).toBeGreaterThan(0)
  expect(right.vx).toBeLessThan(0)
  expect(left.vx).toBeCloseTo(-right.vx)
  expect(Math.hypot(left.vx, left.vy)).toBeGreaterThan(120)
  expect(Math.hypot(right.vx, right.vy)).toBeCloseTo(Math.hypot(left.vx, left.vy))
  expect(proximityDeflections([a, { ...b, color: 'blue' }], 0.1, 80)[0]).toEqual(left)
  expect(proximityDeflections([a, { ...b, x: 100 }], 0.1, 80)[0]).toEqual({ vx: 0, vy: 120, flybyBoost: 0 })
})

test('a glancing flyby curves but avoids an exact head-on contact', () => {
  const balls = [
    { x: -60, y: -10, vx: 100, vy: 0, color: 'blue' },
    { x: 60, y: 10, vx: -100, vy: 0, color: 'pink' }
  ]
  let minDistance = Infinity, maxVertical = 0, maxSpeed = 0
  const dt = 1 / 120
  for (let step = 0; step < 360; step++) {
    const next = proximityDeflections(balls, dt, 140)
    balls.forEach((ball, i) => {
      Object.assign(ball, next[i])
      ball.x += ball.vx * dt; ball.y += ball.vy * dt
    })
    maxVertical = Math.max(maxVertical, Math.abs(balls[0].vy))
    maxSpeed = Math.max(maxSpeed, Math.hypot(balls[0].vx, balls[0].vy))
    minDistance = Math.min(minDistance, Math.hypot(balls[0].x - balls[1].x, balls[0].y - balls[1].y))
  }
  expect(maxVertical).toBeGreaterThan(5)
  expect(minDistance).toBeGreaterThan(6)
  expect(maxSpeed).toBeGreaterThan(100)
  expect(Math.hypot(balls[0].vx, balls[0].vy)).toBeCloseTo(100, 1)
  expect(Math.abs(balls[0].vy)).toBeGreaterThan(5)
})


test('closer approaching balls accelerate more, and departing balls keep their acquired heading', () => {
  const a = { x: 0, y: 0, vx: 120, vy: 0, color: 'blue' }
  const near = { x: 25, y: 8, vx: -120, vy: 0, color: 'pink' }
  const far = { ...near, x: 110 }
  const fast = proximityDeflections([a, near], 0.1, 140)[0]
  const slow = proximityDeflections([a, far], 0.1, 140)[0]
  expect(Math.hypot(fast.vx,fast.vy)).toBeGreaterThan(Math.hypot(slow.vx,slow.vy))
  const departing = { ...a, ...fast, x: 40 }
  const past = { ...near, x: -5 }
  const leaving = proximityDeflections([departing,past], 0.1,140)[0]
  expect(Math.atan2(leaving.vy, leaving.vx)).toBeCloseTo(Math.atan2(fast.vy,fast.vx))
  const distant = proximityDeflections([{...departing, ...leaving, x: 200}, past], 2, 140)[0]
  expect(Math.hypot(distant.vx, distant.vy)).toBeCloseTo(120)
  expect(distant.flybyBoost).toBe(0)
})


test('impact speed easing retains heading and avoids an instantaneous speed jump', () => {
  const v = easeBounceSpeed(-120, 0, 120, 1 / 60)
  expect(v.vx).toBeLessThan(-120)
  expect(v.vx).toBeGreaterThan(-240)
  expect(v.vy).toBeCloseTo(0)
  expect(v.pending).toBeGreaterThan(0)
  const late = easeBounceSpeed(v.vx, v.vy, v.pending, 1.5)
  expect(late.vx).toBeCloseTo(-240, 0)
})

test('wall cushion decelerates the visible reversal without moving the wall', () => {
  expect(softenedWallPosition(0, 0, 100)).toBe(0)
  expect(softenedWallPosition(100, 0, 100)).toBe(100)
  expect(softenedWallPosition(25, 0, 100)).toBe(25)
  const near = softenedWallPosition(0.1, 0, 100)
  expect(near).toBeGreaterThan(0)
  expect(near).toBeLessThan(0.001)
  expect(100 - softenedWallPosition(99.9, 0, 100)).toBeCloseTo(near, 8)
})

test('uses the mood palette in ranked order and preserves the eight-ball count', () => {
  expect(loadingBallColors(['#112233','#AABBCC','#8899AA'])).toEqual(['#112233','#AABBCC','#8899AA','#112233','#AABBCC','#8899AA','#112233','#AABBCC'])
  expect(loadingBallColors([])).toEqual(loadingBallColors())
  expect(loadingBallColors()).toHaveLength(8)
})
