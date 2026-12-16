import { type FormEvent, type ReactNode, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminTicketQueryKey,
  getGetAdminTicketsQueryKey,
  getGetAdminMarketQueryKey,
  getGetAdminCustomersQueryKey,
  getGetAdminOverviewQueryKey,
  getGetAdminSellersQueryKey,
  getGetAdminWithdrawalsQueryKey,
  useGetAdminCustomers,
  useGetAdminMarket,
  useGetAdminOverview,
  useGetAdminSellers,
  useGetAdminWithdrawals,
  useGetAdminTicket,
  useGetAdminTickets,
  useReplyToAdminTicket,
  useSetSellerPostingRestriction,
} from '@workspace/api-client-react';
import {
  Activity, AlertCircle, ArrowRight, ArrowUpRight, BadgeCheck,
  Banknote, ChevronDown, CircleDollarSign, ClipboardList, Eye, EyeOff, FileSearch,
  Fingerprint, Gauge, LayoutDashboard, LoaderCircle, LockKeyhole, LogOut, Menu,
   MessageSquare, RefreshCw, Search, Send, Shield, ShieldAlert, ShieldCheck, SlidersHorizontal, Store,
   UserRound, Users, Wallet,
} from 'lucide-react';
import { Link, Route, Router, Switch, useLocation } from 'wouter';
import { useLocalAuth } from './auth-context';
import './admin.css';

type AdminAuthUser = { id: string; username: string; email: string; createdAt: string; isSeller: boolean };
type AuthInput = { email: string; password: string; accountType: 'admin' };
type RegisterInput = AuthInput & { username: string };

