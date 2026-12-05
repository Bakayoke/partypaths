/**
 * Keeps the per-player secret the server hands out on create/join/rejoin and
 * attaches it to any payload that identifies a player by code + playerId
 * (rejoin, and events that can re-bind a socket). The player id alone is
 * visible to everyone in the room, so it is not enough to reconnect.
 */
const KEY = 'session-tokens'
const MAX_ENTRIES = 20

type Store = Record<string, { token: string; at: number }>

function read(): Store {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as Store) : {}
  } catch {
    return {}
  }
}

function write(store: Store) {
  try {
    const entries = Object.entries(store)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_ENTRIES)
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    /* storage unavailable – token lives for this page only */
  }
}

const memory: Store = {}

function keyOf(code: string, playerId: string) {
  return `${code.trim().toUpperCase()}:${playerId}`
}

export function rememberSessionToken(code: string, playerId: string, token: string) {
  const entry = { token, at: Date.now() }
  memory[keyOf(code, playerId)] = entry
  const store = read()
  store[keyOf(code, playerId)] = entry
  write(store)
}

export function getSessionToken(code: string, playerId: string): string | undefined {
  const k = keyOf(code, playerId)
  return memory[k]?.token ?? read()[k]?.token
}

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/** Adds `sessionToken` to payloads that carry a room code and player id. */
export function withSessionToken<T>(data: T): T {
  if (!isRec(data) || data.sessionToken) return data
  const code = str(data.roomCode) ?? str(data.code)
  const playerId = str(data.playerId)
  if (!code || !playerId) return data
  const sessionToken = getSessionToken(code, playerId)
  return sessionToken ? ({ ...data, sessionToken } as T) : data
}

/** Stores the token from a create/join/rejoin response, if present. */
export function captureSessionToken(res: unknown, sent?: unknown) {
  if (!isRec(res)) return
  const token = str(res.sessionToken)
  const playerId = str(res.playerId)
  if (!token || !playerId) return
  const room = isRec(res.room) ? res.room : undefined
  const code =
    str(room?.code) ?? str(res.code) ?? str(res.roomCode) ?? (isRec(sent) ? str(sent.code) : undefined)
  if (code) rememberSessionToken(code, playerId, token)
}
