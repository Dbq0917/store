import { createStore } from './store'
import type { Subscription } from './types'

export const WIZARD_DRAFT_FORMAT = '@tanstack/store/wizard-draft' as const
export const WIZARD_DRAFT_SCHEMA_VERSION = 2 as const

const STEP_STAMP_KEY = '__step__'
const MAX_COMPLETED_SAVE_IDS = 200
const DEFAULT_RETRY_DELAY_MS = 500
const DEFAULT_MAX_RETRY_DELAY_MS = 15_000

export type WizardValues = Record<string, unknown>

export type WizardSaveStatus = 'idle' | 'saving' | 'saved' | 'error'
export type WizardOutboxStatus = 'queued' | 'sending' | 'failed'

export interface WizardFieldStamp {
  logical: number
  time: number
  clientId: string
}

export interface WizardSaveState {
  status: WizardSaveStatus
  updatedAt: number
  entryId?: string
  error?: string
}

export interface WizardSubmitPayload<
  TValues extends WizardValues = WizardValues,
> {
  key: string
  step: number
  values: TValues
  clock: number
  stamps: Record<string, WizardFieldStamp>
  vector: Record<string, number>
}

export interface WizardSaveEntry<TValues extends WizardValues = WizardValues> {
  id: string
  status: WizardOutboxStatus
  createdAt: number
  updatedAt: number
  attempts: number
  nextRetryAt?: number
  lastError?: string
  payload: WizardSubmitPayload<TValues>
}

export interface WizardStorageStatus {
  status: 'ready' | 'error'
  updatedAt: number
  error?: string
}

export interface WizardRecoveryNotice {
  kind: 'unreadable' | 'unsupported' | 'migration-failed' | 'partial-migration'
  message: string
  at: number
  fromVersion?: number
  quarantineKey?: string
}

export interface WizardState<TValues extends WizardValues = WizardValues> {
  schemaVersion: number
  step: number
  totalSteps: number
  values: TValues
  visitedSteps: Array<number>
  completedSteps: Array<number>
  clock: number
  vector: Record<string, number>
  stamps: Record<string, WizardFieldStamp>
  writerClientId: string
  updatedAt: number
  storage: WizardStorageStatus
  save: WizardSaveState
  outbox: Array<WizardSaveEntry<TValues>>
  completedSaveIds: Array<string>
  recovery?: WizardRecoveryNotice
}

export interface WizardEnvelope<TValues extends WizardValues = WizardValues> {
  format: typeof WIZARD_DRAFT_FORMAT
  schemaVersion: number
  id: string
  writtenAt: number
  writerClientId: string
  state: WizardState<TValues>
}

export interface WizardStorageLike {
  getItem: (key: string) => string | null | Promise<string | null>
  setItem: (key: string, value: string) => void | Promise<void>
  removeItem?: (key: string) => void | Promise<void>
}

export interface WizardClientStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export interface WizardTransport<TValues extends WizardValues = WizardValues> {
  publish?: (envelope: WizardEnvelope<TValues>) => void | Promise<void>
  subscribe: (handler: (message: unknown) => void) => () => void
}

export type WizardSaveAdapter<TValues extends WizardValues = WizardValues> = (
  entry: WizardSaveEntry<TValues>,
  signal?: AbortSignal,
) => void | Promise<void>

export interface WizardSaveAdapterContainer<
  TValues extends WizardValues = WizardValues,
> {
  save: WizardSaveAdapter<TValues>
}

export interface WizardMigrationContext {
  key: string
  version: number
  raw: unknown
}

export type WizardMigration = (context: WizardMigrationContext) => unknown

export interface WizardErrorContext {
  phase: 'hydrate' | 'persist' | 'receive' | 'transport' | 'save' | 'migrate'
  key: string
}

export interface WizardSessionOptions<TValues extends WizardValues> {
  key: string
  initialValues: TValues
  steps?:
    | number
    | ReadonlyArray<string>
    | ReadonlyArray<{ id?: string; title?: string }>
  totalSteps?: number
  storage?: WizardStorageLike | null
  clientStorage?: WizardClientStorage | null
  transport?: WizardTransport<TValues> | null
  save?: WizardSaveAdapter<TValues> | WizardSaveAdapterContainer<TValues>
  migrations?: Record<number, WizardMigration>
  migrate?: WizardMigration
  now?: () => number
  clientId?: string
  storageKey?: string
  autoPersist?: boolean
  autoSync?: boolean
  autoRetry?: boolean
  retryDelayMs?: number | ((attempt: number) => number)
  maxRetryDelayMs?: number
  onError?: (error: unknown, context: WizardErrorContext) => void
}

export interface WizardSaveResult<TValues extends WizardValues = WizardValues> {
  ok: boolean
  entryId: string
  error?: string
  entry?: WizardSaveEntry<TValues>
}

export interface WizardFlushOptions {
  signal?: AbortSignal
}

interface WizardCodecOptions<TValues extends WizardValues> {
  key: string
  initialValues: TValues
  totalSteps: number
  now: () => number
  migrations?: Record<number, WizardMigration>
  migrate?: WizardMigration
}

