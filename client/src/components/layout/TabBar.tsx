import { useEffect, useRef } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { BarChart3, Building2, FileText, Layers, ListChecks, Package, PiggyBank, Receipt, Settings, Users, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { canOpenTab, usePermissions, type GatedTab } from '@/lib/permissions'
import { useQuery } from '@tanstack/react-query'
import { procurementApi, procurementKeys } from '@/lib/api/procurement'
import { useWorkspaceConfig } from './hooks'

export interface TabDef {
  path: string
  label: string
  icon: LucideIcon
  tour?: string
}

/** Spec §2 tab order. */
export const TABS: TabDef[] = [
  { path: 'requisitions', label: 'Requisitions', icon: FileText, tour: 'requisitions' },
  { path: 'queue', label: 'Queue', icon: ListChecks, tour: 'queue' },
  { path: 'batches', label: 'Batches', icon: Layers, tour: 'batches' },
  { path: 'vendors', label: 'Vendors', icon: Building2, tour: 'vendors' },
  { path: 'stock', label: 'Stock', icon: Package },
  { path: 'reports', label: 'Reports', icon: BarChart3 },
  { path: 'budgets', label: 'Budgets', icon: PiggyBank },
  { path: 'invoices', label: 'Invoices', icon: Receipt },
  { path: 'users', label: 'Users', icon: Users, tour: 'users' },
  { path: 'settings', label: 'Settings', icon: Settings, tour: 'settings' },
]

/** Requisitions hidden when the module is off; other tabs follow what the role can see. Settings is always there. */
export function useVisibleTabs(): TabDef[] {
  const { data: ws } = useWorkspaceConfig()
  const perms = usePermissions()
  const requisitionsEnabled = ws?.settings?.requisitionsEnabled !== false
  return TABS.filter((t) => (t.path === 'requisitions' ? requisitionsEnabled : t.path === 'settings' || canOpenTab(perms, t.path as GatedTab)))
}

export function TabBar() {
  const tabs = useVisibleTabs()
  const location = useLocation()
  const scroller = useRef<HTMLDivElement>(null)
  // Standard procurement: receipts still waiting for signatures (the endpoint answers 0 in Simple mode).
  const { data: receipts } = useQuery({ queryKey: procurementKeys.summary, queryFn: procurementApi.summary, staleTime: 60_000, retry: false })

  // Keep the active tab in view on narrow screens.
  useEffect(() => {
    const el = scroller.current?.querySelector<HTMLElement>('[aria-current="page"]')
    el?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [location.pathname])

  return (
    <nav className="sticky top-16 z-20 border-b border-border bg-background/95 backdrop-blur">
      <div ref={scroller} className="mx-auto flex max-w-[1400px] gap-1 overflow-x-auto px-2 [scrollbar-width:none] md:px-4 [&::-webkit-scrollbar]:hidden">
        {tabs.map(({ path, label, icon: Icon, tour }) => (
          <NavLink
            key={path}
            to={`/app/${path}`}
            data-tour={tour}
            className={({ isActive }) =>
              cn(
                'relative flex shrink-0 items-center gap-2 px-3 py-3 text-sm font-semibold transition-colors',
                'after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:transition-colors',
                isActive ? 'text-foreground after:bg-gold' : 'text-text-dim after:bg-transparent hover:text-foreground'
              )
            }
          >
            <Icon size={16} />
            {label}
            {path === 'requisitions' && !!receipts?.outstandingCount && (
              <span
                title={`${receipts.outstandingCount} receipt(s) waiting for signatures${receipts.overdueCount ? `, ${receipts.overdueCount} overdue` : ''}`}
                className={cn('rounded-full px-1.5 text-[10px] font-bold tabular-nums', receipts.overdueCount ? 'bg-red/15 text-red' : 'bg-gold/15 text-gold')}
              >
                {receipts.outstandingCount > 99 ? '99+' : receipts.outstandingCount}
              </span>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  )
}
