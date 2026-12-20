import { useEffect, useState } from 'react'
import {
  ChartNoAxesCombined,
  Scissors,
  Settings2,
  TicketPercent,
  Users,
  Boxes,
  FileUp,
  FolderTree,
  LayoutGrid,
  Package,
  ReceiptText,
  ScrollText,
  Tags,
} from 'lucide-react'
import type { AdminFilter } from '../api/catalog/bulk-contracts'
import { phase1Request } from './phase1-api'
import { CustomersDesk, FittingsDesk, GrowthDesk, PromotionsDesk, StoreSettingsDesk } from './admin/boutique'
import { FinanceDesk } from './admin/finance'
import { StaffAccess } from './admin/access'
import { OrdersDesk } from './admin/orders'
import { StockDesk } from './admin/inventory'
import { ProductsDesk, type Catalog } from './admin/products'
import { TaxonomyDesk } from './admin/taxonomy'
import { AuditDesk, ImportsDesk } from './admin/operations'
import { notice, type StaffUser } from './admin/shared'

import { Summary } from './admin/shelf'
const tabs = [
  { id: 'overview', name: 'Dashboard', icon: ChartNoAxesCombined },
  { id: 'products', name: 'Products', icon: LayoutGrid },
  { id: 'categories', name: 'Categories', icon: FolderTree },
  { id: 'collections', name: 'Collections', icon: Tags },
  { id: 'orders', name: 'Orders', icon: Package },
  { id: 'finance', name: 'Finance', icon: ReceiptText },
  { id: 'inventory', name: 'Inventory', icon: Boxes },
  { id: 'files', name: 'Imports & media', icon: FileUp },
  { id: 'promotions', name: 'Promotions', icon: TicketPercent },
  { id: 'customers', name: 'Customers', icon: Users },
  { id: 'fittings', name: 'Fittings', icon: Scissors },
  { id: 'growth', name: 'Reports', icon: ChartNoAxesCombined },
  { id: 'settings', name: 'Store settings', icon: Settings2 },
  { id: 'access', name: 'Staff access', icon: Users },
  { id: 'audit', name: 'Audit history', icon: ScrollText },
] as const

export function Dashboard({ user, fullPage = false }: { user: StaffUser; fullPage?: boolean }) {
  const access = user.role === 'admin'
  const [panel, setPanel] = useState<(typeof tabs)[number]['id']>(access ? 'overview' : 'inventory')
  const [data, setData] = useState<Catalog>()
  const [catalogSearch, setCatalogSearch] = useState('')
  const [catalogFilter, setCatalogFilter] = useState<AdminFilter>('all')
  const [catalogCursors, setCatalogCursors] = useState([''])
  const needsCatalog = access && ['products', 'categories', 'collections'].includes(panel)
  const [problem, setProblem] = useState('')
  const [generation, setGeneration] = useState(0)
  const refresh = () => setGeneration((value) => value + 1)
  useEffect(() => {
    if (!needsCatalog) return
    const controller = new AbortController()
    const query = new URLSearchParams({ search: catalogSearch, filter: catalogFilter })
    const after = catalogCursors.at(-1)
    if (after) query.set('after', after)
    phase1Request<Catalog>('/staff/catalog?' + query, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setData(result)
          setProblem('')
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setProblem(notice(error))
      })
    return () => controller.abort()
  }, [needsCatalog, generation, catalogSearch, catalogFilter, catalogCursors])

  return (
    <div className={fullPage ? 'admin-shell full-page-desk' : 'admin-shell'}>
      <aside className="admin-sidebar">
        <div>
          <h1>Online Store</h1>
        </div>
        <nav aria-label="Staff workspace">
          {tabs
            .filter(
              (tab) => access || tab.id === 'inventory' || (user.role === 'inventory' && tab.id === 'orders'),
            )
            .map(({ id, name, icon: Icon }) => (
              <button
                type="button"
                key={id}
                aria-current={panel === id ? 'page' : undefined}
                onClick={() => setPanel(id)}
              >
                <Icon size={18} aria-hidden="true" />
                {name}
              </button>
            ))}
        </nav>
        {fullPage ? (
          <a className="text-link" href="/admin/online-store">Back to Billing</a>
        ) : (
          <a className="text-link" href="/online-store-admin">Open online admin panel</a>
        )}
      </aside>
      <main className="admin-content">
        {panel === 'overview' && access && <Summary open={setPanel} />}
        {problem && (
          <p role="alert" className="admin-alert">
            {problem}{' '}
            <button className="text-link" type="button" onClick={refresh}>
              Retry
            </button>
          </p>
        )}
        {panel === 'orders' && <OrdersDesk canManageFinance={access} />}
        {panel === 'finance' && access && <FinanceDesk />}
        {panel === 'inventory' && <StockDesk user={user} />}
        {panel === 'files' && <ImportsDesk refresh={refresh} owner={user.id} />}
        {access && panel === 'promotions' && <PromotionsDesk />}
        {access && panel === 'customers' && <CustomersDesk />}
        {access && panel === 'fittings' && <FittingsDesk />}
        {access && panel === 'growth' && <GrowthDesk />}
        {access && panel === 'settings' && <StoreSettingsDesk />}
        {panel === 'audit' && <AuditDesk />}
        {access && panel === 'access' && <StaffAccess />}
        {panel === 'products' && data && (
          <ProductsDesk
            data={data}
            refresh={refresh}
            activeSearch={catalogSearch}
            filter={catalogFilter}
            setFilter={(value) => {
              setCatalogFilter(value)
              setCatalogCursors([''])
              setData(undefined)
            }}
            search={(term) => {
              setCatalogSearch(term)
              setCatalogCursors([''])
              setData(undefined)
            }}
            next={() => {
              if (data.next) setCatalogCursors((values) => [...values, data.next!])
            }}
            previous={
              catalogCursors.length > 1 ? () => setCatalogCursors((values) => values.slice(0, -1)) : undefined
            }
          />
        )}
        {(panel === 'categories' || panel === 'collections') && data && (
          <TaxonomyDesk key={panel} kind={panel} rows={data[panel]} refresh={refresh} />
        )}
        {access && ['products', 'categories', 'collections'].includes(panel) && !data && !problem && (
          <p role="status">Loading catalog…</p>
        )}
      </main>
    </div>
  )
}
