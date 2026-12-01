import { useMemo } from 'react'
import type { Party, PartyKind } from '@/domain/types'
import { LimitedSelect } from '@/components/ui/limited-select'
import { cn } from '@/lib/cn'

export function partiesForKind(parties: Party[], kind: PartyKind) {
  return [...parties]
    .filter((party) => party.kind === kind)
    .sort((a, b) => a.description.localeCompare(b.description, 'pt-BR'))
}

export function PartySelect({
  parties,
  kind,
  value,
  onChange,
  ariaLabel,
  emptyLabel = 'Não informar',
  compact = false,
  className,
}: {
  parties: Party[]
  kind: PartyKind
  value: string
  onChange: (value: string, party: Party | null) => void
  ariaLabel: string
  emptyLabel?: string
  compact?: boolean
  className?: string
}) {
  const options = useMemo(() => {
    const list = partiesForKind(parties, kind)
    return [
      { value: '', label: emptyLabel },
      ...list.map((party) => ({ value: party.description, label: party.description })),
    ]
  }, [parties, kind, emptyLabel])

  return (
    <div className={cn(compact && '[&_button]:h-10 [&_button]:text-sm', className)}>
      <LimitedSelect
        value={value}
        ariaLabel={ariaLabel}
        visibleCount={5}
        options={options}
        onChange={(next) => {
          const party = next ? partiesForKind(parties, kind).find((item) => item.description === next) ?? null : null
          onChange(next, party)
        }}
      />
    </div>
  )
}