const money = (amount: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(amount || 0);
const date = (value: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(value));
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();

function AdminApp() {
  return <Router base="/admin"><AdminRouter /></Router>;
}

function AdminRouter() {
  const auth = useLocalAuth();
  const [path, setPath] = useLocation();
  const [marketSearch, setMarketSearch] = useState('');
  const [marketStatus, setMarketStatus] = useState('ALL');
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerPage, setCustomerPage] = useState(1);
  const [mobileNav, setMobileNav] = useState(false);
  const allowed = Boolean(auth.isSignedIn && auth.user && (auth.user as typeof auth.user & { isAdmin?: boolean }).isAdmin === true);
  const adminMode = path === '/sign-in' || path === '/sign-up';

  const overview = useGetAdminOverview({ query: { enabled: allowed && path === '/dashboard', queryKey: getGetAdminOverviewQueryKey() } });
  const market = useGetAdminMarket({ status: marketStatus as 'ALL' | 'AVAILABLE' | 'SOLD' | 'VALID' | 'INVALID', ...(marketSearch ? { search: marketSearch } : {}) }, { query: { enabled: allowed && path === '/market', queryKey: getGetAdminMarketQueryKey({ status: marketStatus as 'ALL' | 'AVAILABLE' | 'SOLD' | 'VALID' | 'INVALID', ...(marketSearch ? { search: marketSearch } : {}) }) } });
  const sellers = useGetAdminSellers({ query: { enabled: allowed && path === '/sellers', queryKey: getGetAdminSellersQueryKey() } });
  const customerPageSize = 25;
  const customerParams = { page: customerPage, pageSize: customerPageSize, ...(customerSearch ? { search: customerSearch } : {}) };
  const customers = useGetAdminCustomers(customerParams, { query: { enabled: allowed && path === '/customers', queryKey: getGetAdminCustomersQueryKey(customerParams) } });
  const withdrawals = useGetAdminWithdrawals({ query: { enabled: allowed && path === '/payouts', queryKey: getGetAdminWithdrawalsQueryKey() } });
  const restriction = useSetSellerPostingRestriction();

  if (!auth.isLoaded) return <div className="adm-auth-loading"><div className="adm-orbit" /><span>Restoring secure session</span></div>;
  if (!allowed || adminMode) {
    return <Switch>
      <Route path="/sign-up"><AdminAuthPage mode="register" onSubmit={async (values) => {
        await (auth.register as unknown as (input: RegisterInput) => Promise<AdminAuthUser>)({ ...values, accountType: 'admin' });
        setPath('/dashboard');
      }} /></Route>
      <Route path="/sign-in"><AdminAuthPage mode="login" onSubmit={async (values) => {
        await (auth.signIn as unknown as (input: AuthInput) => Promise<AdminAuthUser>)({ ...values, accountType: 'admin' });
        setPath('/dashboard');
      }} /></Route>
      <Route><AdminAuthPage mode="login" onSubmit={async (values) => {
        await (auth.signIn as unknown as (input: AuthInput) => Promise<AdminAuthUser>)({ ...values, accountType: 'admin' });
        setPath('/dashboard');
      }} /></Route>
    </Switch>;
  }

  const signOut = async () => { await auth.signOut(); setPath('/sign-in'); };
  const currentName = auth.user?.username || 'Operations';
  const nav = [
    { href: '/dashboard', label: 'Overview', icon: LayoutDashboard },
    { href: '/market', label: 'Listing review', icon: ClipboardList },
    { href: '/sellers', label: 'Seller health', icon: Users },
    { href: '/customers', label: 'Customers', icon: UserRound },
    { href: '/tickets', label: 'Support tickets', icon: MessageSquare },
    { href: '/payouts', label: 'Payout requests', icon: Banknote },
  ];
  const pageTitle = nav.find((item) => item.href === path)?.label ?? 'Operations';

  return <div className="adm-frame">
    <aside className={`adm-sidebar ${mobileNav ? 'is-open' : ''}`}>
      <Link href="/dashboard" className="adm-brand" onClick={() => setMobileNav(false)}>
        <span className="adm-brand-mark"><span>CM</span><i /></span>
        <span className="adm-brand-word">CARD MARKET<small>OPERATIONS / INTERNAL</small></span>
      </Link>
      <div className="adm-workspace"><span className="adm-workspace-icon"><ShieldCheck size={16} /></span><div><b>Admin workspace</b><small>Restricted access</small></div><ChevronDown size={14} /></div>
      <div className="adm-nav-label">WORKSPACE</div>
      <nav className="adm-nav">{nav.map(({ href, label, icon: Icon }, index) => <Link key={href} href={href} onClick={() => setMobileNav(false)} className={`adm-nav-link ${path === href ? 'active' : ''}`} data-testid={`link-admin-${label.toLowerCase().replaceAll(' ', '-')}`}><Icon size={17} /><span>{label}</span><small>0{index + 1}</small></Link>)}</nav>
      <div className="adm-sidebar-note"><div className="adm-note-icon"><Fingerprint size={15} /></div><b>Staff-only surface</b><p>Seller-submitted details are private. Handle with care.</p></div>
      <div className="adm-profile"><span className="adm-avatar">{initials(currentName)}</span><div className="adm-profile-copy"><b>{currentName}</b><small>Administrator</small></div><button type="button" className="adm-icon-button" aria-label="Sign out" data-testid="button-admin-sign-out" onClick={() => void signOut()}><LogOut size={16} /></button></div>
    </aside>
    {mobileNav && <button className="adm-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <main className="adm-main">
      <header className="adm-topbar">
        <button className="adm-mobile-menu" aria-label="Open navigation" onClick={() => setMobileNav(true)}><Menu size={20} /></button>
        <div className="adm-crumb"><span>Card Market</span><i>/</i><b>{pageTitle}</b></div>
        <div className="adm-top-right"><span className="adm-live"><i /> LIVE SYSTEM</span><span className="adm-top-divider" /><div className="adm-top-user"><span className="adm-avatar tiny">{initials(currentName)}</span><span>{currentName}</span></div></div>
      </header>
      <Switch>
        <Route path="/dashboard"><Dashboard data={overview.data} loading={overview.isLoading} error={overview.isError} retry={() => void overview.refetch()} /></Route>
        <Route path="/market"><Market listings={market.data?.listings} loading={market.isLoading} error={market.isError} retry={() => void market.refetch()} search={marketSearch} onSearch={setMarketSearch} status={marketStatus} onStatus={setMarketStatus} /></Route>
        <Route path="/sellers"><Sellers sellers={sellers.data?.sellers} loading={sellers.isLoading} error={sellers.isError} retry={() => void sellers.refetch()} pendingId={restriction.isPending ? restriction.variables?.sellerId : undefined} onToggle={(id, restricted) => restriction.mutate({ sellerId: id, data: { restricted } }, { onSuccess: () => void sellers.refetch() })} /></Route>
        <Route path="/customers"><Customers customers={customers.data?.customers} total={customers.data?.total} page={customerPage} pageSize={customerPageSize} loading={customers.isLoading} error={customers.isError} retry={() => void customers.refetch()} search={customerSearch} onSearch={(value) => { setCustomerSearch(value); setCustomerPage(1); }} onPage={setCustomerPage} /></Route>
         <Route path="/tickets"><AdminTickets /></Route>
        <Route path="/payouts"><Payouts withdrawals={withdrawals.data?.withdrawals} transfersEnabled={withdrawals.data?.transfersEnabled} loading={withdrawals.isLoading} error={withdrawals.isError} retry={() => void withdrawals.refetch()} /></Route>
        <Route><Dashboard data={overview.data} loading={overview.isLoading} error={overview.isError} retry={() => void overview.refetch()} /></Route>
      </Switch>
    </main>
  </div>;
}

function AdminAuthPage({ mode, onSubmit }: { mode: 'login' | 'register'; onSubmit: (values: { username: string; email: string; password: string }) => Promise<void> }) {
  const [, setPath] = useLocation();
  const [values, setValues] = useState({ username: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(false);
  const register = mode === 'register';
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('');
    try { await onSubmit(values); } catch (err) { setError(err instanceof Error ? err.message : 'Authentication could not be completed.'); } finally { setBusy(false); }
  };
  return <main className="adm-gate">
    <div className="adm-gate-grid" />
    <div className="adm-gate-left">
      <Link href="/sign-in" className="adm-brand gate-brand"><span className="adm-brand-mark"><span>CM</span><i /></span><span className="adm-brand-word">CARD MARKET<small>OPERATIONS / INTERNAL</small></span></Link>
      <div className="adm-gate-statement"><div className="adm-gate-kicker"><span /> STAFF ACCESS / 01</div><h1>Trust is built<br />in the <em>details.</em></h1><p>A private operations surface for keeping the Card Market fair, legible, and accountable.</p><div className="adm-gate-proof"><ShieldCheck size={18} /><span>Role-separated access. Sensitive seller data stays here.</span></div></div>
      <div className="adm-gate-serial">CM / OPS / ACCESS GATE <span>EST. 2024</span></div>
    </div>
    <section className="adm-gate-panel">
      <div className="adm-gate-topline"><span>SECURE ADMINISTRATION</span><span className="adm-gate-lock"><LockKeyhole size={13} /> TLS ENCRYPTED</span></div>
      <div className="adm-gate-heading"><div className="adm-gate-icon"><Shield size={19} /></div><p className="adm-eyebrow">{register ? 'CREATE THE ADMIN ACCOUNT' : 'ADMINISTRATOR SIGN IN'}</p><h2>{register ? 'Set up administration.' : 'Welcome back.'}</h2><p>{register ? 'The first admin registration creates the single admin account for this marketplace. If it already exists, sign in instead.' : 'Sign in with the email and password for your admin account.'}</p></div>
      <form className="adm-form" onSubmit={(event) => void submit(event)}>
        {register && <label>DISPLAY NAME<input data-testid="input-admin-username" required minLength={2} value={values.username} onChange={(e) => setValues({ ...values, username: e.target.value })} placeholder="Your name" autoComplete="name" /></label>}
         <label>EMAIL ADDRESS<input data-testid="input-admin-email" required type="email" value={values.email} onChange={(e) => setValues({ ...values, email: e.target.value })} placeholder="name@example.com" autoComplete="email" /></label>
        <label>PASSWORD<span className="adm-password"><input data-testid="input-admin-password" required minLength={8} type={visible ? 'text' : 'password'} value={values.password} onChange={(e) => setValues({ ...values, password: e.target.value })} placeholder="At least 8 characters" autoComplete={register ? 'new-password' : 'current-password'} /><button type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button></span></label>
        {error && <div className="adm-auth-error" role="alert"><AlertCircle size={15} />{error}</div>}
        <button className="adm-button primary full" data-testid="button-admin-auth-submit" disabled={busy} type="submit">{busy ? <><LoaderCircle className="adm-spin" size={16} /> Verifying credentials</> : <>{register ? 'Create admin account' : 'Enter admin workspace'}<ArrowRight size={16} /></>}</button>
      </form>
       <div className="adm-gate-switch"><span>{register ? 'Already have an admin account?' : 'First admin account?'}</span><button type="button" onClick={() => setPath(register ? '/sign-in' : '/sign-up')}>{register ? 'Sign in' : 'Create admin account'}</button></div>
      <div className="adm-gate-foot"><span>UNAUTHORIZED ACCESS IS MONITORED</span><span>CM·SEC 04.2</span></div>
    </section>
  </main>;
}

function PageHeading({ eyebrow, title, detail, actions }: { eyebrow: string; title: string; detail: string; actions?: ReactNode }) {
  return <div className="adm-page-heading"><div><div className="adm-eyebrow">{eyebrow}</div><h1>{title}</h1><p>{detail}</p></div>{actions && <div className="adm-heading-actions">{actions}</div>}</div>;
}

function Metric({ label, value, suffix, icon: Icon, tone = 'mint', change }: { label: string; value: string; suffix?: string; icon: typeof Activity; tone?: string; change?: string }) {
  return <article className={`adm-metric ${tone}`}><div className="adm-metric-top"><span>{label}</span><i><Icon size={16} /></i></div><div className="adm-metric-value">{value}<small>{suffix}</small></div>{change && <div className="adm-metric-foot"><span className="adm-trend"><ArrowUpRight size={13} />{change}</span><span>vs prior period</span></div>}<div className="adm-metric-watermark"><Icon size={68} /></div></article>;
}

function Dashboard({ data, loading, error, retry }: { data?: { sellerCount: number; activeListings: number; soldListings: number; invalidListings: number; lifetimeSales: number; pendingWithdrawals: number; pendingWithdrawalAmount: number; transfersEnabled: boolean }; loading: boolean; error: boolean; retry: () => void }) {
  const [, setPath] = useLocation();
  return <div className="adm-content">
    <PageHeading eyebrow="OPERATIONS / DAILY BRIEF" title="Good work starts with a clear view." detail="Marketplace health, seller activity, and the items that need a human eye." actions={<button className="adm-button quiet" onClick={retry}><RefreshCw size={15} /> Refresh data</button>} />
    {loading ? <SkeletonGrid /> : error ? <ErrorPanel title="Overview unavailable" detail="We couldn't retrieve the latest marketplace totals." retry={retry} /> : data ? <>
      {!data.transfersEnabled && <div className="adm-callout"><span className="adm-callout-icon"><AlertCircle size={17} /></span><div><b>Transfers are currently disabled</b><p>Payout requests remain visible for review. No transfers can be sent from this workspace.</p></div><span className="adm-callout-tag">SYSTEM SETTING</span></div>}
      <section className="adm-metrics-grid">
        <Metric label="Registered sellers" value={data.sellerCount.toLocaleString()} icon={Users} tone="mint" change="active cohort" />
        <Metric label="Live listings" value={data.activeListings.toLocaleString()} icon={Store} tone="blue" suffix="active" />
        <Metric label="Listings sold" value={data.soldListings.toLocaleString()} icon={BadgeCheck} tone="lavender" suffix="all time" />
        <Metric label="Invalid listings" value={data.invalidListings.toLocaleString()} icon={ShieldAlert} tone="coral" suffix="flagged" />
      </section>
      <div className="adm-dashboard-lower">
         <section className="adm-panel adm-sales-panel"><div className="adm-panel-head"><div><span className="adm-eyebrow">MARKETPLACE VALUE</span><h2>Lifetime sales</h2></div><span className="adm-period-pill"><Activity size={13} /> ALL TIME</span></div><div className="adm-sales-total">{money(data.lifetimeSales)}<span>USD</span></div><div className="adm-settlement-summary"><div><span className="adm-eyebrow">SETTLEMENT POLICY</span><strong>Valid vouchers only</strong><p>Seller credits are released after a voucher validates. Refundable invalid checks go back to the buyer without a seller debit.</p></div><span className="adm-settlement-badge"><ShieldCheck size={18} /><small>RULE ACTIVE</small></span></div><p className="adm-chart-caption"><span><i /> Completed seller credits</span><small>Validated vouchers • USD</small></p></section>
        <section className="adm-panel adm-priority-panel"><div className="adm-panel-head"><div><span className="adm-eyebrow">NEEDS ATTENTION</span><h2>Review queue</h2></div><span className="adm-queue-mark">{data.invalidListings + data.pendingWithdrawals}</span></div><div className="adm-priority-row"><div className="adm-priority-symbol coral"><ShieldAlert size={17} /></div><div><b>Invalid listings</b><small>Listings flagged for review</small></div><strong>{data.invalidListings}</strong></div><div className="adm-priority-row"><div className="adm-priority-symbol gold"><Wallet size={17} /></div><div><b>Pending payouts</b><small>{money(data.pendingWithdrawalAmount)} requested</small></div><strong>{data.pendingWithdrawals}</strong></div><button className="adm-text-link" onClick={() => setPath('/payouts')}>View payout requests <ArrowRight size={14} /></button><div className="adm-secure-foot"><LockKeyhole size={13} /> Data refreshed directly from the operations API</div></section>
      </div>
      <div className="adm-bottom-ribbon"><span><Gauge size={15} /> MARKETPLACE PULSE</span><p><b>{data.activeListings.toLocaleString()}</b> active listings across <b>{data.sellerCount.toLocaleString()}</b> sellers</p><button onClick={() => setPath('/market')}>Open listing review <ArrowRight size={14} /></button></div>
    </> : <EmptyPanel title="No overview yet" detail="Marketplace totals will appear as soon as data is available." />}
  </div>;
}

function Market({ listings, loading, error, retry, search, onSearch, status, onStatus }: { listings?: Array<{ id: string; sellerId: string; sellerName: string; sellerEmail: string; title: string; price: number; status: string; originalLine: string; refundAllowed: boolean; createdAt: string }>; loading: boolean; error: boolean; retry: () => void; search: string; onSearch: (value: string) => void; status: string; onStatus: (value: string) => void }) {
  const [revealed, setRevealed] = useState<string[]>([]);
  const [focused, setFocused] = useState<string | null>(null);
  const toggleReveal = (id: string) => setRevealed((current) => current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]);
  const visible = useMemo(() => listings ?? [], [listings]);
  return <div className="adm-content">
    <PageHeading eyebrow="MARKETPLACE / INTAKE" title="Listing review" detail="Seller listings and original submitted lines. Sensitive lines are masked until explicitly revealed." actions={<button className="adm-button quiet" onClick={retry}><RefreshCw size={15} /> Refresh</button>} />
    <div className="adm-market-toolbar"><label className="adm-search"><Search size={16} /><input data-testid="input-market-search" value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Search title, seller, or ID" /><kbd>⌘ K</kbd></label><label className="adm-select-wrap"><SlidersHorizontal size={15} /><select data-testid="select-market-status" value={status} onChange={(event) => onStatus(event.target.value)}><option value="ALL">All statuses</option><option value="AVAILABLE">Available</option><option value="SOLD">Sold</option><option value="VALID">Valid</option><option value="INVALID">Invalid</option></select><ChevronDown size={14} /></label><span className="adm-result-count">{visible.length} {visible.length === 1 ? 'record' : 'records'}</span></div>
    {loading ? <div className="adm-list-skeleton">{[0, 1, 2, 3].map((i) => <div key={i} className="adm-list-skeleton-row" />)}</div> : error ? <ErrorPanel title="Listings unavailable" detail="The marketplace review queue couldn't be loaded." retry={retry} /> : visible.length === 0 ? <EmptyPanel title="Nothing in this view" detail={search ? 'Try a different search or clear the filters.' : 'No listings match this status right now.'} icon={<FileSearch size={24} />} /> :
      <div className="adm-listing-list">{visible.map((item, index) => <article key={item.id} className={`adm-listing-card ${focused === item.id ? 'is-focused' : ''}`} data-testid={`card-listing-${item.id}`}><div className="adm-listing-main"><div className="adm-listing-index">{String(index + 1).padStart(2, '0')}</div><div className="adm-listing-copy"><div className="adm-listing-title-row"><h2>{item.title}</h2><StatusChip value={item.status} /></div><div className="adm-listing-meta"><span>{item.sellerName}</span><i />{item.sellerEmail}<i />Listed {date(item.createdAt)}</div><div className="adm-listing-bottom"><span className="adm-listing-price">{money(item.price)}</span><span className={`adm-refund ${item.refundAllowed ? 'yes' : ''}`}>{item.refundAllowed ? 'Refund eligible' : 'No refund'}</span><span className="adm-listing-id">ID {item.id}</span></div></div><div className="adm-listing-actions"><button className="adm-button line-reveal" data-testid={`button-reveal-line-${item.id}`} onClick={() => { toggleReveal(item.id); setFocused(focused === item.id ? null : item.id); }} aria-expanded={revealed.includes(item.id)}>{revealed.includes(item.id) ? <EyeOff size={15} /> : <Eye size={15} />}{revealed.includes(item.id) ? 'Hide original line' : 'Reveal original line'}</button></div></div>{revealed.includes(item.id) && <div className="adm-sensitive"><div><span className="adm-sensitive-lock"><LockKeyhole size={13} /> SENSITIVE SELLER SUBMISSION</span><p>{item.originalLine || 'No original line was submitted.'}</p></div><span className="adm-sensitive-watermark"><Fingerprint size={21} /></span></div>}</article>)}</div>}
    <div className="adm-data-note"><ShieldCheck size={14} /><span>Original seller lines are restricted to authorized admin review and are never written to the browser console.</span></div>
  </div>;
}

function Sellers({ sellers, loading, error, retry, pendingId, onToggle }: { sellers?: Array<{ id: string; displayName: string; email: string; postingRestricted: boolean; activeListings: number; soldListings: number; invalidListings: number; lifetimeSales: number; availableBalance: number; pendingWithdrawalAmount: number; saleCount: number }>; loading: boolean; error: boolean; retry: () => void; pendingId?: string; onToggle: (id: string, restricted: boolean) => void }) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => (sellers ?? []).filter((seller) => `${seller.displayName} ${seller.email} ${seller.id}`.toLowerCase().includes(query.toLowerCase())), [sellers, query]);
  return <div className="adm-content">
    <PageHeading eyebrow="MARKETPLACE / PARTNERS" title="Seller health" detail="A measured view of seller activity, listing quality, and available funds." actions={<button className="adm-button quiet" onClick={retry}><RefreshCw size={15} /> Refresh</button>} />
    <div className="adm-seller-summary"><div><span className="adm-summary-icon"><Users size={17} /></span><span>SELLER DIRECTORY</span></div><p>Review seller performance and restrict new postings when needed.</p><label className="adm-search compact"><Search size={15} /><input data-testid="input-seller-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a seller" /></label></div>
    {loading ? <div className="adm-table-shell"><div className="adm-table-skeleton">{[0, 1, 2, 3].map((i) => <i key={i} />)}</div></div> : error ? <ErrorPanel title="Seller directory unavailable" detail="We couldn't load seller health data." retry={retry} /> : filtered.length === 0 ? <EmptyPanel title="No sellers found" detail={query ? 'Try another name or email address.' : 'Seller profiles will appear here when available.'} icon={<Users size={24} />} /> :
      <div className="adm-table-shell"><div className="adm-table-scroll"><table className="adm-table"><thead><tr><th>SELLER</th><th>POSTING</th><th>ACTIVE</th><th>SOLD</th><th>INVALID</th><th>SALES VALUE</th><th>AVAILABLE</th><th>PENDING</th><th>ACTION</th></tr></thead><tbody>{filtered.map((seller) => <tr key={seller.id} data-testid={`row-seller-${seller.id}`}><td><div className="adm-seller-cell"><span className="adm-avatar seller-avatar">{initials(seller.displayName)}</span><span><b>{seller.displayName}</b><small>{seller.email}</small></span></div></td><td><span className={`adm-posting-status ${seller.postingRestricted ? 'restricted' : ''}`}><i />{seller.postingRestricted ? 'Restricted' : 'Open'}</span></td><td className="adm-number">{seller.activeListings}</td><td className="adm-number">{seller.soldListings}<small className="adm-inline-sub">{seller.saleCount} sales</small></td><td><span className={`adm-invalid-count ${seller.invalidListings > 0 ? 'has-invalid' : ''}`}>{seller.invalidListings}</span></td><td className="adm-money-cell">{money(seller.lifetimeSales)}</td><td className="adm-money-cell">{money(seller.availableBalance)}</td><td className="adm-money-cell">{money(seller.pendingWithdrawalAmount)}</td><td><button disabled={pendingId === seller.id} className={`adm-table-action ${seller.postingRestricted ? 'restore' : 'restrict'}`} data-testid={`button-restriction-${seller.id}`} onClick={() => onToggle(seller.id, !seller.postingRestricted)}>{pendingId === seller.id ? <LoaderCircle size={13} className="adm-spin" /> : seller.postingRestricted ? 'Restore' : 'Restrict'}</button></td></tr>)}</tbody></table></div><div className="adm-table-footer"><span>{filtered.length} sellers shown</span><span><LockKeyhole size={12} /> Internal seller metrics</span></div></div>}
    <div className="adm-data-note"><AlertCircle size={14} /><span>Restricting a seller prevents new listings. Existing listings and balances are not changed.</span></div>
  </div>;
}

