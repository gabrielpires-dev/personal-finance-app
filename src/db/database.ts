import Dexie from 'dexie'
import { authFetch } from '@/auth/api'
import { isFinanceConflictError, readFinanceDocument, usesFirebase } from '@/auth/firebase'
import {
  clearFinanceCollections,
  flushFinanceChanges,
  loadFinanceCollections,
  migrateMonolithToCollections,
  type DirtyDelete,
  type DirtyUpsert,
  type FinanceCollection,
} from '@/db/firestore-collections'

const SYNC_CHANNEL = 'pf-finance-sync'

export interface MemoryTable<T extends { id: string }> {
  toArray(): Promise<T[]>
  get(id: string): Promise<T | undefined>
  add(row: T): Promise<void>
  bulkAdd(rows: T[]): Promise<void>
  update(id: string, patch: Partial<T>): Promise<void>
  put(row: T): Promise<void>
  delete(id: string): Promise<void>
  count(): Promise<number>
  clear(): Promise<void>
  filter(predicate: (item: T) => boolean): MemoryQuery<T>
  where<K extends keyof T>(field: K): { equals(value: T[K]): MemoryQuery<T> }
}

export interface MemoryQuery<T> {
  toArray(): Promise<T[]>
  count(): Promise<number>
  delete(): Promise<void>
}

interface DatabaseFile {
  revision?: number
  categories: unknown[]
  transactions: unknown[]
  settlements: unknown[]
  recurrences: unknown[]
  creditCards: unknown[]
  purchases: unknown[]
  installmentGroups: unknown[]
  parties: unknown[]
  banks: unknown[]
  bankTransfers: unknown[]
  bankBalances: unknown[]
  listOrders: unknown[]
  investments: unknown[]
  investmentGoal: unknown
  settings: unknown
}

function notifyOtherTabs(revision: number) {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(SYNC_CHANNEL)
    channel.postMessage({ type: 'saved', revision })
    channel.close()
  } catch {
    // ignore
  }
}

export function listenFinanceSync(onRemoteSave: (revision: number) => void) {
  if (typeof BroadcastChannel === 'undefined') return () => undefined
  const channel = new BroadcastChannel(SYNC_CHANNEL)
  channel.onmessage = (event: MessageEvent<{ type?: string; revision?: number }>) => {
    if (event.data?.type === 'saved' && typeof event.data.revision === 'number') {
      onRemoteSave(event.data.revision)
    }
  }
  return () => channel.close()
}

function copy<T>(row: T): T {
  return { ...row }
}

type Track = {
  upsert: (collection: FinanceCollection, row: { id: string } & Record<string, unknown>) => void
  remove: (collection: FinanceCollection, id: string) => void
}

class Table<T extends { id: string }> implements MemoryTable<T> {
  rows: T[] = []

  constructor(
    private readonly collection: FinanceCollection,
    private readonly track: Track,
    private readonly touch: () => Promise<void>,
  ) {}

  async toArray() {
    return this.list().map(copy)
  }

  private list() {
    if (!Array.isArray(this.rows)) this.rows = []
    return this.rows
  }

  async get(id: string) {
    const row = this.list().find((item) => item.id === id)
    return row ? copy(row) : undefined
  }

  async add(row: T) {
    const rows = this.list()
    rows.push(copy(row))
    this.track.upsert(this.collection, row as T & Record<string, unknown>)
    try {
      await this.touch()
    } catch (error) {
      if (!isFinanceConflictError(error)) this.rows = rows.filter((item) => item.id !== row.id)
      throw error
    }
  }

  async bulkAdd(rows: T[]) {
    const incoming = (rows ?? []).map(copy)
    if (!incoming.length) return
    const ids = new Set(incoming.map((item) => item.id))
    this.list().push(...incoming)
    for (const row of incoming) this.track.upsert(this.collection, row as T & Record<string, unknown>)
    try {
      await this.touch()
    } catch (error) {
      if (!isFinanceConflictError(error)) this.rows = this.list().filter((item) => !ids.has(item.id))
      throw error
    }
  }

  async update(id: string, patch: Partial<T>) {
    const row = this.list().find((item) => item.id === id)
    if (!row) return
    const previous = copy(row)
    Object.assign(row, patch)
    this.track.upsert(this.collection, row as T & Record<string, unknown>)
    try {
      await this.touch()
    } catch (error) {
      if (!isFinanceConflictError(error)) Object.assign(row, previous)
      throw error
    }
  }

