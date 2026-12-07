import { describe, expect, test, vi } from 'vitest'
import { createWizardSession } from '../src'
import type { WizardSaveEntry, WizardStorageLike } from '../src'

class MemoryStorage implements WizardStorageLike {
  private readonly entries = new Map<string, string>()

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value)
  }
}

const initialValues = {
  email: '',
  organization: '',
  notifyOnComplete: true,
}

describe('wizard durable save outbox', () => {
  test('marks a save successful only after the adapter resolves and removes the outbox entry', async () => {
    const storage = new MemoryStorage()
    const saveAdapter = vi.fn(
      (_entry: WizardSaveEntry<typeof initialValues>) => undefined,
    )
    const session = await createWizardSession({
      key: 'successful-save',
      initialValues,
      totalSteps: 2,
      storage,
      clientId: 'save-tab',
      save: saveAdapter,
      autoRetry: false,
    })

    session.updateValue('email', 'owner@example.com')
    session.setStep(1)
    const result = await session.save()

    expect(result.ok).toBe(true)
    expect(saveAdapter).toHaveBeenCalledOnce()
    const entry = saveAdapter.mock.calls[0]?.[0]
    expect(entry?.payload.values.email).toBe('owner@example.com')
    expect(entry?.payload.step).toBe(1)
    expect(session.state.outbox).toEqual([])
    expect(session.state.save.status).toBe('saved')
    expect(session.state.completedSaveIds).toContain(result.entryId)

    const reloaded = await createWizardSession({
      key: 'successful-save',
      initialValues,
      totalSteps: 2,
      storage,
      clientId: 'save-refresh',
      save: vi.fn(() => undefined),
      autoRetry: false,
    })
    expect(reloaded.state.outbox).toEqual([])
    expect(reloaded.state.save.status).toBe('saved')
    expect(reloaded.values.email).toBe('owner@example.com')
  })

  test('keeps a blocked save in the durable outbox and retries it after recovery', async () => {
    const storage = new MemoryStorage()
    const saveAdapter = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(undefined)
    const onError = vi.fn()

    const session = await createWizardSession({
      key: 'blocked-save',
      initialValues,
      totalSteps: 2,
      storage,
      clientId: 'blocked-tab',
      save: saveAdapter,
      autoRetry: false,
      onError,
    })

    session.updateValue('organization', 'Acme')
    const result = await session.save()

    expect(result.ok).toBe(false)
    expect(result.error).toContain('Failed to fetch')
    expect(session.state.outbox).toHaveLength(1)
    const failedEntry = session.state.outbox[0]
    expect(failedEntry?.status).toBe('failed')
    expect(failedEntry?.attempts).toBe(1)
    expect(failedEntry?.lastError).toContain('Failed to fetch')
    expect(session.state.save.status).toBe('error')
    expect(onError).toHaveBeenCalledWith(
      expect.any(TypeError),
      expect.objectContaining({ phase: 'save' }),
    )

    await session.retrySave()

    expect(saveAdapter).toHaveBeenCalledTimes(2)
    expect(session.state.outbox).toEqual([])
    expect(session.state.save.status).toBe('saved')
  })

  test('restores an unsent outbox entry after refresh and can flush it with a working adapter', async () => {
    const storage = new MemoryStorage()
    const failingAdapter = vi.fn(() =>
      Promise.reject(new Error('network is unavailable')),
    )
    const first = await createWizardSession({
      key: 'refresh-outbox',
      initialValues,
      totalSteps: 1,
      storage,
      clientId: 'outbox-before-refresh',
      save: failingAdapter,
      autoRetry: false,
    })
    first.updateValue('email', 'queued@example.com')
    const firstResult = await first.save()
    expect(firstResult.ok).toBe(false)
    expect(first.state.outbox).toHaveLength(1)

    const retryAdapter = vi.fn(() => undefined)
    const refreshed = await createWizardSession({
      key: 'refresh-outbox',
      initialValues,
      totalSteps: 1,
      storage,
      clientId: 'outbox-after-refresh',
      save: retryAdapter,
      autoRetry: false,
    })

    expect(refreshed.state.outbox).toHaveLength(1)
    expect(refreshed.state.outbox[0]?.payload.values.email).toBe(
      'queued@example.com',
    )
    expect(refreshed.state.save.status).toBe('error')

    await refreshed.retrySave()
    expect(retryAdapter).toHaveBeenCalledOnce()
    expect(refreshed.state.outbox).toEqual([])
    expect(refreshed.state.save.status).toBe('saved')
  })

  test('reads the newest shared draft before submitting so a stale tab cannot overwrite a newer edit', async () => {
    const storage = new MemoryStorage()
    const submitAdapter = vi.fn(
      (_entry: WizardSaveEntry<{ mode: string }>) => undefined,
    )
    const staleTab = await createWizardSession({
      key: 'stale-submit',
      initialValues: { mode: 'default' },
      totalSteps: 1,
      storage,
      transport: null,
      clientId: 'stale-tab',
      save: submitAdapter,
      autoRetry: false,
    })
    const freshTab = await createWizardSession({
      key: 'stale-submit',
      initialValues: { mode: 'default' },
      totalSteps: 1,
      storage,
      transport: null,
      clientId: 'fresh-tab',
      autoRetry: false,
    })

    freshTab.updateValue('mode', 'newest shared value')
    expect(staleTab.values.mode).toBe('default')

    const result = await staleTab.save()
    expect(result.ok).toBe(true)
    const submittedEntry = submitAdapter.mock.calls[0]?.[0]
    expect(submittedEntry?.payload.values.mode).toBe('newest shared value')
    expect(staleTab.values.mode).toBe('newest shared value')
  })

  test('requires a save adapter for remote submission', async () => {
    const session = await createWizardSession({
      key: 'no-adapter',
      initialValues,
      storage: new MemoryStorage(),
      clientId: 'no-adapter-tab',
    })
    await expect(session.save()).rejects.toThrow('requires a save adapter')
  })

  test('automatically flushes a restored outbox when retry is enabled', async () => {
    const storage = new MemoryStorage()
    const failingAdapter = vi.fn(() => Promise.reject(new Error('offline')))
    const first = await createWizardSession({
      key: 'auto-refresh-outbox',
      initialValues,
      totalSteps: 1,
      storage,
      clientId: 'auto-before-refresh',
      save: failingAdapter,
      autoRetry: false,
    })
    first.updateValue('email', 'auto-retry@example.com')
    const firstResult = await first.save()
    expect(firstResult.ok).toBe(false)

    const workingAdapter = vi.fn(() => undefined)
    const restored = await createWizardSession({
      key: 'auto-refresh-outbox',
      initialValues,
      totalSteps: 1,
      storage,
      clientId: 'auto-after-refresh',
      save: workingAdapter,
    })

    await vi.waitFor(() => {
      expect(restored.state.outbox).toEqual([])
    })
    expect(workingAdapter).toHaveBeenCalledOnce()
    expect(restored.state.save.status).toBe('saved')
  })
})
