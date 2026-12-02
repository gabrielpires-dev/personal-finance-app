import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  runTransaction,
  writeBatch,
  type Firestore,
} from 'firebase/firestore'
import { FinanceConflictError, firestore as firebaseDb } from '@/auth/firebase'

/** Coleções tipadas — um doc por registro (e docs fixos para settings/meta/goal). */
export const FINANCE_COLLECTIONS = [
  'categories',
  'transactions',
  'settlements',
  'recurrences',
  'creditCards',
  'purchases',
  'installmentGroups',
  'parties',
  'banks',
  'bankTransfers',
  'bankBalances',
  'listOrders',
  'investments',
  'investmentGoal',
  'settings',
] as const

export type FinanceCollection = (typeof FINANCE_COLLECTIONS)[number]

export type FinanceSnapshotData = {
  revision: number
  categories: Array<Record<string, unknown> & { id: string }>
  transactions: Array<Record<string, unknown> & { id: string }>
  settlements: Array<Record<string, unknown> & { id: string }>
  recurrences: Array<Record<string, unknown> & { id: string }>
  creditCards: Array<Record<string, unknown> & { id: string }>
  purchases: Array<Record<string, unknown> & { id: string }>
  installmentGroups: Array<Record<string, unknown> & { id: string }>
  parties: Array<Record<string, unknown> & { id: string }>
  banks: Array<Record<string, unknown> & { id: string }>
  bankTransfers: Array<Record<string, unknown> & { id: string }>
  bankBalances: Array<Record<string, unknown> & { id: string }>
  listOrders: Array<Record<string, unknown> & { id: string }>
  investments: Array<Record<string, unknown> & { id: string }>
  investmentGoal: (Record<string, unknown> & { id: string }) | null
  settings: (Record<string, unknown> & { id: string }) | null
}

export type DirtyUpsert = { collection: FinanceCollection; id: string; data: Record<string, unknown> }
export type DirtyDelete = { collection: FinanceCollection; id: string }

const META_COLLECTION = 'finance_meta'
const META_ID = 'current'
const BATCH_LIMIT = 400

function requireDb(): Firestore {
  if (!firebaseDb) throw new Error('O Firestore ainda não está configurado.')
  return firebaseDb
}

