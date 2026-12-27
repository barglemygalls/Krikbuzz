import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSimulatorService } from '../src/modules/simulator/simulator.service.js'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('simulator lifecycle is idempotent and persists generated work through its repository', async () => {
  let sequence = 0
  const repository = {
    async claimLease() { return true },
    async releaseLease() {},
    async generateAndPersistNext() { sequence += 1; return true },
  }
  const service = createSimulatorService(repository, { intervalMs: 10, ownerId: 'owner-a' })
  service.start(); service.start()
  await wait(36)
  await service.stop()
  assert.equal(service.status().running, false)
  assert.ok(sequence >= 2)
  const beforeRestart = sequence
  service.start()
  await wait(2)
  await service.stop()
  assert.ok(sequence > beforeRestart)
})

test('lease ownership prevents a second simulator instance from appending', async () => {
  let owner: string | null = null
  let persisted = 0
  const repository = {
    async claimLease(candidate: string) { if (owner === null || owner === candidate) owner = candidate; return owner === candidate },
    async releaseLease(candidate: string) { if (owner === candidate) owner = null },
    async generateAndPersistNext(candidate: string) { if (owner === candidate) persisted += 1; return owner === candidate },
  }
  const first = createSimulatorService(repository, { intervalMs: 10, ownerId: 'first' })
  const second = createSimulatorService(repository, { intervalMs: 10, ownerId: 'second' })
  first.start(); second.start()
  await wait(25)
  await second.stop()
  await first.stop()
  assert.ok(persisted > 0)
  assert.equal(owner, null)
})

test('simulator reports errors and keeps its lifecycle responsive', async () => {
  const service = createSimulatorService({ async claimLease() { throw new Error('database down') }, async releaseLease() {}, async generateAndPersistNext() { return false } }, { intervalMs: 50, ownerId: 'broken' })
  service.start()
  await wait(5)
  assert.equal(service.status().lastError, 'database down')
  await service.stop()
  assert.equal(service.status().running, false)
})
