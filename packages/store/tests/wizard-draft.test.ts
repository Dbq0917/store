import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createWizardSession } from '../src'
import type { WizardStorageLike } from '../src'

class MemoryStorage implements WizardStorageLike {
  private readonly entries = new Map<string, string>()

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value)
  }

  removeItem(key: string): void {
    this.entries.delete(key)
  }

  dump(): Array<[string, string]> {
    return [...this.entries.entries()]
  }
}

const initialSettings = {
  email: '',
  plan: 'free',
  notifications: true,
}

describe('wizard draft persistence and upgrades', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  test('restores the current step and all filled values after a refresh', async () => {
    const storage = new MemoryStorage()
    let currentTime = 1_000
    const now = () => currentTime
    const first = await createWizardSession({
      key: 'onboarding',
      initialValues: initialSettings,
      steps: ['Account', 'Plan', 'Review'],
      storage,
      clientId: 'tab-before-refresh',
      now,
    })

    first.updateValue('email', 'ada@example.com')
    first.patchValues({ plan: 'pro', notifications: false })
    first.nextStep()
    first.nextStep()
    currentTime += 10

    expect(first.state.step).toBe(2)
    expect(first.state.visitedSteps).toEqual([0, 1, 2])
    expect(first.state.completedSteps).toEqual([0, 1])

    const stored = JSON.parse(
      storage.getItem('tanstack-store:wizard:onboarding') ?? '{}',
    ) as {
      state: { step: number; values: typeof initialSettings }
    }
    expect(stored.state.step).toBe(2)
    expect(stored.state.values).toEqual({
      email: 'ada@example.com',
      plan: 'pro',
      notifications: false,
    })

    const refreshed = await createWizardSession({
      key: 'onboarding',
      initialValues: initialSettings,
      steps: ['Account', 'Plan', 'Review'],
      storage,
      clientId: 'tab-after-refresh',
      now,
    })

    expect(refreshed.state.step).toBe(2)
    expect(refreshed.values).toEqual({
      email: 'ada@example.com',
      plan: 'pro',
      notifications: false,
    })
    expect(refreshed.state.visitedSteps).toEqual([0, 1, 2])
    expect(refreshed.state.completedSteps).toEqual([0, 1])
  })

  test('hydrates from the browser localStorage adapter without explicit storage', async () => {
    const first = await createWizardSession({
      key: 'local-wizard',
      initialValues: initialSettings,
      totalSteps: 2,
      clientId: 'local-a',
    })
    first.updateValue('email', 'local@example.com')
    first.setStep(1)

    const reloaded = await createWizardSession({
      key: 'local-wizard',
      initialValues: initialSettings,
      totalSteps: 2,
      clientId: 'local-b',
    })

    expect(reloaded.state.step).toBe(1)
    expect(reloaded.values.email).toBe('local@example.com')
    expect(reloaded.values.plan).toBe('free')
  })

  test('migrates an older draft and fills fields added by the new version', async () => {
    const storage = new MemoryStorage()
    storage.setItem(
      'tanstack-store:wizard:legacy',
      JSON.stringify({
        version: 1,
        step: 1,
        values: { email: 'old@example.com', plan: 'team' },
      }),
    )

    const session = await createWizardSession({
      key: 'legacy',
      initialValues: initialSettings,
      totalSteps: 3,
      storage,
      clientId: 'new-version-tab',
    })

    expect(session.state.step).toBe(1)
    expect(session.values).toEqual({
      email: 'old@example.com',
      plan: 'team',
      notifications: true,
    })
    expect(session.state.recovery?.kind).toBe('partial-migration')

    session.updateValue('notifications', false)
    expect(session.state.recovery).toBeUndefined()

    const reloaded = await createWizardSession({
      key: 'legacy',
      initialValues: initialSettings,
      totalSteps: 3,
      storage,
      clientId: 'new-version-refresh',
    })
    expect(reloaded.values).toEqual({
      email: 'old@example.com',
      plan: 'team',
      notifications: false,
    })
    expect(reloaded.state.recovery).toBeUndefined()
  })

  test('quarantines an unreadable old draft while preserving the current input', async () => {
    const storage = new MemoryStorage()
    const storageKey = 'tanstack-store:wizard:broken'
    storage.setItem(storageKey, '{this is not json')

    const session = await createWizardSession({
      key: 'broken',
      initialValues: { name: '' },
      totalSteps: 1,
      storage,
      clientId: 'broken-tab',
    })

    expect(session.state.recovery?.kind).toBe('unreadable')
    const quarantine = storage
      .dump()
      .find(
        ([key, value]) =>
          key.startsWith(`${storageKey}:quarantine:`) &&
          value === '{this is not json',
      )
    expect(quarantine).toBeDefined()

    session.updateValue('name', 'current run input')
    const reloaded = await createWizardSession({
      key: 'broken',
      initialValues: { name: '' },
      totalSteps: 1,
      storage,
      clientId: 'broken-refresh',
    })

    expect(reloaded.values.name).toBe('current run input')
    expect(reloaded.state.recovery).toBeUndefined()
    expect(
      storage
        .dump()
        .filter(([key]) => key.startsWith(`${storageKey}:quarantine:`)),
    ).toHaveLength(1)
  })

  test('uses a migration callback and falls back safely when migration throws', async () => {
    const storage = new MemoryStorage()
    storage.setItem(
      'tanstack-store:wizard:custom-migration',
      JSON.stringify({ version: 0, form: { phone: '13800000000' } }),
    )
    const migrate = vi.fn(() => {
      throw new Error('old shape cannot be migrated')
    })
    const onError = vi.fn()

    const session = await createWizardSession({
      key: 'custom-migration',
      initialValues: { phone: '', accepted: false },
      storage,
      clientId: 'migration-tab',
      migrate,
      onError,
    })

    expect(migrate).toHaveBeenCalledOnce()
    expect(session.values).toEqual({ phone: '', accepted: false })
    expect(session.state.recovery?.kind).toBe('migration-failed')
    expect(onError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ phase: 'migrate' }),
    )
  })

  test('reports storage read failures without losing the in-memory draft', async () => {
    const setItem = vi.fn()
    const storage: WizardStorageLike = {
      getItem: () => {
        throw new Error('storage blocked')
      },
      setItem,
    }
    const onError = vi.fn()
    const session = await createWizardSession({
      key: 'storage-failure',
      initialValues: initialSettings,
      storage,
      clientId: 'storage-failure-tab',
      onError,
    })

    expect(session.values).toEqual(initialSettings)
    expect(onError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ phase: 'hydrate' }),
    )

    session.updateValue('email', 'still-here@example.com')
    expect(setItem).toHaveBeenCalledOnce()
    expect(session.values.email).toBe('still-here@example.com')
  })
})
