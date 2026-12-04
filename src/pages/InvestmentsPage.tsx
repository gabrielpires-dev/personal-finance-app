import { useEffect, useMemo, useState } from 'react'
import { IsoDateField } from '@/components/finance/DateInput'
import { currentCompetence, formatDateBR, shiftCompetence } from '@/domain/dates'
import { institutionById } from '@/domain/institutions'
import { investmentGoalProgress, investmentInHandTotal, investmentProjectedTotal, isExpectedEntry } from '@/domain/investments'
import { centsToInput, parseMoneyInput } from '@/domain/money'
import type { BankAccount, InvestmentHolding, InvestmentKind } from '@/domain/types'
import * as finance from '@/db/finance-repository'
import { useFinance } from '@/state/FinanceContext'
import { BankMark, bankAccountLabel } from '@/components/finance/BankSelect'
import { competenceLabel } from '@/components/finance/CompetenceSwitcher'
import { Money } from '@/components/finance/Money'
import { MoneyInput } from '@/components/finance/MoneyInput'
import { Button } from '@/components/ui/button'
import { Field, TextInput } from '@/components/ui/field'
import { LimitedSelect } from '@/components/ui/limited-select'
import { cn } from '@/lib/cn'

interface HoldingDraft {
  kind: InvestmentKind
  bankId: string
  name: string
  description: string
  amount: string
  expectedEntry: boolean
  expectedCompetence: string
}

const emptyDraft = (kind: InvestmentKind, bankId = ''): HoldingDraft => ({
  kind,
  bankId,
  name: '',
  description: '',
  amount: '',
  expectedEntry: false,
  expectedCompetence: currentCompetence(),
})

