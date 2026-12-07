import { beforeEach, describe, expect, test } from 'vitest'
import { createWizardSession } from '../src'
import type { WizardEnvelope, WizardStorageLike, WizardTransport } from '../src'

class MemoryStorage implements WizardStorageLike {
  private readonly entries = new Map<string, string>()

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value)
  }

  read(key: string): WizardEnvelope<{
    enabled: boolean
    theme: string
    left: string
    right: string
  }> {
    return JSON.parse(this.getItem(key) ?? '{}') as WizardEnvelope<{
      enabled: boolean
      theme: string
      left: string
      right: string
    }>
  }
}

class FakeTransport implements WizardTransport<{
  enabled: boolean
  theme: string
  left: string
  right: string
}> {
  private readonly handlers = new Set<(message: unknown) => void>()

  publish(
    envelope: WizardEnvelope<{
      enabled: boolean
      theme: string
      left: string
      right: string
    }>,
  ): void {
    for (const handler of this.handlers) {
      handler(envelope)
    }
  }

  subscribe(handler: (message: unknown) => void): () => void {
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }
}

const initialValues = {
  enabled: true,
  theme: 'light',
  left: '',
  right: '',
}

describe('wizard cross-tab coordination', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  test('propagates a toggle change through a shared transport without stale UI value', async () => {
    const storage = new MemoryStorage()
    const transport = new FakeTransport()
    const common = {
      key: 'settings-sync',
      initialValues,
      totalSteps: 1,
      storage,
      transport,
      autoRetry: false,
    }
    const left = await createWizardSession({ ...common, clientId: 'left-tab' })
    const right = await createWizardSession({
      ...common,
      clientId: 'right-tab',
    })

    left.updateValue('enabled', false)

    expect(left.values.enabled).toBe(false)
    expect(right.values.enabled).toBe(false)
    expect(right.state.stamps.enabled?.clientId).toBe('left-tab')
  })

  test('merges edits to different fields from concurrent tabs', async () => {
    const storage = new MemoryStorage()
    const storageKey = 'tanstack-store:wizard:concurrent-fields'
    const left = await createWizardSession({
      key: 'concurrent-fields',
      initialValues,
      totalSteps: 1,
      storage,
      transport: null,
      clientId: 'left-tab',
      now: () => 100,
    })
    const right = await createWizardSession({
      key: 'concurrent-fields',
      initialValues,
      totalSteps: 1,
      storage,
      transport: null,
      clientId: 'right-tab',
      now: () => 200,
    })

    left.updateValue('left', 'saved in left tab')
    const leftEnvelope = storage.read(storageKey)

    right.updateValue('right', 'saved in right tab')
    const rightEnvelope = storage.read(storageKey)

    expect(right.receiveEnvelope(leftEnvelope)).toBe(true)
    expect(left.receiveEnvelope(rightEnvelope)).toBe(true)

    expect(left.values).toMatchObject({
      left: 'saved in left tab',
      right: 'saved in right tab',
    })
    expect(right.values).toMatchObject({
      left: 'saved in left tab',
      right: 'saved in right tab',
    })
  })

  test('rejects a delayed older field envelope after a newer edit arrives', async () => {
    const storage = new MemoryStorage()
    const storageKey = 'tanstack-store:wizard:stale-envelope'
    const writer = await createWizardSession({
      key: 'stale-envelope',
      initialValues,
      totalSteps: 1,
      storage,
      transport: null,
      clientId: 'writer-tab',
      now: () => 100,
    })
    const reader = await createWizardSession({
      key: 'stale-envelope',
      initialValues,
      totalSteps: 1,
      storage,
      transport: null,
      clientId: 'reader-tab',
      now: () => 300,
    })

    writer.updateValue('enabled', false)
    const olderEnvelope = storage.read(storageKey)

    writer.updateValue('enabled', true)
    const newerEnvelope = storage.read(storageKey)

    expect(reader.receiveEnvelope(newerEnvelope)).toBe(true)
    expect(reader.values.enabled).toBe(true)

    expect(reader.receiveEnvelope(olderEnvelope)).toBe(true)
    expect(reader.values.enabled).toBe(true)
    expect(reader.state.stamps.enabled?.logical).toBe(2)
  })

  test('uses browser storage events to synchronize two sessions in the same origin', async () => {
    const storageKey = 'browser-storage-event-wizard'
    const left = await createWizardSession({
      key: storageKey,
      storageKey,
      initialValues,
      totalSteps: 3,
      storage: localStorage,
      clientId: 'browser-left',
    })
    const right = await createWizardSession({
      key: storageKey,
      storageKey,
      initialValues,
      totalSteps: 3,
      storage: localStorage,
      clientId: 'browser-right',
    })

    left.setStep(2)
    left.updateValue('theme', 'dark')

    window.dispatchEvent(
      new StorageEvent('storage', {
        key: storageKey,
        oldValue: null,
        newValue: localStorage.getItem(storageKey),
        storageArea: localStorage,
      }),
    )

    expect(right.state.step).toBe(2)
    expect(right.values.theme).toBe('dark')
    expect(right.state.stamps[`__step__`]?.clientId).toBe('browser-left')
  })

  test('ignores malformed remote messages instead of replacing the current draft', async () => {
    const storage = new MemoryStorage()
    const session = await createWizardSession({
      key: 'malformed-remote',
      initialValues,
      totalSteps: 1,
      storage,
      transport: null,
      clientId: 'stable-tab',
    })

    expect(session.receiveEnvelope('not valid json')).toBe(false)
    expect(session.values).toEqual(initialValues)
    expect(session.state.recovery).toBeUndefined()
  })
})