  async put(row: T) {
    const rows = this.list()
    const index = rows.findIndex((item) => item.id === row.id)
    const previous = index === -1 ? null : copy(rows[index])
    if (index === -1) rows.push(copy(row))
    else rows[index] = copy(row)
    this.track.upsert(this.collection, row as T & Record<string, unknown>)
    try {
      await this.touch()
    } catch (error) {
      if (!isFinanceConflictError(error)) {
        if (previous == null) this.rows = rows.filter((item) => item.id !== row.id)
        else rows[index] = previous
      }
      throw error
    }
  }

  async delete(id: string) {
    const rows = this.list()
    const previous = rows.find((item) => item.id === id)
    this.rows = rows.filter((item) => item.id !== id)
    if (!previous) return
    this.track.remove(this.collection, id)
    try {
      await this.touch()
    } catch (error) {
      if (!isFinanceConflictError(error)) this.list().push(previous)
      throw error
    }
  }

  async count() {
    return this.list().length
  }

  async clear() {
    const ids = this.list().map((item) => item.id)
    this.rows = []
    for (const id of ids) this.track.remove(this.collection, id)
    await this.touch()
  }

  filter(predicate: (item: T) => boolean): MemoryQuery<T> {
    return {
      toArray: async () => this.list().filter(predicate).map(copy),
      count: async () => this.list().filter(predicate).length,
      delete: async () => {
        const removing = this.list().filter(predicate)
        this.rows = this.list().filter((item) => !predicate(item))
        for (const row of removing) this.track.remove(this.collection, row.id)
        await this.touch()
      },
    }
  }

  where<K extends keyof T>(field: K) {
    return {
      equals: (value: T[K]) => this.filter((item) => item[field] === value),
    }
  }
}

function table<T extends { id: string }>(collection: FinanceCollection, track: Track, touch: () => Promise<void>) {
  return new Table<T>(collection, track, touch)
}

class FinanceDatabase {
  txDepth = 0
  hydrating = false
  opened = false
  revision = 0
  private store: 'monolith' | 'collections' = 'monolith'
  private pendingUpserts = new Map<string, DirtyUpsert>()
  private pendingDeletes = new Map<string, DirtyDelete>()

  private readonly track: Track = {
    upsert: (collection, row) => {
      if (this.hydrating) return
      const key = `${collection}:${row.id}`
      this.pendingDeletes.delete(key)
      this.pendingUpserts.set(key, { collection, id: row.id, data: { ...row } })
    },
    remove: (collection, id) => {
      if (this.hydrating) return
      const key = `${collection}:${id}`
      this.pendingUpserts.delete(key)
      this.pendingDeletes.set(key, { collection, id })
    },
  }

  categories = table<import('@/domain/types').Category>('categories', this.track, () => this.touch())
  transactions = table<import('@/domain/types').Transaction>('transactions', this.track, () => this.touch())
  settlements = table<import('@/domain/types').Settlement>('settlements', this.track, () => this.touch())
  recurrences = table<import('@/domain/types').Recurrence>('recurrences', this.track, () => this.touch())
  creditCards = table<import('@/domain/types').CreditCard>('creditCards', this.track, () => this.touch())
  purchases = table<import('@/domain/types').CreditCardPurchase>('purchases', this.track, () => this.touch())
  installmentGroups = table<import('@/domain/types').InstallmentGroup>('installmentGroups', this.track, () => this.touch())
  parties = table<import('@/domain/types').Party>('parties', this.track, () => this.touch())
  banks = table<import('@/domain/types').BankAccount>('banks', this.track, () => this.touch())
  bankTransfers = table<import('@/domain/types').BankTransfer>('bankTransfers', this.track, () => this.touch())
  bankBalances = table<import('@/domain/types').BankBalance>('bankBalances', this.track, () => this.touch())
  listOrders = table<import('@/domain/types').ListOrder>('listOrders', this.track, () => this.touch())
  investments = table<import('@/domain/types').InvestmentHolding>('investments', this.track, () => this.touch())
  investmentGoal = table<import('@/domain/types').InvestmentGoal>('investmentGoal', this.track, () => this.touch())
  settings = table<import('@/domain/types').AppSettings>('settings', this.track, () => this.touch())

