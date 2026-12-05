import { randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Per-player secret used to prove identity on `rejoin`.
 *
 * Player ids are visible to everyone in the room (hostId, player lists), so they
 * must not double as credentials. The token lives on the room object (so it is
 * persisted with it) but is never part of the public room payload — it is only
 * returned to the player it belongs to, in the create/join/rejoin ack.
 */
export type SessionTokenHolder = { sessionTokens?: Record<string, string> }

export function issueSessionToken(room: SessionTokenHolder, playerId: string): string {
  const token = randomBytes(24).toString('base64url')
  room.sessionTokens = { ...(room.sessionTokens ?? {}), [playerId]: token }
  return token
}

/** The player's token, minting one if they don't have one yet. */
export function sessionTokenFor(room: SessionTokenHolder, playerId: string): string {
  return room.sessionTokens?.[playerId] ?? issueSessionToken(room, playerId)
}

/**
 * True if `token` proves the caller is `playerId`.
 *
 * Players with no token on record (rooms persisted before tokens existed) are
 * let through once; the caller then hands them a fresh token via
 * `sessionTokenFor`, after which the token is required.
 */
export function verifySessionToken(room: SessionTokenHolder, playerId: string, token: unknown): boolean {
  const expected = room.sessionTokens?.[playerId]
  if (!expected) return true
  if (typeof token !== 'string' || token.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(token), Buffer.from(expected))
}

export function dropSessionToken(room: SessionTokenHolder, playerId: string): void {
  if (!room.sessionTokens?.[playerId]) return
  const { [playerId]: _removed, ...rest } = room.sessionTokens
  room.sessionTokens = rest
}