function collectionName(key: FinanceCollection) {
  return `finance_${key}`
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

async function readMeta(db: Firestore) {
  const ref = doc(db, META_COLLECTION, META_ID)
  let snap
  try {
    snap = await getDocFromServer(ref)
  } catch {
    snap = await getDoc(ref)
  }
  if (!snap.exists()) return { revision: 0, store: 'monolith' as const }
  const data = snap.data() as { revision?: number; store?: string }
  return {
    revision: typeof data.revision === 'number' && Number.isFinite(data.revision) ? data.revision : 0,
    store: data.store === 'collections' ? ('collections' as const) : ('monolith' as const),
  }
}

async function listCollection(db: Firestore, key: FinanceCollection) {
  const snap = await getDocs(collection(db, collectionName(key)))
  return snap.docs.map((item) => {
    const data = item.data() as Record<string, unknown>
    return { ...data, id: typeof data.id === 'string' ? data.id : item.id }
  })
}

export async function loadFinanceCollections(): Promise<FinanceSnapshotData | null> {
  const db = requireDb()
  const meta = await readMeta(db)
  if (meta.store !== 'collections') return null

  const entries = await Promise.all(FINANCE_COLLECTIONS.map(async (key) => [key, await listCollection(db, key)] as const))
  const bags = Object.fromEntries(entries) as Record<FinanceCollection, Array<Record<string, unknown> & { id: string }>>

  return {
    revision: meta.revision,
    categories: bags.categories,
    transactions: bags.transactions,
    settlements: bags.settlements,
    recurrences: bags.recurrences,
    creditCards: bags.creditCards,
    purchases: bags.purchases,
    installmentGroups: bags.installmentGroups,
    parties: bags.parties,
    banks: bags.banks,
    bankTransfers: bags.bankTransfers,
    bankBalances: bags.bankBalances,
    listOrders: bags.listOrders,
    investments: bags.investments,
    investmentGoal: bags.investmentGoal[0] ?? null,
    settings: bags.settings[0] ?? null,
  }
}

async function commitBatches(db: Firestore, ops: Array<(batch: ReturnType<typeof writeBatch>) => void>) {
  for (let index = 0; index < ops.length; index += BATCH_LIMIT) {
    const slice = ops.slice(index, index + BATCH_LIMIT)
    const batch = writeBatch(db)
    for (const apply of slice) apply(batch)
    await batch.commit()
  }
}

/** Migra o documento único legado → collections. Idempotente se já migrado. */
export async function migrateMonolithToCollections(monolith: Record<string, unknown>) {
  const db = requireDb()
  const meta = await readMeta(db)
  if (meta.store === 'collections') return meta.revision

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = []
  for (const key of FINANCE_COLLECTIONS) {
    if (key === 'investmentGoal') {
      const goal = monolith.investmentGoal
      if (goal && typeof goal === 'object' && !Array.isArray(goal) && typeof (goal as { id?: unknown }).id === 'string') {
        const row = plain(goal as Record<string, unknown> & { id: string })
        ops.push((batch) => batch.set(doc(db, collectionName(key), row.id), row))
      }
      continue
    }
    if (key === 'settings') {
      const settings = monolith.settings
      if (settings && typeof settings === 'object' && !Array.isArray(settings) && typeof (settings as { id?: unknown }).id === 'string') {
        const row = plain(settings as Record<string, unknown> & { id: string })
        ops.push((batch) => batch.set(doc(db, collectionName(key), row.id), row))
      }
      continue
    }
    const rows = Array.isArray(monolith[key]) ? (monolith[key] as Array<Record<string, unknown>>) : []
    for (const row of rows) {
      if (!row || typeof row.id !== 'string') continue
      const id = row.id
      const data = plain({ ...row, id })
      ops.push((batch) => batch.set(doc(db, collectionName(key), id), data))
    }
  }

  const revision = typeof monolith.revision === 'number' && Number.isFinite(monolith.revision) ? monolith.revision : 0
  ops.push((batch) =>
    batch.set(doc(db, META_COLLECTION, META_ID), {
      store: 'collections',
      revision,
      migratedAt: new Date().toISOString(),
    }),
  )

  await commitBatches(db, ops)

  // Marca o doc legado para clientes antigos/ferramentas saberem que a store mudou.
  // O JSON completo permanece como snapshot pré-migração (não é mais atualizado).
  try {
    const legacy = doc(db, 'finance', 'database')
    const batch = writeBatch(db)
    batch.set(
      legacy,
      {
        store: 'collections',
        revision,
        migratedAt: new Date().toISOString(),
        note: 'Dados ativos estão em finance_* + finance_meta/current. Este doc é só legado.',
      },
      { merge: true },
    )
    await batch.commit()
  } catch {
    // Migração já concluiu; falha ao marcar o legado não bloqueia.
  }

  return revision
}

/**
 * Aplica só upserts/deletes pendentes e sobe a revisão do meta.
 * Se outra aba já avançou a revisão, lança FinanceConflictError.
 * Importante: grava só os docs sujos — uma aba atrasada não reescreve o banco inteiro.
 * Edits pequenos vão numa transaction atômica (meta + docs). Volumes grandes: meta primeiro + batches.
 */
export async function flushFinanceChanges(input: {
  expectedRevision: number
  upserts: DirtyUpsert[]
  deletes: DirtyDelete[]
}) {
  const db = requireDb()
  const metaRef = doc(db, META_COLLECTION, META_ID)
  const totalOps = input.upserts.length + input.deletes.length

  if (totalOps <= BATCH_LIMIT) {
    return runTransaction(db, async (transaction) => {
      const metaSnap = await transaction.get(metaRef)
      if (!metaSnap.exists() || (metaSnap.data() as { store?: string }).store !== 'collections') {
        throw new Error('O banco em collections ainda não foi migrado.')
      }
      const remoteRevision = Number((metaSnap.data() as { revision?: number }).revision ?? 0)
      if (remoteRevision !== input.expectedRevision) {
        throw new FinanceConflictError()
      }
      const revision = remoteRevision + 1
      for (const item of input.deletes) {
        transaction.delete(doc(db, collectionName(item.collection), item.id))
      }
      for (const item of input.upserts) {
        const data = plain({ ...item.data, id: item.id })
        transaction.set(doc(db, collectionName(item.collection), item.id), data)
      }
      transaction.set(
        metaRef,
        {
          store: 'collections',
          revision,
          updatedAt: new Date().toISOString(),
        },
        { merge: true },
      )
      return revision
    })
  }

  const nextRevision = await runTransaction(db, async (transaction) => {
    const metaSnap = await transaction.get(metaRef)
    if (!metaSnap.exists() || (metaSnap.data() as { store?: string }).store !== 'collections') {
      throw new Error('O banco em collections ainda não foi migrado.')
    }
    const remoteRevision = Number((metaSnap.data() as { revision?: number }).revision ?? 0)
    if (remoteRevision !== input.expectedRevision) {
      throw new FinanceConflictError()
    }
    const revision = remoteRevision + 1
    transaction.set(
      metaRef,
      {
        store: 'collections',
        revision,
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    )
    return revision
  })

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = []
  for (const item of input.deletes) {
    ops.push((batch) => batch.delete(doc(db, collectionName(item.collection), item.id)))
  }
  for (const item of input.upserts) {
    const data = plain({ ...item.data, id: item.id })
    ops.push((batch) => batch.set(doc(db, collectionName(item.collection), item.id), data))
  }
  await commitBatches(db, ops)
  return nextRevision
}

export async function clearFinanceCollections() {
  const db = requireDb()
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = []
  for (const key of FINANCE_COLLECTIONS) {
    const rows = await listCollection(db, key)
    for (const row of rows) {
      ops.push((batch) => batch.delete(doc(db, collectionName(key), row.id)))
    }
  }
  ops.push((batch) =>
    batch.set(doc(db, META_COLLECTION, META_ID), {
      store: 'collections',
      revision: 0,
      clearedAt: new Date().toISOString(),
    }),
  )
  await commitBatches(db, ops)
}