  snapshot(): DatabaseFile {
    return {
      revision: this.revision,
      categories: this.categories.rows,
      transactions: this.transactions.rows,
      settlements: this.settlements.rows,
      recurrences: this.recurrences.rows,
      creditCards: this.creditCards.rows,
      purchases: this.purchases.rows,
      installmentGroups: this.installmentGroups.rows,
      parties: this.parties.rows,
      banks: this.banks.rows,
      bankTransfers: this.bankTransfers.rows,
      bankBalances: this.bankBalances.rows,
      listOrders: this.listOrders.rows,
      investments: this.investments.rows,
      investmentGoal: this.investmentGoal.rows[0] ?? null,
      settings: this.settings.rows[0] ?? null,
    }
  }

  private restore(data: DatabaseFile) {
    const base = emptyDatabaseFile()
    const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : [])
    this.revision = typeof data.revision === 'number' && Number.isFinite(data.revision) ? data.revision : 0
    this.pendingUpserts.clear()
    this.pendingDeletes.clear()
    this.categories.rows = list(data.categories ?? base.categories)
    this.transactions.rows = list(data.transactions ?? base.transactions)
    this.settlements.rows = list(data.settlements ?? base.settlements)
    this.recurrences.rows = list(data.recurrences ?? base.recurrences)
    this.creditCards.rows = list(data.creditCards ?? base.creditCards)
    this.purchases.rows = list(data.purchases ?? base.purchases)
    this.installmentGroups.rows = list(data.installmentGroups ?? base.installmentGroups)
    this.parties.rows = list(data.parties ?? base.parties)
    this.banks.rows = list(data.banks ?? base.banks)
    this.bankTransfers.rows = list(data.bankTransfers ?? base.bankTransfers)
    this.bankBalances.rows = list(data.bankBalances ?? base.bankBalances)
    this.listOrders.rows = list(data.listOrders ?? base.listOrders)
    this.investments.rows = list(data.investments ?? base.investments)
    this.investmentGoal.rows = data.investmentGoal
      ? [data.investmentGoal as (typeof this.investmentGoal.rows)[number]]
      : []
    this.settings.rows = data.settings ? [data.settings as (typeof this.settings.rows)[number]] : []
  }

  private async touch() {
    if (this.hydrating || this.txDepth > 0) return
    await this.save()
  }

  async save() {
    if (this.hydrating || this.txDepth > 0) return
    if (usesFirebase()) {
      if (this.store !== 'collections') {
        throw new Error('O banco ainda não foi migrado para collections. Recarregue a página.')
      }
      const upserts = [...this.pendingUpserts.values()]
      const deletes = [...this.pendingDeletes.values()]
      if (!upserts.length && !deletes.length) return
      try {
        this.revision = await flushFinanceChanges({
          expectedRevision: this.revision,
          upserts,
          deletes,
        })
        this.pendingUpserts.clear()
        this.pendingDeletes.clear()
        notifyOtherTabs(this.revision)
      } catch (error) {
        if (isFinanceConflictError(error)) {
          await this.refreshFromServer()
        }
        throw error
      }
      return
    }
    const response = await authFetch('/api/finance', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(this.snapshot()),
    })
    if (!response.ok) {
      const detail = await response.text()
      throw new Error(detail || 'Não foi possível gravar o banco no servidor.')
    }
    this.pendingUpserts.clear()
    this.pendingDeletes.clear()
  }

  /** Descarta o cache em memória e lê de novo do servidor. */
  async refreshFromServer() {
    this.opened = false
    await this.open()
  }

  async open() {
    if (this.opened) {
      this.ensureRows()
      return
    }
    try {
      if (usesFirebase()) {
        let data = await loadFinanceCollections()
        if (!data) {
          const monolith = (await readFinanceDocument()) ?? emptyDatabaseFile()
          await migrateMonolithToCollections(monolith as Record<string, unknown>)
          data = await loadFinanceCollections()
        }
        if (!data) throw new Error('Não foi possível carregar o banco do Firestore.')
        this.store = 'collections'
        this.hydrating = true
        try {
          this.restore(data as DatabaseFile)
          this.opened = true
        } finally {
          this.hydrating = false
        }
        return
      }
      this.store = 'monolith'
      const response = await authFetch('/api/finance', { headers: { Accept: 'application/json' } })
      const type = response.headers.get('content-type') ?? ''
      if (!response.ok || !type.includes('application/json')) {
        const detail = await response.text()
        throw new Error(detail.trim() || 'Não foi possível ler o banco no servidor.')
      }
      let data = (await response.json()) as DatabaseFile
      let migrated = false
      if (isEmptyDatabase(data)) {
        const legacy = await readLegacyDatabase()
        if (legacy) {
          data = legacy
          migrated = true
        }
      }
      this.hydrating = true
      try {
        this.restore(data)
        this.opened = true
      } finally {
        this.hydrating = false
      }
      if (migrated) {
        await this.save()
        indexedDB.deleteDatabase('personal-finance')
      }
    } catch (error) {
      this.opened = false
      this.hydrating = false
      this.ensureRows()
      throw error
    }
  }

  private ensureRows() {
    const tables = [
      this.categories,
      this.transactions,
      this.settlements,
      this.recurrences,
      this.creditCards,
      this.purchases,
      this.installmentGroups,
      this.parties,
      this.banks,
      this.bankTransfers,
      this.bankBalances,
      this.listOrders,
      this.investments,
      this.investmentGoal,
      this.settings,
    ]
    for (const item of tables) {
      if (!Array.isArray(item.rows)) item.rows = []
    }
  }

  async transaction(_mode: string, _tables: unknown, action: () => Promise<void>) {
    this.txDepth += 1
    const backup = structuredClone(this.snapshot())
    const upsertBackup = new Map(this.pendingUpserts)
    const deleteBackup = new Map(this.pendingDeletes)
    try {
      await action()
    } catch (error) {
      this.restore(backup)
      this.pendingUpserts = upsertBackup
      this.pendingDeletes = deleteBackup
      throw error
    } finally {
      this.txDepth -= 1
    }
    if (this.txDepth === 0) await this.save()
  }

  /** Apaga todas as collections no Firestore e zera a memória (usado por limpar/importar). */
  async clearAllFirebaseCollections() {
    if (!usesFirebase()) return
    await clearFinanceCollections()
    this.hydrating = true
    try {
      this.restore(emptyDatabaseFile())
      this.store = 'collections'
      this.opened = true
    } finally {
      this.hydrating = false
    }
  }
}

