import { Select } from '@/components/ui/select'

/** Spec §5.2 unit list, sorted alphabetically (case-insensitive). */
export const UNIT_NAMES = [
  'Bag', 'Bottle', 'Box', 'Bundle', 'Carton', 'cm', 'Day', 'g', 'Gallon', 'Hour', 'Kg', 'Litre', 'Lot', 'Metre', 'ml', 'Month',
  'Pack', 'Pcs', 'Plate', 'Roll', 'Sack', 'Sqft', 'Sqm', 'Tonne', 'Trip', 'Unit', 'Visit', 'Week', 'Year',
]

/** Unit name dropdown (spec list). Props: value, onChange(unit), disabled?, className?. Keeps an unknown current value selectable. */
export function UnitNameSelect({
  value,
  onChange,
  disabled,
  className,
}: {
  value: string | null | undefined
  onChange: (unit: string) => void
  disabled?: boolean
  className?: string
}) {
  const v = value ?? ''
  const match = UNIT_NAMES.find((u) => u.toLowerCase() === v.toLowerCase())
  return (
    <Select value={match ?? v} onChange={(e) => onChange(e.target.value)} disabled={disabled} className={className}>
      <option value="">Unit…</option>
      {v && !match && <option value={v}>{v}</option>}
      {UNIT_NAMES.map((u) => (
        <option key={u} value={u}>
          {u}
        </option>
      ))}
    </Select>
  )
}