export function InvestmentsPage() {
  const { snapshot, mutate } = useFinance()
  const [creating, setCreating] = useState<HoldingDraft | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<HoldingDraft>(emptyDraft('external'))
  const [goalAmount, setGoalAmount] = useState('')
  const [goalDate, setGoalDate] = useState('')
  const [editingGoal, setEditingGoal] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const holdings = snapshot?.investments ?? []
  const banks = useMemo(
    () => [...(snapshot?.banks ?? [])].filter((bank) => bank.active !== false).sort((a, b) => bankAccountLabel(a).localeCompare(bankAccountLabel(b), 'pt-BR')),
    [snapshot],
  )
  const goal = snapshot?.investmentGoal ?? null
  const progress = useMemo(() => investmentGoalProgress(holdings, goal), [holdings, goal])
  const inHandCents = investmentInHandTotal(holdings)
  const projectedCents = investmentProjectedTotal(holdings)
  const monthOptions = useMemo(() => {
    const anchor = currentCompetence()
    return Array.from({ length: 36 }, (_, index) => shiftCompetence(anchor, index - 6))
  }, [])

  useEffect(() => {
    if (!goal || editingGoal) return
    setGoalAmount(centsToInput(goal.targetCents))
    setGoalDate(goal.targetDate)
  }, [goal, editingGoal])

  if (!snapshot) return <p>Carregando investimentos...</p>

  async function saveHolding(id?: string) {
    const cents = parseMoneyInput(draft.amount)
    if (cents == null) throw new Error('Informe o valor do investimento.')
    await mutate(
      () =>
        finance.saveInvestment({
          id,
          kind: draft.kind,
          bankId: draft.kind === 'bank' ? draft.bankId : null,
          name: draft.name,
          description: draft.description,
          amountCents: cents,
          expectedEntry: draft.kind === 'external' ? draft.expectedEntry : false,
          expectedCompetence: draft.kind === 'external' && draft.expectedEntry ? draft.expectedCompetence : null,
        }),
      id ? 'Investimento atualizado.' : 'Investimento adicionado.',
    )
  }

  function startCreate(kind: InvestmentKind, bankId = '') {
    const next = emptyDraft(kind, bankId)
    setEditingId(null)
    setDraft(next)
    setCreating(next)
    setMessage(null)
  }

  function startEdit(holding: InvestmentHolding) {
    setCreating(null)
    setEditingId(holding.id)
    setDraft({
      kind: holding.kind,
      bankId: holding.bankId ?? '',
      name: holding.name,
      description: holding.description ?? '',
      amount: centsToInput(holding.amountCents),
      expectedEntry: holding.expectedEntry === true,
      expectedCompetence: holding.expectedCompetence || currentCompetence(),
    })
    setMessage(null)
  }

  const bankHoldings = holdings.filter((item) => item.kind === 'bank')
  const externalHoldings = holdings.filter((item) => item.kind === 'external')

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Investimentos</h1>
        <p className="mt-1 text-sm text-muted-foreground">Contas de investimento nos bancos e valores com terceiros.</p>
      </header>

      {message ? <p className="rounded-2xl bg-[#f8e8e8] px-4 py-3 text-sm text-expense">{message}</p> : null}

      <section className="rounded-3xl border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Meta</h2>
            <p className="mt-1 text-sm text-muted-foreground">Defina quanto quer juntar e até quando.</p>
          </div>
          <div className="text-right">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Na mão</p>
            <p className="mt-1 text-xl font-semibold">
              <Money cents={inHandCents} tone="income" />
            </p>
            {projectedCents > inHandCents ? (
              <>
                <p className="mt-1 text-sm text-muted-foreground">
                  Com previsão: <Money cents={projectedCents} />
                </p>
                {goal ? (
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {projectedCents >= goal.targetCents ? (
                      'Meta alcançada com previsão.'
                    ) : (
                      <>
                        Faltam <Money cents={goal.targetCents - projectedCents} /> com previsão
                      </>
                    )}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        {editingGoal || !goal ? (
          <form
            className="mt-4 grid gap-3 sm:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault()
              const cents = parseMoneyInput(goalAmount)
              if (!cents) {
                setMessage('Informe o valor da meta.')
                return
              }
              if (!goalDate) {
                setMessage('Informe a data da meta.')
                return
              }
              void mutate(() => finance.saveInvestmentGoal({ targetCents: cents, targetDate: goalDate }), 'Meta salva.')
                .then(() => {
                  setEditingGoal(false)
                  setMessage(null)
                })
                .catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Não foi possível salvar a meta.'))
            }}
          >
            <Field label="Valor da meta">
              <MoneyInput value={goalAmount} onChange={setGoalAmount} aria-label="Valor da meta" />
            </Field>
            <Field label="Data">
              <IsoDateField value={goalDate} onChange={setGoalDate} required aria-label="Data da meta" />
            </Field>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="submit">Salvar meta</Button>
              {goal ? (
                <Button type="button" variant="outline" onClick={() => setEditingGoal(false)}>
                  Cancelar
                </Button>
              ) : null}
              {goal ? (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() =>
                    void mutate(() => finance.clearInvestmentGoal(), 'Meta removida.')
                      .then(() => {
                        setEditingGoal(false)
                        setGoalAmount('')
                        setGoalDate('')
                        setMessage(null)
                      })
                      .catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Não foi possível remover.'))
                  }
                >
                  Remover meta
                </Button>
              ) : null}
            </div>
          </form>
        ) : progress ? (
          <div className="mt-4 space-y-4">
            <GoalProgress progress={progress} />
            <Button type="button" variant="outline" size="sm" onClick={() => setEditingGoal(true)}>
              Editar meta
            </Button>
          </div>
        ) : null}
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Nos bancos</h2>
        </div>
        {banks.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border bg-card p-4 text-sm text-muted-foreground">
            Cadastre um banco em Bancos para vincular contas de investimento.
          </p>
        ) : (
          <ul className="space-y-4">
            {banks.map((bank) => {
              const institution = institutionById(bank.institutionId)
              const items = bankHoldings.filter((item) => item.bankId === bank.id)
              const bankTotal = items.reduce((sum, item) => sum + item.amountCents, 0)
              return (
                <li key={bank.id} className="overflow-hidden rounded-3xl border border-border bg-card">
                  <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      {institution ? <BankMark institution={institution} className="h-10 w-10" /> : null}
                      <div className="min-w-0">
                        <p className="truncate font-semibold">{institution?.name ?? 'Banco'}</p>
                        <p className="truncate text-sm text-muted-foreground">
                          Ag {bank.agency} · Cc {bank.account}
                        </p>
                      </div>
                    </div>
                    <div className="text-right">
                      <Money cents={bankTotal} tone="income" />
                      <div className="mt-1">
                        <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-sm" onClick={() => startCreate('bank', bank.id)}>
                          Adicionar
                        </Button>
                      </div>
                    </div>
                  </div>
                  {creating?.kind === 'bank' && creating.bankId === bank.id ? (
                    <div className="border-b border-border p-4">
                      <HoldingForm
                        draft={draft}
                        showBank={false}
                        banks={banks}
                        monthOptions={monthOptions}
                        onChange={setDraft}
                        onCancel={() => setCreating(null)}
                        onSubmit={() =>
                          saveHolding()
                            .then(() => {
                              setCreating(null)
                              setMessage(null)
                            })
                            .catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Não foi possível salvar.'))
                        }
                      />
                    </div>
                  ) : null}
                  {items.length === 0 ? (
                    <p className="px-4 py-3 text-sm text-muted-foreground">Nenhuma conta de investimento neste banco.</p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {items.map((holding) =>
                        editingId === holding.id ? (
                          <li key={holding.id} className="p-4">
                            <HoldingForm
                              draft={draft}
                              showBank={false}
                              banks={banks}
                              monthOptions={monthOptions}
                              onChange={setDraft}
                              onCancel={() => setEditingId(null)}
                              onSubmit={() =>
                                saveHolding(holding.id)
                                  .then(() => {
                                    setEditingId(null)
                                    setMessage(null)
                                  })
                                  .catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Não foi possível salvar.'))
                              }
                            />
                          </li>
                        ) : (
                          <li key={holding.id} className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="min-w-0">
                              <p className="truncate font-semibold">{holding.name}</p>
                              {holding.description ? <p className="truncate text-sm text-muted-foreground">{holding.description}</p> : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <Money cents={holding.amountCents} tone="income" />
                              <Button type="button" size="sm" variant="ghost" onClick={() => startEdit(holding)}>
                                Editar
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="text-expense"
                                onClick={() =>
                                  void mutate(() => finance.deleteInvestment(holding.id), 'Investimento removido.').catch((error: unknown) =>
                                    setMessage(error instanceof Error ? error.message : 'Não foi possível remover.'),
                                  )
                                }
                              >
                                Excluir
                              </Button>
                            </div>
                          </li>
                        ),
                      )}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Fora dos bancos</h2>
            <p className="text-sm text-muted-foreground">Dinheiro com terceiros ou em outros investimentos.</p>
          </div>
          {creating?.kind === 'external' ? null : (
            <Button type="button" size="sm" onClick={() => startCreate('external')}>
              Novo
            </Button>
          )}
        </div>
        {creating?.kind === 'external' ? (
          <div className="rounded-3xl border border-border bg-card p-4">
            <HoldingForm
              draft={draft}
              showBank={false}
              banks={banks}
              monthOptions={monthOptions}
              onChange={setDraft}
              onCancel={() => setCreating(null)}
              onSubmit={() =>
                saveHolding()
                  .then(() => {
                    setCreating(null)
                    setMessage(null)
                  })
                  .catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Não foi possível salvar.'))
              }
            />
          </div>
        ) : null}
        <ul className="divide-y divide-border overflow-hidden rounded-3xl border border-border bg-card">
          {externalHoldings.length === 0 ? (
            <li className="p-4 text-sm text-muted-foreground">Nenhum investimento externo cadastrado.</li>
          ) : (
            externalHoldings.map((holding) =>
              editingId === holding.id ? (
                <li key={holding.id} className="p-4">
                  <HoldingForm
                    draft={draft}
                    showBank={false}
                    banks={banks}
                    monthOptions={monthOptions}
                    onChange={setDraft}
                    onCancel={() => setEditingId(null)}
                    onSubmit={() =>
                      saveHolding(holding.id)
                        .then(() => {
                          setEditingId(null)
                          setMessage(null)
                        })
                        .catch((error: unknown) => setMessage(error instanceof Error ? error.message : 'Não foi possível salvar.'))
                    }
                  />
                </li>
              ) : (
                <li key={holding.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{holding.name}</p>
                    {holding.description ? <p className="truncate text-sm text-muted-foreground">{holding.description}</p> : null}
                    {isExpectedEntry(holding) ? (
                      <p className="mt-1 text-xs font-semibold text-[#5a9e72]">
                        Previsão de entrada
                        {holding.expectedCompetence ? ` · ${competenceLabel(holding.expectedCompetence)}` : ''}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Money cents={holding.amountCents} tone="income" />
                    <Button type="button" size="sm" variant="ghost" onClick={() => startEdit(holding)}>
                      Editar
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-expense"
                      onClick={() =>
                        void mutate(() => finance.deleteInvestment(holding.id), 'Investimento removido.').catch((error: unknown) =>
                          setMessage(error instanceof Error ? error.message : 'Não foi possível remover.'),
                        )
                      }
                    >
                      Excluir
                    </Button>
                  </div>
                </li>
              ),
            )
          )}
        </ul>
      </section>
    </div>
  )
}

function HoldingForm({
  draft,
  banks,
  showBank,
  monthOptions,
  onChange,
  onCancel,
  onSubmit,
}: {
  draft: HoldingDraft
  banks: BankAccount[]
  showBank?: boolean
  monthOptions: string[]
  onChange: (draft: HoldingDraft) => void
  onCancel: () => void
  onSubmit: () => void
}) {
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      {showBank ? (
        <Field label="Banco">
          <select
            className="h-12 w-full rounded-xl border border-border bg-white px-3 text-base outline-none focus:border-primary"
            value={draft.bankId}
            onChange={(event) => onChange({ ...draft, bankId: event.target.value })}
            required
          >
            <option value="">Selecione</option>
            {banks.map((bank) => (
              <option key={bank.id} value={bank.id}>
                {bankAccountLabel(bank)}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="Nome">
        <TextInput value={draft.name} onChange={(event) => onChange({ ...draft, name: event.target.value })} required placeholder="Ex.: CDB, Tesouro, Empréstimo ao João" />
      </Field>
      <Field label="Descrição" hint="Opcional">
        <TextInput
          value={draft.description}
          onChange={(event) => onChange({ ...draft, description: event.target.value })}
          placeholder="Ex.: valor com fulano a devolver"
        />
      </Field>
      <Field label="Valor">
        <MoneyInput value={draft.amount} onChange={(value) => onChange({ ...draft, amount: value })} aria-label="Valor investido" />
      </Field>
      {draft.kind === 'external' ? (
        <>
          <label className="flex items-center gap-3 rounded-xl border border-border bg-white px-3 py-3 text-sm">
            <input
              type="checkbox"
              checked={draft.expectedEntry}
              onChange={(event) => onChange({ ...draft, expectedEntry: event.target.checked })}
              className="h-4 w-4 accent-primary"
            />
            <span>
              <span className="block font-semibold">Previsão de entrada</span>
              <span className="text-muted-foreground">Marque se esse dinheiro ainda não está com você.</span>
            </span>
          </label>
          {draft.expectedEntry ? (
            <Field label="Mês previsto de entrada">
              <LimitedSelect
                value={draft.expectedCompetence}
                ariaLabel="Mês previsto de entrada"
                visibleCount={5}
                options={monthOptions.map((month) => ({ value: month, label: competenceLabel(month) }))}
                onChange={(expectedCompetence) => onChange({ ...draft, expectedCompetence })}
              />
            </Field>
          ) : null}
        </>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit">Salvar</Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </form>
  )
}

function GoalProgress({
  progress,
}: {
  progress: NonNullable<ReturnType<typeof investmentGoalProgress>>
}) {
  const showProjected = progress.projectedCents > progress.currentCents
  return (
    <div className="space-y-3 rounded-2xl bg-secondary/50 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">Progresso até {formatDateBR(progress.targetDate)}</p>
          <p className="mt-1 text-2xl font-semibold text-income">{progress.percent.toLocaleString('pt-BR')}%</p>
          {showProjected ? (
            <p className="mt-1 text-sm font-semibold text-[#5a9e72]">
              {progress.projectedPercent.toLocaleString('pt-BR')}% com previsões
            </p>
          ) : null}
        </div>
        <div className="text-right text-sm">
          <p>
            <span className="text-income">
              <Money cents={progress.currentCents} tone="income" />
            </span>
            {showProjected ? (
              <>
                {' '}
                <span className="text-[#5a9e72]">
                  (+
                  <Money cents={progress.projectedCents - progress.currentCents} />)
                </span>
              </>
            ) : null}{' '}
            de <Money cents={progress.targetCents} />
          </p>
          <p className="mt-1 text-muted-foreground">
            {progress.reached ? 'Meta alcançada na mão.' : (
              <>
                Faltam <Money cents={progress.remainingCents} /> na mão
              </>
            )}
          </p>
        </div>
      </div>
      <div className="relative h-3 overflow-hidden rounded-full border border-border bg-white">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-[#b7dfc4] transition-[width]"
          style={{ width: `${Math.min(100, progress.projectedPercent)}%` }}
        />
        <div
          className={cn('absolute inset-y-0 left-0 rounded-full bg-income transition-[width]', progress.reached && 'bg-income')}
          style={{ width: `${Math.min(100, progress.percent)}%` }}
        />
      </div>
      <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-income" />
          Na mão
        </span>
        {showProjected ? (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#b7dfc4]" />
            Com previsão de entrada
          </span>
        ) : null}
      </div>
      {!progress.reached ? (
        progress.monthlyContributionCents > 0 ? (
          <p className="text-sm text-muted-foreground">
            Para chegar na meta em {progress.monthsLeft} {progress.monthsLeft === 1 ? 'mês' : 'meses'}, aporte cerca de{' '}
            <span className="font-semibold text-foreground">
              <Money cents={progress.monthlyContributionCents} tone="income" />
            </span>{' '}
            por mês (já contando as previsões de entrada).
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">Com as previsões de entrada, a meta já é alcançada.</p>
        )
      ) : null}
    </div>
  )
}
