import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clearMatchCache, loadMatchCache, saveMatchCache } from '../offlineCache'
import {
  WicketNotifier,
  getWicketAlertsEnabled,
  requestWicketNotificationPermission,
  setWicketAlertsEnabled,
  type NotificationLike,
} from '../notifications'

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>()
  get length() { return this.map.size }
  clear() { this.map.clear() }
  getItem(key: string) { return this.map.get(key) ?? null }
  key(index: number) { return [...this.map.keys()][index] ?? null }
  removeItem(key: string) { this.map.delete(key) }
  setItem(key: string, value: string) { this.map.set(key, value) }
}

test('offline scorecard cache round-trips valid snapshots, rejects corrupt data and clears on reset', () => {
  const storage = new MemoryStorage()
  const ok = saveMatchCache('demo', {
    match: {
      id: 'demo',
      title: 'Northshore XI vs Riverside XI',
      status: 'live',
      isDemo: true,
      currentInnings: 1,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
      deliveryCount: 1,
      lastSequence: 1,
      teams: [{ id: 'a', name: 'Northshore XI' }, { id: 'b', name: 'Riverside XI' }],
    },
    scorecard: { matchId: 'demo', maxOvers: 5, currentInnings: 1, lastSequence: 1, innings: [] },
    balls: [],
    commentaryBySeq: {},
  }, storage)
  assert.equal(ok, true)

  const loaded = loadMatchCache('demo', storage)
  assert.ok(loaded)
  assert.equal(loaded.match.title, 'Northshore XI vs Riverside XI')
  assert.equal(loadMatchCache('other', storage), null)

  storage.setItem('krikbuzz-cache:v1:demo', '{bad-json')
  assert.equal(loadMatchCache('demo', storage), null)

  storage.setItem('krikbuzz-cache:v1:demo', JSON.stringify({ match: { id: 'wrong' }, scorecard: { matchId: 'demo', innings: [] }, balls: [], savedAt: '2026-12-27T00:00:00.000Z' }))
  assert.equal(loadMatchCache('demo', storage), null)

  clearMatchCache('demo', storage)
  assert.equal(storage.length, 0)
})

test('wicket notifier requests permission only on gesture, deduplicates across replays and clears on reset', async () => {
  const storage = new MemoryStorage()
  const shown: Array<{ title: string; body?: string; tag?: string }> = []
  let permission: NotificationPermission = 'default'

  const FakeNotification = class {
    static get permission() { return permission }
    static async requestPermission() {
      permission = 'granted'
      return permission
    }
    constructor(title: string, options?: NotificationOptions) {
      shown.push({ title, body: options?.body, tag: options?.tag })
    }
  } as unknown as NotificationLike

  const notifier = new WicketNotifier(() => FakeNotification, () => getWicketAlertsEnabled(storage))
  assert.equal(notifier.notify({ generation: 1, seq: 5, title: 'WICKET', body: 'Bowled' }), false)
  assert.equal(shown.length, 0)

  const result = await requestWicketNotificationPermission(FakeNotification, storage)
  assert.equal(result, 'granted')
  assert.equal(getWicketAlertsEnabled(storage), true)

  assert.equal(notifier.notify({ generation: 1, seq: 8, title: 'WICKET · 1.2.2', body: 'Caught' }), true)
  // Duplicate replay must not notify again
  assert.equal(notifier.notify({ generation: 1, seq: 8, title: 'WICKET · 1.2.2', body: 'Caught' }), false)
  assert.equal(shown.length, 1)

  // Reset allows seq 8 in generation 2
  notifier.clearForReset()
  assert.equal(notifier.notify({ generation: 2, seq: 8, title: 'WICKET · 1.2.2', body: 'LBW' }), true)
  assert.equal(shown.length, 2)

  // Respects user mute preference
  setWicketAlertsEnabled(false, storage)
  assert.equal(notifier.notify({ generation: 2, seq: 9, title: 'WICKET · 1.2.3', body: 'Bowled' }), false)
  assert.equal(shown.length, 2)
})
