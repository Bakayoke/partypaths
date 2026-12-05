import type { Socket } from 'socket.io'

/** Socket.io lifecycle events whose arguments are not client payloads. */
const RESERVED_EVENTS = new Set(['disconnect', 'disconnecting', 'error', 'newListener', 'removeListener'])

type Ack = (...args: unknown[]) => void

/** Per-socket flood limit: steady 30 events/s, bursts up to 60 (tap games stay fine). */
const EVENT_RATE_PER_SEC = 30
const EVENT_BURST = 60
/** Room creation: per client IP, and for the whole server, per minute. */
const CREATE_PER_IP_PER_MIN = 10
const CREATE_GLOBAL_PER_MIN = 200
const CREATE_EVENTS = new Set(['create', 'createRoom'])

const createHits = new Map<string, number[]>()
let globalCreates: number[] = []

function clientIp(socket: Socket): string {
  const fwd = socket.handshake?.headers?.['x-forwarded-for']
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim()
  return first || socket.handshake?.address || 'unknown'
}

/** Sliding one-minute window; returns false when over the limit. */
export function allowCreate(ip: string, now = Date.now()): boolean {
  const cutoff = now - 60_000
  globalCreates = globalCreates.filter((t) => t > cutoff)
  const mine = (createHits.get(ip) ?? []).filter((t) => t > cutoff)
  if (mine.length >= CREATE_PER_IP_PER_MIN || globalCreates.length >= CREATE_GLOBAL_PER_MIN) {
    createHits.set(ip, mine)
    return false
  }
  mine.push(now)
  createHits.set(ip, mine)
  globalCreates.push(now)
  if (createHits.size > 10_000) {
    for (const [k, v] of createHits) if (!v.some((t) => t > cutoff)) createHits.delete(k)
  }
  return true
}

/**
 * Makes every client event handler on this socket crash-proof:
 * - the payload is never null/undefined (destructuring `({ code })` can't throw)
 * - `ack` is either a real function or undefined (a client sending `emit('x', {}, 5)`
 *   can no longer make `ack?.()` throw)
 * - sync throws and async rejections are logged and answered with an error ack
 *   instead of taking the whole process (and every room) down.
 *
 * - floods are dropped (per-socket token bucket) and room creation is rate-limited
 *   per IP and server-wide, which also caps how fast rooms can pile up.
 *
 * Call it first thing in `io.on('connection')`, before registering handlers.
 */
export function hardenSocket(socket: Socket): Socket {
  let tokens = EVENT_BURST
  let lastRefill = Date.now()
  const takeToken = () => {
    const now = Date.now()
    tokens = Math.min(EVENT_BURST, tokens + ((now - lastRefill) / 1000) * EVENT_RATE_PER_SEC)
    lastRefill = now
    if (tokens < 1) return false
    tokens -= 1
    return true
  }

  const originalOn = socket.on.bind(socket) as (event: string, listener: (...args: unknown[]) => void) => Socket

  const guardedOn = (event: string, handler: (...args: unknown[]) => unknown): Socket => {
    if (RESERVED_EVENTS.has(event)) return originalOn(event, handler)

    return originalOn(event, (...args: unknown[]) => {
      const last = args[args.length - 1]
      const rawAck = typeof last === 'function' ? (args.pop() as Ack) : undefined
      const payload = args[0] ?? {}

      let acked = false
      const ack: Ack | undefined = rawAck
        ? (...res: unknown[]) => {
            if (acked) return
            acked = true
            try {
              rawAck(...res)
            } catch (err) {
              console.error(`[socket:${event}] ack failed`, err)
            }
          }
        : undefined

      if (!takeToken()) {
        ack?.({ ok: false, error: 'För många händelser – sakta ner lite.' })
        return
      }
      if (CREATE_EVENTS.has(event) && !allowCreate(clientIp(socket))) {
        ack?.({ ok: false, error: 'För många nya rum – vänta en minut och försök igen.' })
        return
      }

      const fail = (err: unknown) => {
        console.error(`[socket:${event}] handler failed`, err)
        ack?.({ ok: false, error: 'Serverfel – försök igen' })
      }

      try {
        const result = handler(payload, ack)
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          ;(result as Promise<unknown>).catch(fail)
        }
      } catch (err) {
        fail(err)
      }
    })
  }

  ;(socket as unknown as { on: typeof guardedOn }).on = guardedOn
  return socket
}

/**
 * Last line of defence: log instead of exiting, so one bad code path can't wipe
 * every in-memory room. Call once at startup.
 */
export function installProcessGuards(): void {
  process.on('uncaughtException', (err) => {
    console.error('[process] uncaughtException', err)
  })
  process.on('unhandledRejection', (reason) => {
    console.error('[process] unhandledRejection', reason)
  })
}