type AdminCustomerRecord = {
  id: string;
  username: string;
  email: string;
  createdAt: string;
  orderCount: number;
  voucherCount: number;
  lifetimeSpend: number;
  walletBalance: number;
  lastPurchaseAt: string | null;
};

function Customers({ customers, total, page, pageSize, loading, error, retry, search, onSearch, onPage }: {
  customers?: AdminCustomerRecord[];
  total?: number;
  page: number;
  pageSize: number;
  loading: boolean;
  error: boolean;
  retry: () => void;
  search: string;
  onSearch: (value: string) => void;
  onPage: (page: number) => void;
}) {
  const rows = customers ?? [];
  const totalCustomers = total ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCustomers / pageSize));
  return <div className="adm-content">
    <PageHeading eyebrow="MARKETPLACE / MEMBERS" title="Customer directory" detail="Review customer accounts, purchase activity, net spend, and current wallet balances." actions={<button className="adm-button quiet" onClick={retry}><RefreshCw size={15} /> Refresh</button>} />
    <div className="adm-seller-summary adm-customer-summary">
      <div><span className="adm-summary-icon"><UserRound size={17} /></span><span>CUSTOMER ACCOUNTS</span></div>
      <p>{totalCustomers.toLocaleString()} matching account{totalCustomers === 1 ? "" : "s"}{totalCustomers > rows.length ? ` · latest ${rows.length} shown` : ""}</p>
      <label className="adm-search compact"><Search size={15} /><input data-testid="input-customer-search" aria-label="Search customers by name or email" value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Find a customer" /></label>
    </div>
    {loading ? <div className="adm-table-shell"><div className="adm-table-skeleton">{[0, 1, 2, 3].map((i) => <i key={i} />)}</div></div> : error ? <ErrorPanel title="Customer directory unavailable" detail="We couldn't load customer purchase statistics." retry={retry} /> : rows.length === 0 ? <EmptyPanel title="No customers found" detail={search ? "Try another name or email address." : "Customer accounts will appear here when available."} icon={<UserRound size={24} />} /> :
      <div className="adm-table-shell"><div className="adm-table-scroll"><table className="adm-table adm-customer-table"><thead><tr><th>CUSTOMER</th><th>JOINED</th><th>ORDERS</th><th>VOUCHERS</th><th>NET SPEND</th><th>WALLET</th><th>LAST PURCHASE</th></tr></thead><tbody>{rows.map((customer) => <tr key={customer.id} data-testid={`row-customer-${customer.id}`}><td><div className="adm-seller-cell"><span className="adm-avatar seller-avatar">{initials(customer.username)}</span><span><b>{customer.username}</b><small>{customer.email}</small></span></div></td><td>{date(customer.createdAt)}</td><td className="adm-number">{customer.orderCount}</td><td className="adm-number">{customer.voucherCount}</td><td className="adm-money-cell">{money(customer.lifetimeSpend)}</td><td className="adm-money-cell">{money(customer.walletBalance)}</td><td>{customer.lastPurchaseAt ? date(customer.lastPurchaseAt) : <span className="adm-customer-no-purchase">No purchases</span>}</td></tr>)}</tbody></table></div><div className="adm-table-footer"><span>{rows.length} shown · {totalCustomers} matching</span><span><LockKeyhole size={12} /> Admin-only customer data</span></div></div>}
    {!loading && !error && totalPages > 1 && <nav className="adm-customer-pagination" aria-label="Customer results pages"><button type="button" disabled={page <= 1} onClick={() => onPage(Math.max(1, page - 1))}>Previous</button><span>Page {page} of {totalPages}</span><button type="button" disabled={page >= totalPages} onClick={() => onPage(Math.min(totalPages, page + 1))}>Next</button></nav>}
    <div className="adm-data-note"><ShieldCheck size={14} /><span>Net spend excludes refunded purchases. Wallet balances show each customer's current balance.</span></div>
  </div>;
}

