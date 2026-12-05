import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Socket } from 'socket.io'
import { allowCreate, hardenSocket } from './socketGuard.js'
import { issueSessionToken, sessionTokenFor, verifySessionToken } from './sessionTokens.js'

function fakeSocket() {
  const em = new EventEmitter()
  const socket = { on: em.on.bind(em), handshake: { headers: {}, address: '127.0.0.1' } } as unknown as Socket
  hardenSocket(socket)
  return { socket, fire: (event: string, ...args: unknown[]) => em.emit(event, ...args) }
}

test('hardenSocket: missing payload does not throw', () => {
  const { socket, fire } = fakeSocket()
  let got: unknown
  socket.on('join', ({ code }: { code?: string }) => {
    got = code
  })
  assert.doesNotThrow(() => fire('join'))
  assert.equal(got, undefined)
})

test('hardenSocket: non-function ack is dropped', () => {
  const { socket, fire } = fakeSocket()
  let ackType = ''
  socket.on('create', (_p: unknown, ack?: unknown) => {
    ackType = typeof ack
    ;(ack as ((x: unknown) => void) | undefined)?.({ ok: true })
  })
  assert.doesNotThrow(() => fire('create', { name: 'x' }, 5))
  assert.equal(ackType, 'undefined')
})

test('hardenSocket: sync throw is caught and acked as error', () => {
  const { socket, fire } = fakeSocket()
  const replies: unknown[] = []
  socket.on('boom', () => {
    throw new Error('kaboom')
  })
  assert.doesNotThrow(() => fire('boom', {}, (r: unknown) => replies.push(r)))
  assert.equal((replies[0] as { ok: boolean }).ok, false)
})

test('hardenSocket: async rejection is caught and acked once', async () => {
  const { socket, fire } = fakeSocket()
  const replies: unknown[] = []
  socket.on('boom', async (_p: unknown, ack?: (r: unknown) => void) => {
    ack?.({ ok: true })
    throw new Error('late')
  })
  fire('boom', {}, (r: unknown) => replies.push(r))
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(replies, [{ ok: true }])
})

test('hardenSocket: disconnect listeners keep their arguments', () => {
  const { socket, fire } = fakeSocket()
  let reason: unknown
  socket.on('disconnect', (r: unknown) => {
    reason = r
  })
  fire('disconnect', 'transport close')
  assert.equal(reason, 'transport close')
})

test('session tokens: correct token passes, wrong or missing fails', () => {
  const room: { sessionTokens?: Record<string, string> } = {}
  const token = issueSessionToken(room, 'p1')
  assert.equal(verifySessionToken(room, 'p1', token), true)
  assert.equal(verifySessionToken(room, 'p1', 'nope'), false)
  assert.equal(verifySessionToken(room, 'p1', undefined), false)
  assert.equal(verifySessionToken(room, 'p1', token.slice(0, -1) + 'x'), false)
})

test('session tokens: players without a token (pre-upgrade rooms) are let in once', () => {
  const room: { sessionTokens?: Record<string, string> } = {}
  assert.equal(verifySessionToken(room, 'legacy', undefined), true)
  const token = sessionTokenFor(room, 'legacy')
  assert.equal(sessionTokenFor(room, 'legacy'), token)
  assert.equal(verifySessionToken(room, 'legacy', undefined), false)
})

test('session tokens: survive JSON persistence', () => {
  const room: { sessionTokens?: Record<string, string> } = {}
  const token = issueSessionToken(room, 'p1')
  const restored = JSON.parse(JSON.stringify(room)) as typeof room
  assert.equal(verifySessionToken(restored, 'p1', token), true)
})

test('hardenSocket: floods are dropped with an error ack', () => {
  const { socket, fire } = fakeSocket()
  let handled = 0
  socket.on('reaction', () => {
    handled++
  })
  const replies: unknown[] = []
  for (let i = 0; i < 200; i++) fire('reaction', {}, (r: unknown) => replies.push(r))
  assert.ok(handled >= 60 && handled < 80, `handled ${handled}`)
  assert.ok(replies.length > 100)
})

test('allowCreate: 10 rooms per IP per minute, then blocked, then open again', () => {
  const t0 = 1_000_000
  for (let i = 0; i < 10; i++) assert.equal(allowCreate('9.9.9.9', t0 + i), true)
  assert.equal(allowCreate('9.9.9.9', t0 + 20), false)
  assert.equal(allowCreate('8.8.8.8', t0 + 21), true)
  assert.equal(allowCreate('9.9.9.9', t0 + 61_000), true)
})
