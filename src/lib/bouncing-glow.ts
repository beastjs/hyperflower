/** Reflect travel at the two walls without losing distance on impact. */
export function bounceAxis(position: number, velocity: number, dt: number, low: number, high: number) {
  if (high <= low) return { position: (low + high) / 2, velocity, collided: false }
  const distance = high - low
  const next = position + velocity * dt
  const phase = ((next - low) % (distance * 2) + distance * 2) % (distance * 2)
  const reflected = phase > distance
  const result = reflected ? high - (phase - distance) : low + phase
  const direction = phase === 0 ? Math.abs(velocity) : phase === distance ? -Math.abs(velocity) : reflected ? -velocity : velocity
  return { position: result, velocity: direction, collided: direction !== velocity }
}


const RESTITUTION = { left: [0.55, 1.85], right: [0.45, 1.60], top: [0.60, 1.90], bottom: [0.50, 2.00] } as const
type Wall = keyof typeof RESTITUTION

/** Keep the animation lively but bounded even after many energetic impacts. */
export function reboundVelocity(velocity: number, wall: Wall, random = Math.random()): number {
  const [low, high] = RESTITUTION[wall]
  const speed = Math.abs(velocity)
  // Sample inside the feasible range rather than repeatedly clamping different
  // impacts to the same minimum or maximum speed.
  const min = Math.max(35, Math.min(153.6, speed * low))
  const max = Math.max(min, Math.min(153.6, speed * high))
  return Math.sign(velocity) * (min + (max - min) * Math.max(0, Math.min(1, random)))
}

/** Split with a small symmetric angular divergence, never back through the wall. */
export function splitRebound(vx: number, vy: number, hitX: boolean, hitY: boolean) {
  const angle = Math.PI / 24
  const rotate = (turn: number) => {
    let x = vx * Math.cos(turn) - vy * Math.sin(turn)
    let y = vx * Math.sin(turn) + vy * Math.cos(turn)
    if (hitX) x = Math.sign(vx) * Math.max(12, Math.abs(x))
    if (hitY) y = Math.sign(vy) * Math.max(12, Math.abs(y))
    return { vx: x, vy: y }
  }
  return { parent: rotate(-angle), child: rotate(angle) }
}

/** Scale the wall's fluid impulse using the actual outgoing speed. */
export function glowImpactStrength(vx: number, vy: number): number {
  return Math.max(0.35, Math.min(2.1, Math.hypot(vx, vy) / 120))
}

/** Preserve heading while temporarily setting the magnitude of travel. */
export function withBounceSpeed(vx: number, vy: number, speed: number) {
  const current = Math.hypot(vx, vy)
  return current > 0 ? { vx: vx * speed / current, vy: vy * speed / current } : { vx: speed, vy: 0 }
}

/** Ease only a pending speed change; reflecting the heading remains instantaneous. */
export function easeBounceSpeed(vx: number, vy: number, pending: number, dt: number) {
  const step = pending * (1 - Math.exp(-Math.max(0, dt) / 0.14))
  const speed = Math.hypot(vx, vy)
  const remaining = pending - step
  return { ...withBounceSpeed(vx, vy, Math.max(20, speed + step)), pending: Math.abs(remaining) < 0.1 ? 0 : remaining }
}

/** Round off the visual reversal, with zero normal speed at the wall and
 * a continuous transition to ordinary travel outside the cushion. */
export function softenedWallPosition(position: number, low: number, high: number) {
  const span = high - low
  if (span <= 0) return (low + high) / 2
  const cushion = Math.min(26, span / 4)
  const distance = Math.max(0, Math.min(position - low, high - position))
  if (distance >= cushion) return position
  const t = distance / cushion
  const rounded = cushion * t * t * (2 - t)
  return position < (low + high) / 2 ? low + rounded : high - rounded
}

/** Normalized spawn inside the frame; each coordinate is sampled independently. */
export function randomGlowSpawn(random = Math.random) {
  return { x: 0.15 + random() * 0.7, y: 0.15 + random() * 0.7 }
}