type AdminTicketStatus = 'OPEN' | 'WAITING_CUSTOMER';
type AdminTicketSummary = {
  id: string;
  subject: string;
  status: AdminTicketStatus;
  createdAt: string | Date;
  updatedAt: string | Date;
  lastMessagePreview: string;
  lastMessageAt: string | Date;
  messageCount: number;
  customer: { id: string; username: string; email: string };
};
type AdminTicketThread = AdminTicketSummary & {
  messages: Array<{
    id: string;
    senderRole: 'CUSTOMER' | 'ADMIN';
    senderName: string;
    body: string;
    createdAt: string | Date;
  }>;
};

function AdminTickets() {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState<'ALL' | AdminTicketStatus>('ALL');
  const [search, setSearch] = useState('');
  const [reply, setReply] = useState('');
  const [sendError, setSendError] = useState('');
  const params = { status, ...(search.trim() ? { search: search.trim() } : {}) };
  const listKey = getGetAdminTicketsQueryKey(params);
  const ticketsQuery = useGetAdminTickets(params, {
    query: { queryKey: listKey, refetchInterval: 15_000 },
  });
  const detailKey = selectedId ? getGetAdminTicketQueryKey(selectedId) : [];
  const detailQuery = useGetAdminTicket(selectedId ?? '', {
    query: {
      enabled: Boolean(selectedId),
      queryKey: detailKey,
      refetchInterval: 10_000,
    },
  });
  const replyMutation = useReplyToAdminTicket();
  const tickets = (ticketsQuery.data?.tickets ?? []) as AdminTicketSummary[];
  const detail = detailQuery.data as AdminTicketThread | undefined;
  const formatTicketTime = (value: string | Date) =>
    new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(String(value)));

  const sendReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedId || !reply.trim()) return;
    setSendError('');
    try {
      await replyMutation.mutateAsync({
        ticketId: selectedId,
        data: { message: reply.trim() },
      });
      setReply('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: detailKey }),
        queryClient.invalidateQueries({ queryKey: listKey }),
      ]);
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'The reply could not be sent.');
    }
  };

  return <div className="adm-content">
    <PageHeading eyebrow="CUSTOMER CARE / INBOX" title="Support tickets" detail="Read customer requests and reply in a private, persistent conversation." actions={<button className="adm-button quiet" onClick={() => { void ticketsQuery.refetch(); if (selectedId) void detailQuery.refetch(); }}><RefreshCw size={15} /> Refresh</button>} />
    <div className="adm-ticket-toolbar">
      <label className="adm-search"><Search size={15} /><input aria-label="Search support tickets" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search subject, customer, or ticket ID" /></label>
      <label className="adm-select-wrap"><SlidersHorizontal size={14} /><select aria-label="Filter support tickets by status" value={status} onChange={(event) => setStatus(event.target.value as 'ALL' | AdminTicketStatus)}><option value="ALL">All tickets</option><option value="OPEN">Needs support</option><option value="WAITING_CUSTOMER">Waiting on customer</option></select><ChevronDown size={14} /></label>
      <span className="adm-result-count">{tickets.length} {tickets.length === 1 ? 'ticket' : 'tickets'}</span>
    </div>
    <div className="adm-ticket-workspace">
      <section className="adm-ticket-queue" aria-label="Support ticket inbox">
        <div className="adm-ticket-queue-head"><div><span className="adm-eyebrow">INBOX</span><h2>Customer requests</h2></div><span className="adm-ticket-count">{tickets.length}</span></div>
        {ticketsQuery.isLoading ? <div className="adm-list-skeleton">{[0, 1, 2].map((item) => <div key={item} className="adm-list-skeleton-row" />)}</div>
          : ticketsQuery.isError ? <div className="adm-ticket-empty"><b>Inbox unavailable</b><p>We couldn't load support tickets.</p><button className="adm-button quiet" onClick={() => void ticketsQuery.refetch()}>Try again</button></div>
            : tickets.length === 0 ? <div className="adm-ticket-empty"><MessageSquare size={20} /><b>No tickets in this view</b><p>{search || status !== 'ALL' ? 'Try another search or status filter.' : 'New customer requests will appear here.'}</p></div>
              : <div className="adm-ticket-list">{tickets.map((ticket) => <button key={ticket.id} type="button" onClick={() => { setSelectedId(ticket.id); setSendError(''); }} className={`adm-ticket-list-item ${selectedId === ticket.id ? 'is-selected' : ''}`} aria-current={selectedId === ticket.id ? 'true' : undefined}>
                <div className="adm-ticket-list-top"><b>{ticket.subject}</b><span className={`adm-ticket-status ${ticket.status === 'OPEN' ? 'needs-reply' : ''}`}>{ticket.status === 'OPEN' ? 'Needs reply' : 'Waiting'}</span></div>
                <span className="adm-ticket-customer">{ticket.customer.username} · {ticket.customer.email}</span>
                <p>{ticket.lastMessagePreview}</p>
                <div className="adm-ticket-list-foot"><span>{ticket.messageCount} message{ticket.messageCount === 1 ? '' : 's'}</span><time>{formatTicketTime(ticket.lastMessageAt)}</time></div>
              </button>)}</div>}
      </section>

      <section className="adm-ticket-detail" aria-label="Ticket conversation">
        {!selectedId ? <div className="adm-ticket-empty large"><span className="adm-ticket-empty-icon"><MessageSquare size={20} /></span><b>Select a customer ticket</b><p>Choose a request from the inbox to read the full conversation and reply.</p></div>
          : detailQuery.isLoading ? <div className="adm-ticket-empty large"><LoaderCircle size={20} className="adm-spin" /><b>Loading conversation</b></div>
            : detailQuery.isError ? <div className="adm-ticket-empty large"><b>Conversation unavailable</b><p>This ticket may have been removed, or the connection may have failed.</p><button className="adm-button quiet" onClick={() => void detailQuery.refetch()}>Try again</button></div>
              : detail ? <>
                <div className="adm-ticket-detail-head"><div className="adm-ticket-customer-avatar">{initials(detail.customer.username)}</div><div className="adm-ticket-detail-title"><span className="adm-eyebrow">CUSTOMER REQUEST</span><h2>{detail.subject}</h2><p>{detail.customer.username} · {detail.customer.email}</p></div><span className={`adm-ticket-status detail-status ${detail.status === 'OPEN' ? 'needs-reply' : ''}`}>{detail.status === 'OPEN' ? 'Needs reply' : 'Waiting on customer'}</span></div>
                <div className="adm-ticket-messages" aria-live="polite">{detail.messages.map((entry) => <article key={entry.id} className={`adm-ticket-message ${entry.senderRole === 'ADMIN' ? 'from-admin' : 'from-customer'}`}><div className="adm-ticket-message-meta"><b>{entry.senderRole === 'ADMIN' ? 'Support · ' : ''}{entry.senderName}</b><time>{formatTicketTime(entry.createdAt)}</time></div><p>{entry.body}</p></article>)}</div>
                <form className="adm-ticket-reply" onSubmit={(event) => void sendReply(event)}><label htmlFor="admin-ticket-reply">Reply to customer</label><textarea id="admin-ticket-reply" maxLength={5000} required value={reply} onChange={(event) => setReply(event.target.value)} placeholder="Write a clear, helpful response…" /><div className="adm-ticket-reply-foot"><span>{reply.length}/5000</span><button type="submit" disabled={!reply.trim() || replyMutation.isPending} className="adm-button primary">{replyMutation.isPending ? <><LoaderCircle size={14} className="adm-spin" /> Sending</> : <><Send size={14} /> Send reply</>}</button></div>{sendError && <p className="adm-ticket-error" role="alert">{sendError}</p>}</form>
              </> : null}
      </section>
    </div>
    <div className="adm-data-note"><LockKeyhole size={14} /><span>Only signed-in administrators can access this inbox. Replies are saved to the customer’s ticket thread.</span></div>
  </div>;
}

