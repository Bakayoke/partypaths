import type { Socket } from 'socket.io'

/** Socket.io lifecycle events whose arguments are not client payloads. */
const RESERVED_EVENTS = new Set(['disconnect', 'disconnecting', 'error', 'newListener', 'removeListener'])

type Ack = (...args: unknown[]) => void

/**
 * Makes every client event handler on this socket crash-proof:
 * - the payload is never null/undefined (destructuring `({ code })` can't throw)
 * - `ack` is either a real function or undefined (a client sending `emit('x', {}, 5)`
 *   can no longer make `ack?.()` throw)
 * - sync throws and async rejections are logged and answered with an error ack
 *   instead of taking the whole process (and every room) down.
 *
 * Call it first thing in `io.on('connection')`, before registering handlers.
 */
export function hardenSocket(socket: Socket): Socket {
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
