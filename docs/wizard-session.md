---
title: Persistent Wizard Sessions
id: wizard-session
---

`createWizardSession` provides a framework-agnostic session for multi-step settings wizards. It keeps one draft that survives page refreshes, converges changes made in different browser tabs, migrates older local formats, and retains failed remote saves until they can be retried.

The session is built on a TanStack Store, so framework adapters can subscribe to `wizard.store` directly.

## Basic usage

```typescript
import { createWizardSession } from '@tanstack/store'

const wizard = await createWizardSession({
  key: 'admin-settings',
  initialValues: {
    workspace: '',
    notifications: true,
    theme: 'light',
  },
  steps: ['Workspace', 'Notifications', 'Review'],
  save: async (entry) => {
    const response = await fetch('/api/admin/settings', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': entry.id,
      },
      body: JSON.stringify(entry.payload.values),
    })

    if (!response.ok) {
      throw new Error(`Settings save failed with status ${response.status}`)
    }
  },
})

wizard.updateValue('workspace', 'Acme')
wizard.updateValue('notifications', false)
wizard.nextStep()

const unsubscribe = wizard.subscribe((state) => {
  console.log(state.step, state.values, state.save.status)
})

const result = await wizard.save()
if (!result.ok) {
  // The draft and save entry are still persisted. Show a retry action.
  console.error(result.error)
}

unsubscribe()
wizard.destroy()
```

## Refresh recovery

By default, the draft is stored in `localStorage` under `tanstack-store:wizard:<key>`. Every field update and step navigation is written before the UI waits for a remote save.

Creating another session with the same `key` restores:

- the current step and visited/completed steps;
- all filled field values;
- pending save entries and their retry state;
- the latest field stamps and coordination metadata.

Use a stable `key` for each wizard. Pass a custom `storage` implementation (for example, session storage or an async storage adapter) when the default browser storage is not appropriate.

## Upgrades and old drafts

The persisted envelope has a schema version. New fields are merged with `initialValues`, so values added by a newer version receive their defaults instead of replacing the whole draft.

Provide `migrate` or `migrations` to convert an older application-specific shape:

```typescript
const wizard = await createWizardSession({
  key: 'admin-settings',
  initialValues: { timezone: 'UTC', notifications: true },
  migrate: ({ version, raw }) => {
    if (version === 1 && typeof raw === 'object' && raw !== null) {
      const oldDraft = raw as { values?: Record<string, unknown> }
      return {
        step: 0,
        values: {
          ...oldDraft.values,
          timezone: 'UTC',
        },
      }
    }
    return raw
  },
})
```

If stored JSON cannot be parsed or a migration throws, the unreadable payload is copied to a quarantine key and the session starts from safe defaults. The current session's new edits are then written as a valid draft; the failed old record is not repeatedly applied or allowed to discard new input.

## Cross-tab coordination

The default transport listens to browser `storage` events for the draft key. When another tab writes a newer envelope, the session merges it into the current Store.

Each edited field carries a logical clock, timestamp, and client id. The merger:

- keeps edits to different fields from both tabs;
- compares stamps for the same field instead of replacing the entire snapshot;
- rejects delayed older field stamps after a newer edit has arrived;
- unions progress arrays and outbox entries;
- writes the converged draft back to storage so all tabs converge.

For custom transports (including BroadcastChannel wrappers or tests), call `wizard.receiveEnvelope(envelope)` with each remote message. Messages from the same client id are ignored.

## Blocked saves and retry

A remote save is considered successful only after the configured `save` adapter resolves. If the network is blocked, the adapter throws, or the browser rejects the request, the save entry remains in `state.outbox` with its error and attempt count.

`wizard.save()` returns `{ ok: false, error, entry }` instead of resolving as if the settings were persisted. The UI can render `state.save.status === 'error'` and call:

```typescript
await wizard.retrySave()
```

With `autoRetry` enabled (the default when a save adapter is configured), the session also schedules capped exponential backoff and retries when the browser fires `online`. Set `autoRetry: false` for manual-only retry behavior.

The save entry id is intended as an idempotency key for the backend. Retrying after an ambiguous network failure reuses the same entry id rather than creating a new submission.

## Framework adapters

The session exposes its underlying TanStack Store as `wizard.store`. In React or Preact, use the framework store hook:

```tsx
import { useStore } from '@tanstack/react-store'

function WizardPanel({ wizard }: { wizard: Awaited<ReturnType<typeof createWizardSession>> }) {
  const state = useStore(wizard.store)
  return <output>{state.values.workspace}</output>
}
```