function Payouts({ withdrawals, transfersEnabled, loading, error, retry }: { withdrawals?: Array<{ id: string; sellerId: string; sellerName: string; sellerEmail: string; amount: number; payoutNetwork: string; payoutAddress: string; status: string; createdAt: string }>; transfersEnabled?: boolean; loading: boolean; error: boolean; retry: () => void }) {
  const [showAddresses, setShowAddresses] = useState<string[]>([]);
  const rows = withdrawals ?? [];
  return <div className="adm-content">
    <PageHeading eyebrow="FINANCE / SELLER WITHDRAWALS" title="Payout requests" detail="Review submitted withdrawal destinations and request status. No transfer controls are available." actions={<button className="adm-button quiet" onClick={retry}><RefreshCw size={15} /> Refresh</button>} />
    {!loading && !error && transfersEnabled === false && <div className="adm-callout payout-callout"><span className="adm-callout-icon"><AlertCircle size={17} /></span><div><b>Transfers are disabled</b><p>Requests are visible for operations review only. This workspace cannot send a payout.</p></div><span className="adm-callout-tag">DISABLED</span></div>}
    {loading ? <div className="adm-payout-skeleton">{[0, 1, 2].map((i) => <div key={i} />)}</div> : error ? <ErrorPanel title="Payout requests unavailable" detail="Withdrawal records could not be retrieved." retry={retry} /> : rows.length === 0 ? <EmptyPanel title="No payout requests" detail="New seller withdrawal requests will appear here for review." icon={<CircleDollarSign size={24} />} /> :
      <div className="adm-payout-list">{rows.map((item) => <article key={item.id} className="adm-payout-card" data-testid={`card-withdrawal-${item.id}`}><div className="adm-payout-top"><div className="adm-payout-amount"><span>REQUESTED AMOUNT</span><b>{money(item.amount)}</b></div><StatusChip value={item.status} /><span className="adm-payout-date">{date(item.createdAt)}</span></div><div className="adm-payout-body"><div className="adm-payout-seller"><span className="adm-avatar seller-avatar">{initials(item.sellerName)}</span><div><b>{item.sellerName}</b><small>{item.sellerEmail}</small></div></div><div className="adm-payout-network"><span>PAYOUT NETWORK</span><b>{item.payoutNetwork}</b></div><div className="adm-payout-destination"><span>DESTINATION ADDRESS</span><div><code>{showAddresses.includes(item.id) ? item.payoutAddress : maskAddress(item.payoutAddress)}</code><button type="button" data-testid={`button-address-${item.id}`} aria-label={showAddresses.includes(item.id) ? 'Mask payout address' : 'Reveal payout address'} onClick={() => setShowAddresses((current) => current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id])}>{showAddresses.includes(item.id) ? <EyeOff size={14} /> : <Eye size={14} />}</button></div></div></div><div className="adm-payout-footer"><span>REQUEST ID <b>{item.id}</b></span><span>SELLER REF <b>{item.sellerId}</b></span><span className="adm-readonly"><LockKeyhole size={12} /> REVIEW ONLY</span></div></article>)}</div>}
    <div className="adm-data-note"><ShieldCheck size={14} /><span>Destination addresses are masked until explicitly revealed. This view does not initiate transfers.</span></div>
  </div>;
}