type GlowPoint = { x: number; y: number; vx: number; vy: number; color: string; flybyBoost?: number }

/** Approach-only steering, with a temporary proximity speed bonus on both legs of a flyby. */
export function proximityDeflections(balls: readonly GlowPoint[], dt: number, radius: number) {
  const forces = balls.map(() => ({ x: 0, y: 0, boost: 0 }))
  for (let i = 0; i < balls.length; i++) {
    for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i], b = balls[j]
      const dx = a.x - b.x, dy = a.y - b.y, distance = Math.hypot(dx, dy)
      if (distance < 0.01 || distance >= radius) continue
      const falloff = 1 - distance / radius
      const dvx = a.vx - b.vx, dvy = a.vy - b.vy
      const closing = dx * dvx + dy * dvy
      const proximity = falloff * falloff * (3 - 2 * falloff)
      // Speed depends on distance on both approach and departure. Never stack boosts.
      const speedGain = 193.75 * proximity
      forces[i].boost = Math.max(forces[i].boost, speedGain)
      forces[j].boost = Math.max(forces[j].boost, speedGain)
      // Preserve the acquired heading on departure.
      if (closing > 0) continue
      const force = -675 * proximity * Math.min(1, distance / 24)
      let x = dx / distance * force, y = dy / distance * force
      // Predict a glancing close pass and gently steer around it instead of
      // forcing an actual contact. A wider pass still feels the attraction.
      const relativeSpeedSquared = dvx * dvx + dvy * dvy
      if (closing < 0 && relativeSpeedSquared > 1) {
        const timeToClosest = -closing / relativeSpeedSquared
        const missX = dx + dvx * timeToClosest, missY = dy + dvy * timeToClosest
        const miss = Math.hypot(missX, missY)
        const safe = 22
        if (timeToClosest < 0.3 && miss < safe) {
          const weight = (1 - miss / safe) * (1 - timeToClosest / 0.3)
          const normalX = miss > 0.01 ? missX / miss : -dvy / Math.sqrt(relativeSpeedSquared)
          const normalY = miss > 0.01 ? missY / miss : dvx / Math.sqrt(relativeSpeedSquared)
          x += normalX * 1037.5 * weight
          y += normalY * 1037.5 * weight
        }
      }
      forces[i].x += x; forces[i].y += y
      forces[j].x -= x; forces[j].y -= y
    }
  }
  return balls.map((ball, i) => {
    const force = forces[i]
    const magnitude = Math.hypot(force.x, force.y)
    const scale = magnitude > 812.5 ? 812.5 / magnitude : 1
    const previousBoost = ball.flybyBoost ?? 0
    const base = Math.max(0, Math.hypot(ball.vx, ball.vy) - previousBoost)
    const targetBoost = Math.min(force.boost, Math.max(0, 380 - base))
    const eased = targetBoost + (previousBoost - targetBoost) * Math.exp(-Math.max(0, dt) / 0.10)
    const flybyBoost = eased < 0.01 ? 0 : eased
    if (!magnitude && previousBoost === flybyBoost) return { vx: ball.vx, vy: ball.vy, flybyBoost }
    return { ...withBounceSpeed(ball.vx + force.x * dt * scale, ball.vy + force.y * dt * scale, base + flybyBoost), flybyBoost }
  })
}

const defaultBallColors = ["#419cff", "#ff73c6", "#7bf1a8", "#ffd16d", "#b6a3ff", "#4ee5ec", "#ff9d71", "#f6fc83"]
/** Preserve the eight-ball limit; cycle the job's ranked mood swatches when present. */
export function loadingBallColors(palette?: readonly string[]): string[] {
  const colors = (palette ?? []).filter(color => /^#[0-9a-f]{6}$/i.test(color))
  return colors.length ? Array.from({ length: 8 }, (_, index) => colors[index % colors.length]) : [...defaultBallColors]
}