export const db = new FinanceDatabase()

function emptyDatabaseFile(): DatabaseFile {
  return {
    revision: 0,
    categories: [],
    transactions: [],
    settlements: [],
    recurrences: [],
    creditCards: [],
    purchases: [],
    installmentGroups: [],
    parties: [],
    banks: [],
    bankTransfers: [],
    bankBalances: [],
    listOrders: [],
    investments: [],
    investmentGoal: null,
    settings: null,
  }
}

function isEmptyDatabase(data: DatabaseFile) {
  return (
    data.categories.length === 0 &&
    data.transactions.length === 0 &&
    data.settlements.length === 0 &&
    data.recurrences.length === 0 &&
    data.creditCards.length === 0 &&
    data.purchases.length === 0 &&
    data.installmentGroups.length === 0 &&
    data.parties.length === 0 &&
    data.settings == null
  )
}

async function readLegacyDatabase(): Promise<DatabaseFile | null> {
  if (typeof indexedDB === 'undefined') return null
  const legacy = new Dexie('personal-finance')
  legacy.version(1).stores({
    categories: 'id, kind, name',
    transactions: 'id, competence, kind, dueDate, recurrenceId, occurrenceKey, installmentGroupId',
    settlements: 'id, targetType, targetId, status',
    recurrences: 'id, active',
    creditCards: 'id, active',
    purchases: 'id, cardId, purchaseDate',
    installmentGroups: 'id',
    settings: 'id',
  })
  legacy.version(2).stores({
    parties: 'id, kind',
  })
  await legacy.open()
  const parties = legacy.tables.some((table) => table.name === 'parties') ? await legacy.table('parties').toArray() : []
  const settings = await legacy.table('settings').toArray()
  const data: DatabaseFile = {
    categories: await legacy.table('categories').toArray(),
    transactions: await legacy.table('transactions').toArray(),
    settlements: await legacy.table('settlements').toArray(),
    recurrences: await legacy.table('recurrences').toArray(),
    creditCards: await legacy.table('creditCards').toArray(),
    purchases: await legacy.table('purchases').toArray(),
    installmentGroups: await legacy.table('installmentGroups').toArray(),
    parties,
    banks: [],
    bankTransfers: [],
    bankBalances: [],
    listOrders: [],
    investments: [],
    investmentGoal: null,
    settings: settings[0] ?? null,
  }
  legacy.close()
  return isEmptyDatabase(data) ? null : data
}

export const databaseTables = [
  db.categories,
  db.transactions,
  db.settlements,
  db.recurrences,
  db.creditCards,
  db.purchases,
  db.installmentGroups,
  db.parties,
  db.banks,
  db.bankTransfers,
  db.bankBalances,
  db.listOrders,
  db.investments,
  db.investmentGoal,
  db.settings,
]
