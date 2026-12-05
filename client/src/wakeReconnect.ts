import type { Socket } from 'socket.io-client'

/**
 * Phones kill sockets when the screen locks or the app is backgrounded, and
 * socket.io's own retry may then be sitting in a multi-second backoff. When the
 * page becomes visible again or the network comes back:
 * - if the socket is down, reconnect right away (skipping the backoff);
 * - if it is up, re-bind the session in case the server dropped our binding.
 */
let installed = false

export function installWakeReconnect(socket: Socket, rebind: () => unknown) {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return
  installed = true

  let lastWake = 0
  const wake = () => {
    if (document.visibilityState === 'hidden') return
    const now = Date.now()
    if (now - lastWake < 1500) return
    lastWake = now

    if (socket.connected) {
      void Promise.resolve()
        .then(rebind)
        .catch(() => {})
      return
    }
    // Drop any pending backoff and dial now; the existing 'connect' handler rebinds.
    socket.disconnect()
    socket.connect()
  }

  document.addEventListener('visibilitychange', wake)
  window.addEventListener('pageshow', wake)
  window.addEventListener('online', wake)
  window.addEventListener('focus', wake)
}
