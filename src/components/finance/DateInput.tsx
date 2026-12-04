import { useEffect, useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react'
import { competenceLabel } from '@/components/finance/CompetenceSwitcher'
import { dateISO, daysInMonth, formatDateBR, isCompetence, isIsoDate, shiftCompetence, todayISO } from '@/domain/dates'
import { cn } from '@/lib/cn'

const control = 'h-12 w-full rounded-xl border border-border bg-white px-3 text-base outline-none focus:border-primary'
const weekdays = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom']
const panelWidth = 320
const panelHeight = 340

export function maskDate(value: string) {
  const digits = value.replace(/\D/g, '').slice(0, 8)
  const day = digits.slice(0, 2)
  const month = digits.slice(2, 4)
  const year = digits.slice(4, 8)
  if (digits.length <= 2) return day
  if (digits.length <= 4) return `${day}/${month}`
  return `${day}/${month}/${year}`
}

export function parseBrDate(value: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
  if (!match) return null
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function toDisplay(iso: string) {
  return iso && isIsoDate(iso) ? formatDateBR(iso) : ''
}

export function DateInput({
  value,
  onChange,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: string
  onChange: (value: string) => void
}) {
  return (
    <input
      {...props}
      value={value}
      inputMode="numeric"
      autoComplete="off"
      placeholder="dd/mm/aaaa"
      maxLength={10}
      className={cn(control, className)}
      onChange={(event) => onChange(maskDate(event.target.value))}
    />
  )
}

/** Campo visual dd/mm/aaaa com calendário; valor em ISO (yyyy-MM-dd). */
export function IsoDateField({
  value,
  defaultValue,
  onChange,
  name,
  className,
  required,
  id,
  minDate,
  /** Competência yyyy-MM — mês inicial do calendário quando ainda não há data. */
  initialMonth,
  'aria-label': ariaLabel,
}: {
  value?: string
  defaultValue?: string
  onChange?: (iso: string) => void
  name?: string
  className?: string
  required?: boolean
  id?: string
  minDate?: string
  initialMonth?: string
  'aria-label'?: string
}) {
  const controlled = value !== undefined
  const labelId = useId()
  const fieldRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [iso, setIso] = useState(() => value ?? defaultValue ?? '')
  const [text, setText] = useState(() => toDisplay(value ?? defaultValue ?? ''))
  const [open, setOpen] = useState(false)
  const fallbackMonth = initialMonth && isCompetence(initialMonth) ? initialMonth : todayISO().slice(0, 7)
  const [view, setView] = useState(() => (value || defaultValue || fallbackMonth).slice(0, 7))
  const [box, setBox] = useState({ top: 0, left: 0, width: panelWidth })

  useEffect(() => {
    if (!controlled) return
    setIso(value)
    setText(toDisplay(value))
  }, [controlled, value])

  useLayoutEffect(() => {
    if (!open) return
    function place() {
      const rect = fieldRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(panelWidth, window.innerWidth - 16)
      const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8)
      const below = rect.bottom + 8
      const top = below + panelHeight > window.innerHeight - 8 ? Math.max(8, rect.top - panelHeight - 8) : below
      setBox({ top, left, width })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Node)) return
      if (fieldRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  function commitIso(nextIso: string) {
    setIso(nextIso)
    setText(toDisplay(nextIso))
    onChange?.(nextIso)
  }

  function commitText(nextText: string) {
    setText(nextText)
    const parsed = parseBrDate(nextText)
    if (parsed) {
      setIso(parsed)
      onChange?.(parsed)
      return
    }
    if (!nextText) {
      setIso('')
      onChange?.('')
    }
  }

  function openCalendar() {
    const preferred =
      iso && isIsoDate(iso)
        ? iso.slice(0, 7)
        : minDate && isIsoDate(minDate)
          ? minDate.slice(0, 7)
          : initialMonth && isCompetence(initialMonth)
            ? initialMonth
            : todayISO().slice(0, 7)
    setView(preferred)
    setOpen(true)
  }

  const minMonth = minDate?.slice(0, 7)
  const maxMonth = shiftCompetence(minMonth ?? fallbackMonth, 96)
  const year = Number(view.slice(0, 4))
  const monthNumber = Number(view.slice(5))
  const selected = iso && isIsoDate(iso) ? iso : null
  const today = todayISO()
  const leading = (new Date(year, monthNumber - 1, 1).getDay() + 6) % 7
  const dayCount = daysInMonth(year, monthNumber)
  const cells = Array.from({ length: 42 }, (_, index) => {
    const day = index - leading + 1
    return day >= 1 && day <= dayCount ? dateISO(year, monthNumber, day) : null
  })

  return (
    <>
      {name ? <input type="hidden" name={name} value={iso} required={required} /> : null}
      <div ref={fieldRef} className="relative">
        <input
          id={id}
          value={text}
          inputMode="numeric"
          autoComplete="off"
          placeholder="dd/mm/aaaa"
          maxLength={10}
          aria-label={ariaLabel}
          required={required && !name}
          className={cn(control, 'pr-12', className)}
          onChange={(event) => commitText(maskDate(event.target.value))}
          onBlur={() => {
            if (text && !parseBrDate(text)) setText(toDisplay(iso))
          }}
        />
        <button
          type="button"
          aria-label="Abrir calendário"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : openCalendar())}
          className="absolute top-1/2 right-1 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <Calendar className="h-5 w-5" aria-hidden />
        </button>
      </div>
      {open
        ? createPortal(
            <div
              ref={panelRef}
              role="dialog"
              aria-labelledby={labelId}
              className="fixed z-50 rounded-2xl border border-border bg-card p-3 shadow-lg"
              style={{ top: box.top, left: box.left, width: box.width, height: panelHeight }}
            >
              <div className="mb-2 flex h-9 items-center justify-between gap-2">
                <button
                  type="button"
                  aria-label="Mês anterior"
                  disabled={Boolean(minMonth && view <= minMonth)}
                  onClick={() => setView((current) => shiftCompetence(current, -1))}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-foreground hover:bg-secondary disabled:opacity-30"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <p id={labelId} className="text-sm font-semibold">
                  {competenceLabel(view)}
                </p>
                <button
                  type="button"
                  aria-label="Próximo mês"
                  disabled={view >= maxMonth}
                  onClick={() => setView((current) => shiftCompetence(current, 1))}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-foreground hover:bg-secondary disabled:opacity-30"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
              <div className="grid h-8 grid-cols-7 items-center text-center text-xs font-medium text-muted-foreground">
                {weekdays.map((weekday) => (
                  <span key={weekday}>{weekday}</span>
                ))}
              </div>
              <div className="mt-1 grid h-[236px] grid-cols-7 grid-rows-6 gap-1">
                {cells.map((cellIso, index) => {
                  if (!cellIso) return <span key={`empty-${index}`} />
                  const disabled = Boolean(minDate && cellIso < minDate)
                  const day = Number(cellIso.slice(8))
                  return (
                    <button
                      key={cellIso}
                      type="button"
                      disabled={disabled}
                      aria-label={formatDateBR(cellIso)}
                      aria-pressed={cellIso === selected}
                      onClick={() => {
                        commitIso(cellIso)
                        setOpen(false)
                      }}
                      className={cn(
                        'rounded-lg text-sm tabular',
                        cellIso === selected && 'bg-primary font-semibold text-white',
                        cellIso !== selected && cellIso === today && 'ring-1 ring-primary',
                        cellIso !== selected && !disabled && 'hover:bg-secondary',
                        disabled && 'text-muted-foreground/40',
                      )}
                    >
                      {day}
                    </button>
                  )
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