export interface DecodedWizardDraft<TValues extends WizardValues> {
  state: WizardState<TValues>
  envelope?: WizardEnvelope<TValues>
  quarantineRaw?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return isRecord(value) && typeof value.then === 'function'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

function createId(prefix: string): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined
  const uuid = cryptoApi?.randomUUID()
  const suffix =
    uuid ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}_${suffix}`
}

function cloneJson<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value)
  }
  return JSON.parse(JSON.stringify(value)) as T
}

function finiteNumber(value: unknown): number | undefined {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) ? numberValue : undefined
}

function clampStep(step: number, totalSteps: number): number {
  const normalized = Number.isFinite(step) ? Math.trunc(step) : 0
  if (totalSteps > 0) {
    return Math.max(0, Math.min(totalSteps - 1, normalized))
  }
  return Math.max(0, normalized)
}

function uniqueNumbers(values: unknown): Array<number> {
  if (!Array.isArray(values)) {
    return []
  }
  return [
    ...new Set(
      values
        .map((value) => Math.trunc(Number(value)))
        .filter((value) => Number.isFinite(value) && value >= 0),
    ),
  ].sort((left, right) => left - right)
}

function addUniqueNumber(values: Array<number>, value: number): Array<number> {
  return values.includes(value)
    ? values
    : [...values, value].sort((left, right) => left - right)
}

export function resolveWizardTotalSteps<TValues extends WizardValues>(
  options: Pick<WizardSessionOptions<TValues>, 'steps' | 'totalSteps'>,
): number {
  const explicitTotal = finiteNumber(options.totalSteps)
  if (explicitTotal !== undefined && explicitTotal > 0) {
    return Math.floor(explicitTotal)
  }
  if (typeof options.steps === 'number' && options.steps > 0) {
    return Math.floor(options.steps)
  }
  if (Array.isArray(options.steps) && options.steps.length > 0) {
    return options.steps.length
  }
  return 0
}

function mergeWizardDefaults<T extends WizardValues>(
  base: T,
  override: unknown,
): T {
  if (!isRecord(override)) {
    return cloneJson(base)
  }
  const result: WizardValues = { ...cloneJson(base) }
  for (const [key, baseValue] of Object.entries(base)) {
    if (!(key in override)) {
      continue
    }
    const overrideValue = override[key]
    if (isRecord(baseValue) && isRecord(overrideValue)) {
      result[key] = mergeWizardDefaults(
        baseValue as WizardValues,
        overrideValue,
      )
    } else if (Array.isArray(baseValue) || Array.isArray(overrideValue)) {
      result[key] = cloneJson(overrideValue)
    } else {
      result[key] = cloneJson(overrideValue)
    }
  }
  for (const [key, value] of Object.entries(override)) {
    if (!(key in result)) {
      result[key] = cloneJson(value)
    }
  }
  return result as T
}

function normalizeStamp(value: unknown): WizardFieldStamp | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const logical = finiteNumber(value.logical)
  const clientId = typeof value.clientId === 'string' ? value.clientId : ''
  if (logical === undefined || !clientId) {
    return undefined
  }
  return {
    logical,
    time: finiteNumber(value.time) ?? 0,
    clientId,
  }
}

function normalizeStamps(value: unknown): Record<string, WizardFieldStamp> {
  if (!isRecord(value)) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, stamp]) => [key, normalizeStamp(stamp)] as const)
      .filter(
        (entry): entry is readonly [string, WizardFieldStamp] =>
          entry[1] !== undefined,
      ),
  )
}

function normalizeVector(value: unknown): Record<string, number> {
  if (!isRecord(value)) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([clientId, sequence]) => {
      const numberValue = finiteNumber(sequence)
      return numberValue !== undefined && numberValue >= 0
        ? [[clientId, Math.floor(numberValue)]]
        : []
    }),
  )
}

function normalizeSaveState(value: unknown, now: number): WizardSaveState {
  if (!isRecord(value)) {
    return { status: 'idle', updatedAt: now }
  }
  const status =
    value.status === 'saving' ||
    value.status === 'saved' ||
    value.status === 'error'
      ? value.status
      : 'idle'
  return {
    status,
    updatedAt: finiteNumber(value.updatedAt) ?? now,
    entryId: typeof value.entryId === 'string' ? value.entryId : undefined,
    error: typeof value.error === 'string' ? value.error : undefined,
  }
}

function normalizeRecovery(
  value: unknown,
  now: number,
): WizardRecoveryNotice | undefined {
  if (!isRecord(value) || typeof value.message !== 'string') {
    return undefined
  }
  const kind =
    value.kind === 'unreadable' ||
    value.kind === 'unsupported' ||
    value.kind === 'migration-failed'
      ? value.kind
      : 'partial-migration'
  return {
    kind,
    message: value.message,
    at: finiteNumber(value.at) ?? now,
    fromVersion: finiteNumber(value.fromVersion),
    quarantineKey:
      typeof value.quarantineKey === 'string' ? value.quarantineKey : undefined,
  }
}

function normalizePayload<TValues extends WizardValues>(
  value: unknown,
): WizardSubmitPayload<TValues> | undefined {
  if (!isRecord(value) || !isRecord(value.values)) {
    return undefined
  }
  return {
    key: typeof value.key === 'string' ? value.key : '',
    step: finiteNumber(value.step) ?? 0,
    values: value.values as TValues,
    clock: finiteNumber(value.clock) ?? 0,
    stamps: normalizeStamps(value.stamps),
    vector: normalizeVector(value.vector),
  }
}

function normalizeSaveEntry<TValues extends WizardValues>(
  value: unknown,
  now: number,
): WizardSaveEntry<TValues> | undefined {
  if (!isRecord(value) || typeof value.id !== 'string') {
    return undefined
  }
  const payload = normalizePayload<TValues>(value.payload)
  if (!payload) {
    return undefined
  }
  const status =
    value.status === 'sending' || value.status === 'failed'
      ? value.status
      : 'queued'
  return {
    id: value.id,
    status,
    createdAt: finiteNumber(value.createdAt) ?? now,
    updatedAt: finiteNumber(value.updatedAt) ?? now,
    attempts: Math.max(0, Math.floor(finiteNumber(value.attempts) ?? 0)),
    nextRetryAt: finiteNumber(value.nextRetryAt),
    lastError:
      typeof value.lastError === 'string' ? value.lastError : undefined,
    payload,
  }
}

export function createInitialWizardState<TValues extends WizardValues>(
  options: WizardCodecOptions<TValues>,
  clientId = '',
): WizardState<TValues> {
  const now = options.now()
  return {
    schemaVersion: WIZARD_DRAFT_SCHEMA_VERSION,
    step: clampStep(0, options.totalSteps),
    totalSteps: options.totalSteps,
    values: cloneJson(options.initialValues),
    visitedSteps: options.totalSteps > 0 ? [0] : [],
    completedSteps: [],
    clock: 0,
    vector: {},
    stamps: {},
    writerClientId: clientId,
    updatedAt: now,
    storage: { status: 'ready', updatedAt: now },
    save: { status: 'idle', updatedAt: now },
    outbox: [],
    completedSaveIds: [],
  }
}

function recoveryState<TValues extends WizardValues>(
  options: WizardCodecOptions<TValues>,
  notice: WizardRecoveryNotice,
): WizardState<TValues> {
  return { ...createInitialWizardState(options), recovery: notice }
}

function runWizardMigration<TValues extends WizardValues>(
  version: number,
  options: WizardCodecOptions<TValues>,
  raw: unknown,
): unknown {
  const registered = options.migrations?.[version]?.({
    key: options.key,
    version,
    raw,
  })
  if (registered !== undefined) {
    return registered
  }
  return options.migrate?.({ key: options.key, version, raw })
}

function coerceWizardState<TValues extends WizardValues>(
  candidate: unknown,
  options: WizardCodecOptions<TValues>,
  now: number,
): WizardState<TValues> {
  const fallback = createInitialWizardState(options)
  if (!isRecord(candidate)) {
    return fallback
  }

  let stateRecord: Record<string, unknown>
  if (isRecord(candidate.values)) {
    stateRecord = candidate
  } else {
    const legacyValues = candidate.data ?? candidate.form ?? candidate.settings
    if (isRecord(legacyValues)) {
      stateRecord = { ...candidate, values: legacyValues }
    } else {
      stateRecord = { ...candidate, values: candidate }
    }
  }

  const values = mergeWizardDefaults(options.initialValues, stateRecord.values)
  const step = clampStep(
    finiteNumber(stateRecord.step) ??
      finiteNumber(stateRecord.currentStep) ??
      0,
    options.totalSteps,
  )
  const visitedSteps = uniqueNumbers(stateRecord.visitedSteps)
  const completedSteps = uniqueNumbers(stateRecord.completedSteps)
  const outbox = Array.isArray(stateRecord.outbox)
    ? stateRecord.outbox
        .map((entry) => normalizeSaveEntry<TValues>(entry, now))
        .filter(
          (entry): entry is WizardSaveEntry<TValues> => entry !== undefined,
        )
    : []
  const completedSaveIds = Array.isArray(stateRecord.completedSaveIds)
    ? stateRecord.completedSaveIds.filter(
        (id): id is string => typeof id === 'string',
      )
    : []

  return {
    schemaVersion: WIZARD_DRAFT_SCHEMA_VERSION,
    step,
    totalSteps: options.totalSteps,
    values,
    visitedSteps:
      visitedSteps.length > 0
        ? visitedSteps
        : options.totalSteps > 0
          ? [step]
          : [],
    completedSteps: completedSteps.filter(
      (completed) => options.totalSteps === 0 || completed < options.totalSteps,
    ),
    clock: Math.max(0, finiteNumber(stateRecord.clock) ?? 0),
    vector: normalizeVector(stateRecord.vector),
    stamps: normalizeStamps(stateRecord.stamps),
    writerClientId:
      typeof stateRecord.writerClientId === 'string'
        ? stateRecord.writerClientId
        : 'legacy',
    updatedAt: finiteNumber(stateRecord.updatedAt) ?? now,
    storage: { status: 'ready', updatedAt: now },
    save: normalizeSaveState(stateRecord.save, now),
    outbox,
    completedSaveIds: [...new Set(completedSaveIds)],
    recovery: normalizeRecovery(stateRecord.recovery, now),
  }
}

export function decodeWizardDraft<TValues extends WizardValues>(
  input: unknown,
  options: WizardCodecOptions<TValues>,
): DecodedWizardDraft<TValues> {
  const now = options.now()
  if (input === null || input === undefined) {
    return { state: createInitialWizardState(options) }
  }

  let parsed: unknown = input
  let rawText: string | undefined
  if (typeof input === 'string') {
    rawText = input
    try {
      parsed = JSON.parse(input) as unknown
    } catch (error) {
      return {
        state: recoveryState(options, {
          kind: 'unreadable',
          message: `Wizard draft is not valid JSON: ${errorMessage(error)}`,
          at: now,
        }),
        quarantineRaw: rawText,
      }
    }
  }

  if (Array.isArray(parsed) || !isRecord(parsed)) {
    const rawForMigration = rawText ?? JSON.stringify(parsed)
    try {
      const migrated = runWizardMigration(0, options, parsed)
      if (migrated !== undefined) {
        return { state: coerceWizardState(migrated, options, now) }
      }
    } catch (error) {
      return {
        state: recoveryState(options, {
          kind: 'migration-failed',
          message: errorMessage(error),
          at: now,
          fromVersion: 0,
        }),
        quarantineRaw: rawForMigration,
      }
    }
    return {
      state: recoveryState(options, {
        kind: 'unsupported',
        message: 'Wizard draft uses an unsupported top-level format',
        at: now,
      }),
      quarantineRaw: rawForMigration,
    }
  }

  let envelope: WizardEnvelope<TValues> | undefined
  let candidate: unknown = parsed
  let fromVersion = 0

  if (parsed.format === WIZARD_DRAFT_FORMAT && isRecord(parsed.state)) {
    envelope = parsed as unknown as WizardEnvelope<TValues>
    candidate = parsed.state
    fromVersion =
      finiteNumber(envelope.schemaVersion) ?? WIZARD_DRAFT_SCHEMA_VERSION
  } else if (
    isRecord(parsed.state) &&
    (typeof parsed.schemaVersion === 'number' ||
      typeof parsed.version === 'number')
  ) {
    envelope = parsed as unknown as WizardEnvelope<TValues>
    candidate = parsed.state
    fromVersion = finiteNumber(parsed.schemaVersion ?? parsed.version) ?? 0
  } else if (
    'values' in parsed ||
    'currentStep' in parsed ||
    'data' in parsed ||
    'form' in parsed ||
    'settings' in parsed ||
    typeof parsed.step === 'number'
  ) {
    candidate = parsed
    fromVersion = finiteNumber(parsed.version ?? parsed.schemaVersion) ?? 0
  } else {
    candidate = { values: parsed }
  }

  try {
    const migrated = runWizardMigration(fromVersion, options, parsed)
    const state = coerceWizardState(migrated ?? candidate, options, now)
    if (
      fromVersion < WIZARD_DRAFT_SCHEMA_VERSION &&
      !migrated &&
      !state.recovery
    ) {
      state.recovery = {
        kind: 'partial-migration',
        message: `Migrated wizard draft from schema version ${fromVersion}`,
        at: now,
        fromVersion,
      }
    }
    return { state, envelope }
  } catch (error) {
    return {
      state: recoveryState(options, {
        kind: 'migration-failed',
        message: errorMessage(error),
        at: now,
        fromVersion,
      }),
      quarantineRaw: rawText ?? JSON.stringify(parsed),
    }
  }
}

function compareStamps(
  left: WizardFieldStamp,
  right: WizardFieldStamp,
): number {
  return (
    left.logical - right.logical ||
    left.time - right.time ||
    left.clientId.localeCompare(right.clientId)
  )
}

function stampForStateKey(
  state: WizardState,
  key: string,
): WizardFieldStamp | undefined {
  return state.stamps[key]
}

function mergeOutbox<TValues extends WizardValues>(
  localOutbox: Array<WizardSaveEntry<TValues>>,
  remoteOutbox: Array<WizardSaveEntry<TValues>>,
  localCompletedIds: Array<string>,
  remoteCompletedIds: Array<string>,
): Array<WizardSaveEntry<TValues>> {
  const completedIds = new Set([...localCompletedIds, ...remoteCompletedIds])
  const entriesById = new Map<string, WizardSaveEntry<TValues>>()
  for (const entry of [...localOutbox, ...remoteOutbox]) {
    if (completedIds.has(entry.id)) {
      continue
    }
    const existing = entriesById.get(entry.id)
    if (
      !existing ||
      entry.updatedAt > existing.updatedAt ||
      (entry.updatedAt === existing.updatedAt &&
        entry.attempts > existing.attempts)
    ) {
      entriesById.set(entry.id, entry)
    }
  }
  return [...entriesById.values()].sort(
    (left, right) =>
      left.createdAt - right.createdAt || left.id.localeCompare(right.id),
  )
}

export function mergeWizardStates<TValues extends WizardValues>(
  local: WizardState<TValues>,
  remote: WizardState<TValues>,
): WizardState<TValues> {
  const vector: Record<string, number> = { ...local.vector }
  for (const [clientId, sequence] of Object.entries(remote.vector)) {
    vector[clientId] = Math.max(vector[clientId] ?? 0, sequence)
  }

  const values: TValues = { ...local.values }
  const stamps: Record<string, WizardFieldStamp> = { ...local.stamps }
  const valueKeys = new Set([
    ...Object.keys(local.values),
    ...Object.keys(remote.values),
    ...Object.keys(local.stamps),
    ...Object.keys(remote.stamps),
  ])

  for (const key of valueKeys) {
    if (key === STEP_STAMP_KEY) {
      continue
    }
    const localStamp = stampForStateKey(local, key)
    const remoteStamp = stampForStateKey(remote, key)
    if (localStamp && remoteStamp) {
      if (compareStamps(remoteStamp, localStamp) >= 0 && key in remote.values) {
        ;(values as WizardValues)[key] = remote.values[key]
        stamps[key] = remoteStamp
      }
      continue
    }
    if (remoteStamp) {
      if (key in remote.values) {
        ;(values as WizardValues)[key] = remote.values[key]
        stamps[key] = remoteStamp
      }
      continue
    }
    if (!localStamp && !(key in local.values) && key in remote.values) {
      ;(values as WizardValues)[key] = remote.values[key]
    }
  }

  let step = local.step
  const localStepStamp = stampForStateKey(local, STEP_STAMP_KEY)
  const remoteStepStamp = stampForStateKey(remote, STEP_STAMP_KEY)
  if (
    remoteStepStamp &&
    (!localStepStamp || compareStamps(remoteStepStamp, localStepStamp) >= 0)
  ) {
    step = remote.step
    stamps[STEP_STAMP_KEY] = remoteStepStamp
  } else if (localStepStamp) {
    stamps[STEP_STAMP_KEY] = localStepStamp
  }

  const completedSaveIds = [
    ...new Set([...local.completedSaveIds, ...remote.completedSaveIds]),
  ].slice(-MAX_COMPLETED_SAVE_IDS * 2)
  const save =
    remote.save.updatedAt >= local.save.updatedAt ? remote.save : local.save
  const recovery =
    remote.recovery &&
    (!local.recovery || remote.recovery.at >= local.recovery.at)
      ? remote.recovery
      : local.recovery

  return {
    ...local,
    step,
    values,
    visitedSteps: uniqueNumbers([
      ...local.visitedSteps,
      ...remote.visitedSteps,
    ]),
    completedSteps: uniqueNumbers([
      ...local.completedSteps,
      ...remote.completedSteps,
    ]),
    clock: Math.max(
      local.clock,
      remote.clock,
      ...Object.values(stamps).map((stamp) => stamp.logical),
    ),
    vector,
    stamps,
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    save,
    outbox: mergeOutbox(
      local.outbox,
      remote.outbox,
      local.completedSaveIds,
      remote.completedSaveIds,
    ),
    completedSaveIds,
    recovery,
  }
}

export function getWizardSemanticSignature<TValues extends WizardValues>(
  state: WizardState<TValues>,
): string {
  return JSON.stringify({
    step: state.step,
    values: state.values,
    visitedSteps: state.visitedSteps,
    completedSteps: state.completedSteps,
    save: state.save,
    recovery: state.recovery ?? null,
    outbox: state.outbox.map((entry) => ({
      id: entry.id,
      status: entry.status,
      attempts: entry.attempts,
      nextRetryAt: entry.nextRetryAt ?? null,
      lastError: entry.lastError ?? null,
      payload: entry.payload,
    })),
    completedSaveIds: state.completedSaveIds,
  })
}

export function createStorageEventTransport<
  TValues extends WizardValues = WizardValues,
>(storageKey: string): WizardTransport<TValues> {
  return {
    subscribe(handler) {
      if (typeof globalThis.addEventListener !== 'function') {
        return () => {}
      }
      const listener = (event: Event) => {
        const storageEvent = event as StorageEvent
        if (storageEvent.key !== storageKey || storageEvent.newValue === null) {
          return
        }
        handler(storageEvent.newValue)
      }
      globalThis.addEventListener('storage', listener)
      return () => globalThis.removeEventListener('storage', listener)
    },
  }
}

export function createLocalStorageWizardStorage(): WizardStorageLike | null {
  const storage = (globalThis as { localStorage?: Storage }).localStorage
  if (
    !storage ||
    typeof storage.getItem !== 'function' ||
    typeof storage.setItem !== 'function'
  ) {
    return null
  }
  return {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
  }
}

function createSessionClientId(
  storageKey: string,
  clientStorage: WizardClientStorage | null | undefined,
  now: () => number,
): string {
  if (clientStorage === null) {
    return createId('tab')
  }
  const storage =
    clientStorage ??
    ((globalThis as { sessionStorage?: Storage }).sessionStorage as
      | WizardClientStorage
      | undefined)
  const clientKey = `${storageKey}:client-id`
  try {
    const existing = storage?.getItem(clientKey)
    if (existing) {
      return existing
    }
  } catch {}
  const clientId = `tab_${now().toString(36)}_${randomIdSuffix()}`
  try {
    storage?.setItem(clientKey, clientId)
  } catch {}
  return clientId
}

function randomIdSuffix(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined
  const uuid = cryptoApi?.randomUUID()
  return uuid?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
}

function normalizeSaveAdapter<TValues extends WizardValues>(
  save: WizardSessionOptions<TValues>['save'],
): WizardSaveAdapter<TValues> | null {
  if (!save) {
    return null
  }
  if (typeof save === 'function') {
    return save
  }
  return save.save.bind(save)
}

export class WizardSession<TValues extends WizardValues = WizardValues> {
  public readonly store = createStore<WizardState<TValues>>(
    createInitialWizardState({
      key: 'wizard',
      initialValues: {} as TValues,
      totalSteps: 0,
      now: () => 0,
    }),
  )

  public readonly ready: Promise<WizardSession<TValues>>

  private readonly options: WizardSessionOptions<TValues>
  private readonly storageKey: string
  private readonly totalSteps: number
  private readonly now: () => number
  private readonly clientId: string
  private readonly storage: WizardStorageLike | null
  private readonly transport: WizardTransport<TValues> | null
  private readonly saveAdapter: WizardSaveAdapter<TValues> | null
  private readonly unsubscribeTransport: (() => void) | undefined
  private readonly removeOnlineListener: (() => void) | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private flushChain: Promise<void> = Promise.resolve()
  private destroyed = false
  private hydrationComplete = false
  private hasPreHydrationUpdate = false

  constructor(options: WizardSessionOptions<TValues>) {
    this.options = options
    this.storageKey =
      options.storageKey ?? `tanstack-store:wizard:${options.key}`
    this.totalSteps = resolveWizardTotalSteps(options)
    this.now = options.now ?? (() => Date.now())
    this.clientId =
      options.clientId ??
      createSessionClientId(this.storageKey, options.clientStorage, this.now)
    this.storage =
      options.storage === undefined
        ? createLocalStorageWizardStorage()
        : options.storage
    this.transport =
      options.transport === undefined
        ? createStorageEventTransport<TValues>(this.storageKey)
        : options.transport
    this.saveAdapter = normalizeSaveAdapter(options.save)

    this.store.setState(() =>
      createInitialWizardState<TValues>(
        {
          key: this.storageKey,
          initialValues: options.initialValues,
          totalSteps: this.totalSteps,
          now: this.now,
          migrations: options.migrations,
          migrate: options.migrate,
        },
        this.clientId,
      ),
    )

    if (this.transport && options.autoSync !== false) {
      this.unsubscribeTransport = this.transport.subscribe((message) => {
        try {
          this.applyRemoteMessage(message)
        } catch (error) {
          this.reportError(error, 'receive')
        }
      })
    }

    if (
      this.saveAdapter &&
      options.autoRetry !== false &&
      typeof globalThis.addEventListener === 'function'
    ) {
      const handleOnline = () => {
        void this.retrySave().catch((error) => this.reportError(error, 'save'))
      }
      globalThis.addEventListener('online', handleOnline)
      this.removeOnlineListener = () =>
        globalThis.removeEventListener('online', handleOnline)
    }

    this.ready = this.hydrate().then(() => this)
  }

  public get state(): WizardState<TValues> {
    return this.store.get()
  }

  public get values(): TValues {
    return this.state.values
  }

  public subscribe(
    listener: (state: WizardState<TValues>) => void,
  ): Subscription {
    return this.store.subscribe(listener)
  }

  public getSnapshot(): WizardState<TValues> {
    return this.store.get()
  }

  public updateValue<TKey extends keyof TValues & string>(
    key: TKey,
    value: TValues[TKey],
  ): void {
    this.patchValues({ [key]: value } as unknown as Partial<TValues>)
  }

  public patchValues(patch: Partial<TValues>): void {
    const previous = this.state
    const patchRecord = patch as WizardValues
    const changedKeys = Object.keys(patchRecord).filter(
      (key) => !Object.is(previous.values[key], patchRecord[key]),
    )
    if (changedKeys.length === 0) {
      return
    }

    const clock = previous.clock + 1
    const time = this.now()
    const vector = {
      ...previous.vector,
      [this.clientId]: (previous.vector[this.clientId] ?? 0) + 1,
    }
    const stamps = { ...previous.stamps }
    for (const key of changedKeys) {
      stamps[key] = { logical: clock, time, clientId: this.clientId }
    }

    this.commit({
      ...previous,
      values: { ...previous.values, ...patch },
      clock,
      vector,
      stamps,
      updatedAt: time,
    })
  }

  public setStep(step: number): void {
    const target = clampStep(step, this.totalSteps)
    const previous = this.state
    if (
      previous.step === target &&
      previous.stamps[STEP_STAMP_KEY]?.clientId === this.clientId
    ) {
      return
    }
    this.commitStep(
      target,
      previous.completedSteps,
      addUniqueNumber(previous.visitedSteps, target),
    )
  }

  public nextStep(): void {
    const previous = this.state
    const current = clampStep(previous.step, this.totalSteps)
    const target = clampStep(current + 1, this.totalSteps)
    if (target === current) {
      return
    }
    this.commitStep(
      target,
      addUniqueNumber(previous.completedSteps, current),
      addUniqueNumber(previous.visitedSteps, target),
    )
  }

  public previousStep(): void {
    const previous = this.state
    const current = clampStep(previous.step, this.totalSteps)
    const target = clampStep(current - 1, this.totalSteps)
    if (target === current) {
      return
    }
    this.commitStep(
      target,
      previous.completedSteps,
      addUniqueNumber(previous.visitedSteps, target),
    )
  }

  public completeStep(step: number = this.state.step): void {
    const target = clampStep(step, this.totalSteps)
    const previous = this.state
    const completedSteps = addUniqueNumber(previous.completedSteps, target)
    if (completedSteps.length === previous.completedSteps.length) {
      return
    }
    this.commit({ ...previous, completedSteps })
  }

  public async pull(): Promise<boolean> {
    if (!this.storage) {
      return false
    }
    let raw: string | null
    try {
      raw = await this.storage.getItem(this.storageKey)
    } catch (error) {
      this.reportError(error, 'hydrate')
      return false
    }
    if (raw === null) {
      return false
    }
    this.applyRemoteMessage(raw)
    return true
  }

  public receiveEnvelope(envelope: WizardEnvelope<TValues> | string): boolean {
    return this.applyRemoteMessage(envelope)
  }

  public async save(
    options: WizardFlushOptions = {},
  ): Promise<WizardSaveResult<TValues>> {
    if (!this.saveAdapter) {
      throw new Error(
        'WizardSession.save requires a save adapter in options.save',
      )
    }

    await this.pull()
    const current = this.state
    const now = this.now()
    const entry: WizardSaveEntry<TValues> = {
      id: createId('wiz_save'),
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      attempts: 0,
      payload: {
        key: this.options.key,
        step: current.step,
        values: cloneJson(current.values),
        clock: current.clock,
        stamps: cloneJson(current.stamps),
        vector: cloneJson(current.vector),
      },
    }

    this.commit({
      ...current,
      outbox: [...current.outbox, entry],
      save: { status: 'saving', updatedAt: now, entryId: entry.id },
    })

    await this.flushOutbox(options)
    const completedEntry = this.state.outbox.find(
      (candidate) => candidate.id === entry.id,
    )
    if (!completedEntry) {
      return { ok: true, entryId: entry.id }
    }
    return {
      ok: false,
      entryId: entry.id,
      error: completedEntry.lastError ?? 'Wizard save could not be completed',
      entry: completedEntry,
    }
  }

  public flushOutbox(options: WizardFlushOptions = {}): Promise<void> {
    const previousChain = this.flushChain
    const currentChain = previousChain.then(() =>
      this.processOutbox(options.signal),
    )
    this.flushChain = currentChain.catch(() => {})
    return currentChain
  }

  public async retrySave(): Promise<void> {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
    const previous = this.state
    const hasFailedEntry = previous.outbox.some(
      (entry) => entry.status === 'failed',
    )
    if (hasFailedEntry) {
      const outbox = previous.outbox.map((entry) =>
        entry.status === 'failed'
          ? { ...entry, status: 'queued' as const, nextRetryAt: undefined }
          : entry,
      )
      this.commit({
        ...previous,
        outbox,
        save:
          previous.save.status === 'error'
            ? { ...previous.save, status: 'saving', updatedAt: this.now() }
            : previous.save,
      })
    }
    await this.flushOutbox()
  }

  public destroy(): void {
    this.destroyed = true
    this.unsubscribeTransport?.()
    this.removeOnlineListener?.()
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  private commitStep(
    target: number,
    completedSteps: Array<number>,
    visitedSteps: Array<number>,
  ): void {
    const previous = this.state
    const clock = previous.clock + 1
    const time = this.now()
    const stamp: WizardFieldStamp = {
      logical: clock,
      time,
      clientId: this.clientId,
    }
    this.commit({
      ...previous,
      step: target,
      completedSteps,
      visitedSteps,
      clock,
      vector: {
        ...previous.vector,
        [this.clientId]: (previous.vector[this.clientId] ?? 0) + 1,
      },
      stamps: { ...previous.stamps, [STEP_STAMP_KEY]: stamp },
      updatedAt: time,
    })
  }

  private prepareEnvelope(next: WizardState<TValues>): WizardEnvelope<TValues> {
    const state: WizardState<TValues> = {
      ...next,
      schemaVersion: WIZARD_DRAFT_SCHEMA_VERSION,
      writerClientId: this.clientId,
      updatedAt: this.now(),
      recovery: undefined,
    }
    return {
      format: WIZARD_DRAFT_FORMAT,
      schemaVersion: WIZARD_DRAFT_SCHEMA_VERSION,
      id: createId('env'),
      writtenAt: state.updatedAt,
      writerClientId: this.clientId,
      state,
    }
  }

  private commit(next: WizardState<TValues>): void {
    if (this.destroyed) {
      return
    }
    if (!this.hydrationComplete) {
      this.hasPreHydrationUpdate = true
    }
    const envelope = this.prepareEnvelope(next)
    this.store.setState(() => envelope.state)
    if (this.options.autoPersist !== false) {
      this.writeEnvelope(envelope)
    }
  }

  private writeEnvelope(envelope: WizardEnvelope<TValues>): void {
    if (!this.storage) {
      void this.publishEnvelope(envelope)
      return
    }
    const serialized = JSON.stringify(envelope)
    let result: unknown
    try {
      result = this.storage.setItem(this.storageKey, serialized)
    } catch (error) {
      this.handlePersistError(error)
      return
    }
    if (isPromiseLike<void>(result)) {
      void result.then(
        () => {
          this.markStorageReady()
          return this.publishEnvelope(envelope)
        },
        (error: unknown) => this.handlePersistError(error),
      )
      return
    }
    this.markStorageReady()
    void this.publishEnvelope(envelope)
  }

  private markStorageReady(): void {
    if (this.state.storage.status === 'error') {
      this.store.setState((previous) => ({
        ...previous,
        storage: { status: 'ready', updatedAt: this.now() },
      }))
    }
  }

  private handlePersistError(error: unknown): void {
    this.reportError(error, 'persist')
    this.store.setState((previous) => ({
      ...previous,
      storage: {
        status: 'error',
        updatedAt: this.now(),
        error: errorMessage(error),
      },
    }))
  }

  private async publishEnvelope(
    envelope: WizardEnvelope<TValues>,
  ): Promise<void> {
    if (!this.transport?.publish) {
      return
    }
    try {
      await this.transport.publish(envelope)
    } catch (error) {
      this.reportError(error, 'transport')
    }
  }

  private async hydrate(): Promise<void> {
    if (!this.storage) {
      return
    }
    let raw: string | null
    try {
      raw = await this.storage.getItem(this.storageKey)
    } catch (error) {
      this.reportError(error, 'hydrate')
      this.store.setState((previous) => ({
        ...previous,
        recovery: {
          kind: 'unreadable',
          message: `Unable to read wizard draft: ${errorMessage(error)}`,
          at: this.now(),
        },
      }))
      return
    }
    if (raw === null) {
      return
    }
    const decoded = decodeWizardDraft<TValues>(raw, {
      key: this.storageKey,
      initialValues: this.options.initialValues,
      totalSteps: this.totalSteps,
      now: this.now,
      migrations: this.options.migrations,
      migrate: this.options.migrate,
    })
    if (decoded.quarantineRaw !== undefined) {
      await this.quarantineRaw(decoded.quarantineRaw)
    }
    if (decoded.state.recovery?.kind === 'migration-failed') {
      this.reportError(new Error(decoded.state.recovery.message), 'migrate')
    } else if (
      decoded.state.recovery?.kind === 'unreadable' ||
      decoded.state.recovery?.kind === 'unsupported'
    ) {
      this.reportError(new Error(decoded.state.recovery.message), 'hydrate')
    }
    for (const entry of decoded.state.outbox) {
      if (entry.status === 'sending' || entry.status === 'failed') {
        entry.status = 'queued'
        entry.nextRetryAt = undefined
      }
    }
    const hydratedState: WizardState<TValues> = {
      ...decoded.state,
      storage: { status: 'ready', updatedAt: this.now() },
    }
    const mergedState = mergeWizardStates(this.state, hydratedState)
    mergedState.storage = { status: 'ready', updatedAt: this.now() }
    const nextState = this.hasPreHydrationUpdate ? mergedState : hydratedState
    nextState.storage = { status: 'ready', updatedAt: this.now() }
    this.store.setState(() => nextState)
    this.hydrationComplete = true

    if (
      this.saveAdapter &&
      this.options.autoRetry !== false &&
      nextState.outbox.length > 0
    ) {
      void this.flushOutbox().catch((error) => this.reportError(error, 'save'))
    }
  }

  private async quarantineRaw(raw: string): Promise<void> {
    if (!this.storage?.setItem) {
      return
    }
    const quarantineKey = `${this.storageKey}:quarantine:${this.now()}`
    try {
      await this.storage.setItem(quarantineKey, raw)
      this.store.setState((previous) =>
        previous.recovery
          ? { ...previous, recovery: { ...previous.recovery, quarantineKey } }
          : previous,
      )
    } catch (error) {
      this.reportError(error, 'hydrate')
    }
  }

  private applyRemoteMessage(message: unknown): boolean {
    const decoded = decodeWizardDraft<TValues>(message, {
      key: this.storageKey,
      initialValues: this.options.initialValues,
      totalSteps: this.totalSteps,
      now: this.now,
      migrations: this.options.migrations,
      migrate: this.options.migrate,
    })
    if (decoded.quarantineRaw !== undefined) {
      void this.quarantineRaw(decoded.quarantineRaw)
      return false
    }
    const remoteWriter =
      decoded.envelope?.writerClientId ?? decoded.state.writerClientId
    if (remoteWriter === this.clientId) {
      return false
    }
    if (!this.hydrationComplete) {
      this.hasPreHydrationUpdate = true
    }

    const merged = mergeWizardStates(this.state, decoded.state)
    if (
      getWizardSemanticSignature(this.state) ===
      getWizardSemanticSignature(merged)
    ) {
      this.store.setState(() => merged)
      return true
    }

    const envelope = this.prepareEnvelope(merged)
    this.store.setState(() => envelope.state)
    this.writeEnvelope(envelope)
    return true
  }

  private async processOutbox(signal?: AbortSignal): Promise<void> {
    while (!this.destroyed) {
      const now = this.now()
      const entry = this.state.outbox.find((candidate) => {
        if (candidate.status === 'sending') {
          return false
        }
        if (candidate.status === 'queued') {
          return true
        }
        return (
          candidate.nextRetryAt !== undefined && candidate.nextRetryAt <= now
        )
      })
      if (!entry) {
        return
      }
      await this.processEntry(entry.id, signal)
    }
  }

  private async processEntry(
    entryId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const current = this.state.outbox.find((entry) => entry.id === entryId)
    if (!current || current.status === 'sending') {
      return
    }

    const startedAt = this.now()
    const sendingEntry: WizardSaveEntry<TValues> = {
      ...current,
      status: 'sending',
      attempts: current.attempts + 1,
      updatedAt: startedAt,
      nextRetryAt: undefined,
      lastError: undefined,
    }
    this.commit({
      ...this.state,
      outbox: this.state.outbox.map((entry) =>
        entry.id === entryId ? sendingEntry : entry,
      ),
      save: { status: 'saving', updatedAt: startedAt, entryId },
    })

    try {
      await this.saveAdapter?.(sendingEntry, signal)
    } catch (error) {
      const message = errorMessage(error)
      const failedAt = this.now()
      const retryDelay = this.retryDelayForAttempt(sendingEntry.attempts)
      const canScheduleRetry =
        this.options.autoRetry !== false && !signal?.aborted
      const failedEntry: WizardSaveEntry<TValues> = {
        ...sendingEntry,
        status: 'failed',
        updatedAt: failedAt,
        lastError: message,
        nextRetryAt: canScheduleRetry ? failedAt + retryDelay : undefined,
      }
      this.commit({
        ...this.state,
        outbox: this.state.outbox.map((entry) =>
          entry.id === entryId ? failedEntry : entry,
        ),
        save: { status: 'error', updatedAt: failedAt, entryId, error: message },
      })
      this.reportError(error, 'save')
      if (canScheduleRetry && failedEntry.nextRetryAt !== undefined) {
        this.scheduleRetry(failedEntry.nextRetryAt)
      }
      return
    }

    const savedAt = this.now()
    this.commit({
      ...this.state,
      outbox: this.state.outbox.filter((entry) => entry.id !== entryId),
      completedSaveIds: [
        entryId,
        ...this.state.completedSaveIds.filter((id) => id !== entryId),
      ].slice(0, MAX_COMPLETED_SAVE_IDS),
      save: { status: 'saved', updatedAt: savedAt, entryId },
    })
  }

  private retryDelayForAttempt(attempt: number): number {
    const baseDelay =
      typeof this.options.retryDelayMs === 'function'
        ? this.options.retryDelayMs(attempt)
        : (this.options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS)
    const maximum = this.options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS
    return Math.max(
      0,
      Math.min(baseDelay * 2 ** Math.max(0, attempt - 1), maximum),
    )
  }

  private scheduleRetry(retryAt: number): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
    }
    const delay = Math.max(0, retryAt - this.now())
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.retrySave().catch((error) => this.reportError(error, 'save'))
    }, delay)
  }

  private reportError(
    error: unknown,
    phase: WizardErrorContext['phase'],
  ): void {
    this.options.onError?.(error, { phase, key: this.storageKey })
  }
}

export async function createWizardSession<TValues extends WizardValues>(
  options: WizardSessionOptions<TValues>,
): Promise<WizardSession<TValues>> {
  const session = new WizardSession<TValues>(options)
  await session.ready
  return session
}