function maskAddress(address: string) {
  if (!address) return 'Address unavailable';
  return `${address.slice(0, 5)}${'•'.repeat(Math.min(Math.max(address.length - 9, 5), 18))}${address.slice(-4)}`;
}

function StatusChip({ value }: { value: string }) {
  const text = value.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase());
  return <span className={`adm-status status-${value.toLowerCase()}`}><i />{text}</span>;
}

function ErrorPanel({ title, detail, retry }: { title: string; detail: string; retry: () => void }) {
  return <div className="adm-state-panel error-state"><span className="adm-state-icon"><AlertCircle size={21} /></span><h2>{title}</h2><p>{detail}</p><button className="adm-button quiet" onClick={retry}><RefreshCw size={14} /> Try again</button></div>;
}
function EmptyPanel({ title, detail, icon = <Activity size={23} /> }: { title: string; detail: string; icon?: ReactNode }) {
  return <div className="adm-state-panel"><span className="adm-state-icon">{icon}</span><h2>{title}</h2><p>{detail}</p></div>;
}
function SkeletonGrid() {
  return <><div className="adm-metrics-grid">{[0, 1, 2, 3].map((item) => <div className="adm-metric-skeleton" key={item}><i /><b /><span /></div>)}</div><div className="adm-dashboard-lower"><div className="adm-panel-skeleton" /><div className="adm-panel-skeleton" /></div></>;
}

export default AdminApp;