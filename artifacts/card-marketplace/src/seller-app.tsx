import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { LocalAuthProvider, useLocalAuth } from "./auth-context";
import { mapTokens, scanInventoryText, type ParsedInventoryRow } from "./lib/seller-inventory-parser";
import {
  Activity,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BadgeDollarSign,
  BarChart3,
  Check,
  ChevronDown,
  CircleHelp,
  Clock3,
  CreditCard,
  FileSpreadsheet,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Pencil,
  Plus,
  KeyRound,
  ShieldCheck,
  Store,
  Upload,
  UserRound,
  Wallet,
  X,
} from "lucide-react";
import {
  Link,
  Redirect,
  Route,
  Router,
  Switch,
  useLocation,
} from "wouter";
import "./seller.css";

const SELLER_BASE = "/seller";

type SellerProfile = {
  seller_id: string;
  display_name: string;
  email: string;
  bio: string;
  payout_network: string | null;
  payout_address: string | null;
  created_at: string;
};

type SellerStats = {
  activeListings: number;
  soldListings: number;
  lifetimeSales: number;
  availableBalance: number;
  saleCount: number;
};

type SellerActivity = {
  id: string;
  entry_type: "SALE_CREDIT" | "WITHDRAWAL_RESERVED";
  amount: string | number;
  currency: string;
  created_at: string;
  title?: string | null;
};

type DailySale = { day: string; orders: number; sales: number };
type Listing = {
  id: string;
  internalId?: string;
  title: string;
  token: string;
  binPrefix?: string;
  price: number;
  status: string;
  city: string;
  country: string;
  stateRegion: string;
  postalCode: string;
  brand: string;
  voucherType: string;
  voucherLevel: string;
  issuingInstitution: string;
  baseBatchNumber: string;
  refundAllowed: boolean;
  voucherDate: string;
  pin: string;
  holderName: string;
  address: string;
  email: string;
  phone: string;
  ip: string;
  userAgent: string;
  rawLine: string;
  issuerNetwork?: string;
};
type SellerApiState<T> = {
  data: T | null;
  loading: boolean;
  error: string;
  reload: () => void;
};

declare global {
  interface Window {
    XLSX?: {
      read: (data: Uint8Array, options: { type: "array" }) => {
        SheetNames: string[];
        Sheets: Record<string, unknown>;
      };
      utils: {
        sheet_to_json: (sheet: unknown, options: { header: 1; defval: string }) => unknown[][];
      };
    };
  }
}

class SellerApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "SellerApiError";
  }
}

async function sellerApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new SellerApiError(
      typeof body.message === "string"
        ? body.message
        : `Request failed (${response.status}).`,
      response.status,
    );
  }
  return body as T;
}

function useSellerApi<T>(path: string, enabled?: boolean): SellerApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(Boolean(enabled));
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);

  const reload = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    sellerApi<T>(path)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : "Could not load seller data.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [enabled, path, version]);

  return { data, loading, error, reload };
}

function money(value: number | string | null | undefined) {
  const number = Number(value ?? 0);
  return Number.isFinite(number)
    ? number.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : "$0.00";
}

function dateLabel(value: string | Date) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "Date unavailable"
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function SellerRoutes() {
  return (
    <Switch>
      <Route path="/sign-in/*?">
        <AuthPage />
      </Route>
      <Route path="/sign-up/*?">
        <AuthPage />
      </Route>
      <Route path="/">
        <SellerHome />
      </Route>
      <Route path="/dashboard">
        <PrivateSellerPage><DashboardPage /></PrivateSellerPage>
      </Route>
      <Route path="/upload">
        <PrivateSellerPage><UploadPage /></PrivateSellerPage>
      </Route>
      <Route path="/listings">
        <PrivateSellerPage><ListingsPage /></PrivateSellerPage>
      </Route>
      <Route path="/wallet">
        <PrivateSellerPage><WalletPage /></PrivateSellerPage>
      </Route>
      <Route path="/statistics">
        <PrivateSellerPage><StatisticsPage /></PrivateSellerPage>
      </Route>
      <Route path="/profile">
        <PrivateSellerPage><ProfilePage /></PrivateSellerPage>
      </Route>
      <Route path="/rejected">
        <PrivateSellerPage><RejectedVouchersPage /></PrivateSellerPage>
      </Route>
      <Route path="/sessions">
        <PrivateSellerPage><SessionManagerPage /></PrivateSellerPage>
      </Route>
      <Route>
        <SellerHome />
      </Route>
    </Switch>
  );
}

export default function SellerApp() {
  return (
    <LocalAuthProvider accountType="seller">
      <Router base={SELLER_BASE}>
        <SellerRoutes />
      </Router>
    </LocalAuthProvider>
  );
}

function AuthPage() {
  const [location] = useLocation();
  const { user, isLoaded, register, signIn } = useLocalAuth();
  const isSignUp = location.startsWith("/sign-up");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const memberSignedIn = Boolean(user && !user.isSeller && !user.isAdmin);

  if (!isLoaded) return <LoadingScreen />;
  if (user?.isSeller) return <Redirect to="/dashboard" />;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (isSignUp) {
        await register({ username: username.trim(), email, password, accountType: "seller" });
      } else {
        await signIn({ email, password, accountType: "seller" });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Authentication could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="seller-auth-screen">
      <div className="seller-auth-back"><Link href="/"><ArrowLeft size={15} /> Back to seller home</Link></div>
      <div className="seller-auth-brand">
        <span className="seller-brand-mark"><Store size={20} /></span>
        <span>Card Market <b>Seller Studio</b></span>
      </div>
      <section className="seller-auth-widget">
        <div className="seller-auth-info seller-card">
          <span className="seller-auth-info-icon"><CircleHelp size={16} /></span>
          <div>
            <strong>
              {memberSignedIn
                ? "A member account is currently signed in"
                : isSignUp
                  ? "Create your seller account"
                  : "Sign in to your seller account"}
            </strong>
            <p>
              {memberSignedIn
                ? "Customer and seller access use separate accounts. Register with a different email to create seller access, or sign in to an existing seller account."
                : "Seller access is separate from customer and admin access. Use the email and password for your seller account."}
            </p>
          </div>
        </div>
        <div className="seller-code-card seller-card">
          <div className="seller-code-icon"><KeyRound size={22} /></div>
          <div className="seller-code-heading">
            <h1>{isSignUp ? "Open seller studio" : "Welcome back"}</h1>
            <p>{isSignUp ? "Create an account to upload inventory and manage your seller ledger." : "Use the email and password for your seller account."}</p>
          </div>
          <form className="seller-code-form" onSubmit={(event) => void submit(event)}>
            {isSignUp ? (
              <label className="seller-code-field">
                <span>Seller name</span>
                <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="Your shop name" autoComplete="name" minLength={2} maxLength={80} required disabled={busy} />
              </label>
            ) : null}
            <label className="seller-code-field">
              <span>Email address</span>
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" required disabled={busy} />
            </label>
            <label className="seller-code-field">
              <span>Password</span>
              <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" autoComplete={isSignUp ? "new-password" : "current-password"} minLength={8} maxLength={128} required disabled={busy} />
            </label>
            {error ? <p className="seller-code-error" role="alert">{error}</p> : null}
            <button className="seller-button seller-button-primary seller-code-submit" type="submit" disabled={busy}>
              {busy ? "Please wait…" : isSignUp ? "Create seller account" : "Sign in"}
              {!busy && <ArrowRight size={15} />}
            </button>
          </form>
          <p className="seller-code-switch">
            {isSignUp ? "Already have seller access?" : "New to Seller Studio?"}{" "}
            <Link className="seller-text-link" href={isSignUp ? "/sign-in" : "/sign-up"}>
              {isSignUp ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </div>
      </section>
      <p className="seller-auth-note"><ShieldCheck size={14} /> Passwords are stored as salted one-way hashes.</p>
    </main>
  );
}

function SellerHome() {
  const { user, isLoaded } = useLocalAuth();
  if (!isLoaded) return <LoadingScreen />;
  if (user?.isSeller) return <Redirect to="/dashboard" />;

  return (
    <main className="seller-landing">
      <header className="seller-landing-top">
        <Link className="seller-brand" href="/">
          <span className="seller-brand-mark"><Store size={20} /></span>
          <span>Card Market <b>Seller Studio</b></span>
        </Link>
        <div className="seller-landing-actions">
          <Link className="seller-button seller-button-quiet" href="/sign-in">Sign in</Link>
          <Link className="seller-button seller-button-primary" href="/sign-up">Create seller account <ArrowRight size={15} /></Link>
        </div>
      </header>
      <section className="seller-landing-hero">
        <div className="seller-landing-copy">
          <span className="seller-kicker"><span className="seller-live-dot" /> Seller workspace</span>
          <h1>Your inventory.<br /><em>Your earnings.</em><br />One clear view.</h1>
          <p>Upload inventory, follow every sale into your seller ledger, and manage crypto payout requests in one place.</p>
          <div className="seller-landing-actions seller-landing-hero-actions">
            <Link className="seller-button seller-button-primary seller-button-large" href="/sign-up">Get started <ArrowRight size={17} /></Link>
            <Link className="seller-button seller-button-quiet seller-button-large" href="/sign-in">I already have an account</Link>
          </div>
          <div className="seller-landing-trust"><ShieldCheck size={15} /> Your seller records are private to your account.</div>
        </div>
        <div className="seller-landing-preview" aria-label="Seller dashboard preview">
          <div className="seller-preview-top"><span><i /> Seller overview</span><span>LAST 30 DAYS <ChevronDown size={13} /></span></div>
          <div className="seller-preview-total"><span>Sales tracked</span><strong>$2,840.00</strong><small><ArrowUpRight size={13} /> Earnings credited per sale</small></div>
          <div className="seller-preview-graph">
            {[27, 41, 34, 53, 47, 68, 56, 75, 63, 89, 76, 100].map((height, index) => (
              <span key={index} style={{ height: `${height}%` }} className={index === 11 ? "is-current" : ""} />
            ))}
          </div>
          <div className="seller-preview-footer"><span><b>12</b> sold</span><span><b>8</b> active</span><span><b>$640</b> available</span></div>
        </div>
      </section>
      <section className="seller-landing-features">
        <div><span className="seller-feature-icon"><Package size={18} /></span><strong>Inventory</strong><p>Upload and review items before listing them.</p></div>
        <div><span className="seller-feature-icon"><Wallet size={18} /></span><strong>Seller ledger</strong><p>Sales credits stay attached to your private seller account.</p></div>
        <div><span className="seller-feature-icon"><BarChart3 size={18} /></span><strong>Sales view</strong><p>See what sold and track earnings over time.</p></div>
      </section>
      <footer className="seller-landing-footer">Seller Studio · part of Card Market <a href="/">Return to marketplace</a></footer>
    </main>
  );
}

function PrivateSellerPage({ children }: { children: ReactNode }) {
  const { user, isLoaded } = useLocalAuth();
  if (!isLoaded) return <LoadingScreen />;
  if (!user) return <Redirect to="/" />;
  if (!user.isSeller) return <Redirect to="/sign-in" />;
  return <SellerLayout>{children}</SellerLayout>;
}

const navItems = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { href: "/upload", label: "Upload inventory", icon: Upload },
  { href: "/listings", label: "My listings", icon: Package },
  { href: "/wallet", label: "Wallet & ledger", icon: Wallet },
  { href: "/statistics", label: "Sales statistics", icon: BarChart3 },
  { href: "/profile", label: "Profile", icon: UserRound },
  { href: "/rejected", label: "Rejected vouchers", icon: FileText },
  { href: "/sessions", label: "Session manager", icon: ShieldCheck },
];

function SellerLayout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const { user, signOut } = useLocalAuth();
  const displayName = user?.username || user?.email || "Seller";
  const activeNav = navItems.find((item) => location === item.href)?.label ?? "Seller Studio";

  return (
    <div className="seller-workspace">
      <button
        type="button"
        className={`seller-mobile-scrim ${menuOpen ? "is-open" : ""}`}
        aria-label="Close menu"
        onClick={() => setMenuOpen(false)}
      />
      <aside className={`seller-sidebar ${menuOpen ? "is-open" : ""}`}>
        <Link href="/dashboard" className="seller-sidebar-brand" onClick={() => setMenuOpen(false)}>
          <span className="seller-brand-mark"><Store size={18} /></span>
          <span>Card Market <b>Seller Studio</b></span>
        </Link>
        <div className="seller-sidebar-label">WORKSPACE</div>
        <nav className="seller-nav" aria-label="Seller pages">
          {navItems.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className={`seller-nav-link ${location === href ? "is-active" : ""}`}
              onClick={() => setMenuOpen(false)}
            >
              <Icon size={17} strokeWidth={1.8} />
              <span>{label}</span>
              {location === href && <span className="seller-nav-active-dot" />}
            </Link>
          ))}
        </nav>
        <div className="seller-sidebar-bottom">
          <a className="seller-nav-link" href="/" target="_self"><Store size={17} /><span>Customer marketplace</span><ArrowUpRight size={14} /></a>
          <div className="seller-sidebar-help"><CircleHelp size={17} /><span><strong>Need a hand?</strong><small>Check your listing before publishing.</small></span></div>
          <button className="seller-account" type="button" onClick={() => void signOut()}>
            <span className="seller-avatar">{displayName.slice(0, 1).toUpperCase()}</span>
            <span className="seller-account-copy"><strong>{displayName}</strong><small>Seller account</small></span>
            <LogOut size={15} />
          </button>
        </div>
      </aside>

      <div className="seller-main">
        <header className="seller-topbar">
          <div className="seller-topbar-left">
            <button type="button" className="seller-menu-toggle" aria-label="Open seller menu" onClick={() => setMenuOpen(true)}><Menu size={19} /></button>
            <div><span className="seller-topbar-overline">CARD MARKET / SELLER</span><strong>{activeNav}</strong></div>
          </div>
          <div className="seller-topbar-actions">
            <span className="seller-secure-chip"><span /> Seller account secured</span>
            <Link className="seller-compact-avatar" href="/profile" title="Open profile">{displayName.slice(0, 1).toUpperCase()}</Link>
          </div>
        </header>
        <main className="seller-content">{children}</main>
      </div>
    </div>
  );
}

function DashboardPage() {
  const { isSignedIn } = useLocalAuth();
  const dashboard = useSellerApi<{ stats: SellerStats; recentActivity: SellerActivity[] }>("/seller/dashboard", isSignedIn);
  const stats = dashboard.data?.stats;
  const recent = dashboard.data?.recentActivity ?? [];

  return (
    <div className="seller-page">
      <PageHeading
        eyebrow="SHOP OVERVIEW"
        title="Good to see you."
        description="A current view of your listings, sales, and seller balance."
        action={<Link className="seller-button seller-button-primary" href="/upload"><Plus size={16} /> Add inventory</Link>}
      />
      {dashboard.error && <InlineError message={dashboard.error} onRetry={dashboard.reload} />}
      <div className="seller-metric-grid">
        <MetricCard title="Lifetime sales" value={money(stats?.lifetimeSales)} icon={BadgeDollarSign} detail={`${stats?.saleCount ?? 0} completed sales`} accent="mint" />
        <MetricCard title="Available balance" value={money(stats?.availableBalance)} icon={Wallet} detail="In your seller ledger" accent="violet" />
        <MetricCard title="Items sold" value={String(stats?.soldListings ?? 0)} icon={Activity} detail="Across your listings" accent="amber" />
        <MetricCard title="Active listings" value={String(stats?.activeListings ?? 0)} icon={Package} detail="Visible to marketplace customers" accent="blue" />
      </div>
      <div className="seller-dashboard-grid">
        <section className="seller-card seller-chart-card">
          <div className="seller-card-heading"><div><span className="seller-card-overline">RECENT SALES</span><h2>Sales activity</h2></div><Link className="seller-text-link" href="/statistics">View statistics <ArrowRight size={14} /></Link></div>
          <MiniSalesChart />
        </section>
        <section className="seller-card seller-activity-card">
          <div className="seller-card-heading"><div><span className="seller-card-overline">LATEST UPDATES</span><h2>Recent activity</h2></div><Link className="seller-icon-link" href="/wallet" aria-label="Open wallet"><ArrowUpRight size={17} /></Link></div>
          {dashboard.loading ? <LoadingInline /> : recent.length ? <ActivityList items={recent.slice(0, 5)} /> : <EmptyState icon={Activity} title="No activity yet" body="Completed sales and payout requests will appear here." />}
        </section>
      </div>
      <section className="seller-quick-start">
        <div className="seller-quick-icon"><ShieldCheck size={20} /></div>
        <div><strong>Seller IDs stay private</strong><p>Your listings are linked to your seller account internally. Customers only receive the marketplace listing details.</p></div>
        <Link className="seller-text-link" href="/profile">Manage profile <ArrowRight size={14} /></Link>
      </section>
    </div>
  );
}

function MiniSalesChart() {
  const { isSignedIn } = useLocalAuth();
  const { data, loading } = useSellerApi<{ dailySales: DailySale[] }>("/seller/stats", isSignedIn);
  const points = data?.dailySales ?? [];
  const max = Math.max(...points.map((point) => point.sales), 1);
  if (loading) return <div className="seller-chart-loading"><LoadingInline /></div>;
  if (!points.length) {
    return <div className="seller-chart-empty"><span className="seller-chart-empty-icon"><BarChart3 size={20} /></span><strong>Sales will show here</strong><p>Once an item sells, your daily earnings will be tracked here.</p></div>;
  }
  return (
    <div className="seller-chart-wrap">
      <div className="seller-chart-summary"><strong>{money(points.reduce((sum, point) => sum + point.sales, 0))}</strong><span>credited in the last 30 days</span></div>
      <div className="seller-bar-chart" role="img" aria-label="Daily seller credits for the last 30 days">
        {points.slice(-14).map((point) => (
          <div className="seller-bar-column" key={point.day} title={`${dateLabel(point.day)} · ${money(point.sales)}`}>
            <span style={{ height: `${Math.max(4, (point.sales / max) * 100)}%` }} />
            <small>{new Date(`${point.day}T12:00:00`).toLocaleDateString("en-US", { day: "numeric" })}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

const MAX_INVENTORY_VOUCHERS = 1_000_000;
const PREVIEW_VOUCHER_LIMIT = 100;
const LARGE_INPUT_TEXTAREA_LIMIT = 1_000_000;
const LARGE_PASTE_LIMIT = 250_000;

function yieldToBrowser() {
  return new Promise<void>((resolve) => window.setTimeout(resolve, 0));
}

async function readInventoryBatch(text: string, start: number, maxRows: number) {
  const rows: ParsedInventoryRow[] = [];
  let cursor = start;
  while (cursor < text.length && rows.length < maxRows) {
    const part = scanInventoryText(text, cursor, Math.min(1_000, maxRows - rows.length));
    rows.push(...part.rows);
    if (part.cursor === cursor) break;
    cursor = part.cursor;
    if (cursor < text.length && rows.length < maxRows) await yieldToBrowser();
  }
  return { rows, cursor };
}

function selectUploadBatchSize(totalRows: number) {
  if (totalRows >= 100_000) return 10_000;
  if (totalRows >= 10_000) return 1_000;
  return 100;
}

function UploadPage() {
  type SellerImport = {
    id: string;
    totalVouchers: number;
    receivedVouchers: number;
    processedVouchers: number;
    inserted: number;
    rejected: number;
    duplicates: number;
    status: "RECEIVING" | "PROCESSING" | "COMPLETED" | "FAILED";
    lastError: string | null;
    createdAt: string;
  };
  const { isSignedIn } = useLocalAuth();
  const [rows, setRows] = useState<ParsedInventoryRow[]>([]);
  const [totalRows, setTotalRows] = useState(0);
  const [inputReady, setInputReady] = useState(false);
  const [parsed, setParsed] = useState(false);
  const [uploadCursor, setUploadCursor] = useState(0);
  const [uploadedRows, setUploadedRows] = useState(0);
  const [activeStagingJob, setActiveStagingJob] = useState<{ id: string; received: number } | null>(null);
  const [imports, setImports] = useState<SellerImport[]>([]);
  const [price, setPrice] = useState("48");
  const [refundPolicy, setRefundPolicy] = useState<"" | "REFUNDABLE" | "NON-REFUNDABLE">("");
  const [fileName, setFileName] = useState("");
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [progress, setProgress] = useState<{ label: string; percent: number; detail: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const sourceTextRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const refundPolicyRef = useRef<HTMLSelectElement>(null);
  const completedImportsRef = useRef(new Set<string>());
  const listings = useSellerApi<{ listings: Listing[] }>("/seller/listings", isSignedIn);

  useEffect(() => {
    if (!isSignedIn) {
      setImports([]);
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        const result = await sellerApi<{ imports: SellerImport[] }>("/seller/imports");
        if (!active) return;
        setImports(result.imports);
        for (const job of result.imports) {
          if (job.status === "COMPLETED" && !completedImportsRef.current.has(job.id)) {
            completedImportsRef.current.add(job.id);
            listings.reload();
          }
        }
      } catch {
        // Keep the page usable if status polling briefly fails; the next poll retries.
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isSignedIn, listings.reload]);

  function getInventoryText() {
    return sourceTextRef.current ?? textareaRef.current?.value ?? "";
  }

  function clearParsedState() {
    setRows([]);
    setTotalRows(0);
    setParsed(false);
    if (!activeStagingJob) {
      setUploadCursor(0);
      setUploadedRows(0);
    }
    setActiveStagingJob(null);
    setProgress(null);
    setStatus(null);
  }

  async function parseInventory() {
    const text = getInventoryText();
    if (!text.length) {
      setStatus({ text: "Paste or upload some inventory vouchers first.", error: true });
      return;
    }
    setBusy(true);
    setRows([]);
    setTotalRows(0);
    setParsed(false);
    setUploadCursor(0);
    setUploadedRows(0);
    setActiveStagingJob(null);
    setStatus({ text: "Scanning inventory; the preview is limited to the first 100 vouchers." });
    setProgress({ label: "Scanning", percent: 0, detail: "Preparing preview" });
    try {
      let cursor = 0;
      let count = 0;
      const preview: ParsedInventoryRow[] = [];
      while (cursor < text.length) {
        const batch = await readInventoryBatch(text, cursor, 10_000);
        cursor = batch.cursor;
        count += batch.rows.length;
        if (preview.length < PREVIEW_VOUCHER_LIMIT) {
          preview.push(...batch.rows.slice(0, PREVIEW_VOUCHER_LIMIT - preview.length));
        }
        if (count > MAX_INVENTORY_VOUCHERS) {
          throw new Error(`A single upload can contain at most ${MAX_INVENTORY_VOUCHERS.toLocaleString()} vouchers.`);
        }
        const percent = Math.min(99, Math.floor((cursor / text.length) * 100));
        setProgress({ label: "Scanning", percent, detail: `${count.toLocaleString()} vouchers checked` });
        await yieldToBrowser();
      }
      if (!count) throw new Error("No voucher numbers were found. Each voucher must start with a voucher number containing at least four digits.");
      setRows(preview);
      setTotalRows(count);
      setParsed(true);
      setStatus({
        text: `Found ${count.toLocaleString()} vouchers. Showing the first ${preview.length.toLocaleString()} for review.`,
      });
      setProgress({ label: "Preview ready", percent: 100, detail: `${count.toLocaleString()} vouchers` });
    } catch (cause) {
      setStatus({ text: cause instanceof Error ? cause.message : "Parsing failed. Check the row format and try again.", error: true });
      setProgress(null);
    } finally {
      setBusy(false);
    }
  }

  async function uploadRows() {
    const text = getInventoryText();
    if (!parsed || !totalRows) {
      setStatus({ text: "Parse your inventory before listing it.", error: true });
      return;
    }
    const listingPrice = Number(price);
    if (!Number.isFinite(listingPrice) || listingPrice <= 0) {
      setStatus({ text: "Enter a listing price greater than zero.", error: true });
      return;
    }
    if (!refundPolicy) {
      setStatus({ text: "Choose refundable or non-refundable before listing.", error: true });
      refundPolicyRef.current?.focus();
      return;
    }

    setBusy(true);
    setStatus({ text: "Saving voucher batches so processing can continue on the server." });
    let cursor = uploadCursor;
    let processed = uploadedRows;
    let stagingJob = activeStagingJob;
    let batchSize = selectUploadBatchSize(totalRows);
    setProgress({
      label: "Saving",
      percent: Math.floor((processed / totalRows) * 100),
      detail: `${processed.toLocaleString()} / ${totalRows.toLocaleString()} vouchers · ${batchSize.toLocaleString()} per batch`,
    });
    try {
      if (!stagingJob) {
        const created = await sellerApi<{ import: SellerImport }>("/seller/imports", {
          method: "POST",
          body: JSON.stringify({
            totalVouchers: totalRows,
            price: listingPrice,
            refundPolicy,
          }),
        });
        stagingJob = { id: created.import.id, received: 0 };
        setActiveStagingJob(stagingJob);
        processed = 0;
        cursor = 0;
      }
      while (processed < totalRows && cursor < text.length) {
        const batch = await readInventoryBatch(text, cursor, batchSize);
        if (!batch.rows.length) {
          cursor = batch.cursor;
          if (cursor >= text.length) break;
          continue;
        }
        let result: { receivedVouchers: number };
        try {
          result = await sellerApi<{ receivedVouchers: number }>(`/seller/imports/${encodeURIComponent(stagingJob.id)}/batches`, {
            method: "POST",
            body: JSON.stringify({
              startIndex: processed,
              rows: batch.rows.map((row) => ({
                primaryId: row.id,
                voucherDate: row.voucherDate,
                pin: row.pin,
                holderName: row.holderName,
                address: row.address,
                city: row.city,
                stateRegion: row.stateRegion,
                country: row.country,
                postal: row.postal,
                email: row.email,
                phone: row.phone,
                ip: row.ip,
                userAgent: row.userAgent,
                rawLine: row.rawLine,
              })),
            }),
          });
        } catch (cause) {
          if (cause instanceof SellerApiError && cause.status === 413 && batchSize > 1) {
            batchSize = Math.max(1, Math.floor(batchSize / 2));
            setStatus({ text: `Request size limit reached; retrying with ${batchSize.toLocaleString()}-voucher batches.` });
            setProgress({
              label: "Saving",
              percent: Math.floor((processed / totalRows) * 100),
              detail: `${processed.toLocaleString()} / ${totalRows.toLocaleString()} vouchers · ${batchSize.toLocaleString()} per batch`,
            });
            continue;
          }
          throw cause;
        }
        cursor = batch.cursor;
        processed = result.receivedVouchers;
        stagingJob = { id: stagingJob.id, received: processed };
        setActiveStagingJob(stagingJob);
        setUploadCursor(cursor);
        setUploadedRows(processed);
        const percent = Math.min(100, Math.floor((processed / totalRows) * 100));
        setProgress({
          label: "Saving",
          percent,
          detail: `${processed.toLocaleString()} / ${totalRows.toLocaleString()} vouchers · ${batchSize.toLocaleString()} per batch`,
        });
        await yieldToBrowser();
      }
      if (processed !== totalRows) {
        throw new Error(`Only ${processed.toLocaleString()} of ${totalRows.toLocaleString()} vouchers were saved.`);
      }
      const queued = await sellerApi<{ import: SellerImport }>(
        `/seller/imports/${encodeURIComponent(stagingJob.id)}/complete`,
        { method: "POST" },
      );
      setImports((current) => [
        queued.import,
        ...current.filter((job) => job.id !== queued.import.id),
      ].slice(0, 10));
      setStatus({
        text: `All ${totalRows.toLocaleString()} vouchers are saved. The server will finish processing them in the background; you can leave this page.`,
      });
      sourceTextRef.current = null;
      if (textareaRef.current) textareaRef.current.value = "";
      setFileName("");
      setRows([]);
      setTotalRows(0);
      setInputReady(false);
      setParsed(false);
      setUploadCursor(0);
      setUploadedRows(0);
      setActiveStagingJob(null);
      setRefundPolicy("");
      setProgress({ label: "Queued", percent: 100, detail: "Background processing continues on the server" });
    } catch (cause) {
      setStatus({
        text: `${processed.toLocaleString()} of ${totalRows.toLocaleString()} vouchers are durably saved. Keep this source loaded and press “Resume upload” to continue. ${cause instanceof Error ? cause.message : "The remaining inventory could not be saved."}`,
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }

  async function retryImport(jobId: string) {
    setBusy(true);
    try {
      const result = await sellerApi<{ import: SellerImport }>(
        `/seller/imports/${encodeURIComponent(jobId)}/complete`,
        { method: "POST" },
      );
      setImports((current) => [result.import, ...current.filter((job) => job.id !== jobId)].slice(0, 10));
    } catch (cause) {
      setStatus({ text: cause instanceof Error ? cause.message : "The import could not be resumed.", error: true });
    } finally {
      setBusy(false);
    }
  }

  function loadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    clearParsedState();
    sourceTextRef.current = null;
    setBusy(true);
    setFileName(file.name);
    if (textareaRef.current) textareaRef.current.value = "";
    setInputReady(false);
    setStatus({ text: `Reading ${file.name}…` });
    const name = file.name.toLowerCase();
    const isExcel = name.endsWith(".xlsx") || name.endsWith(".xls");
    const reader = new FileReader();
    reader.onprogress = (progressEvent) => {
      if (!progressEvent.lengthComputable) return;
      const percent = Math.floor((progressEvent.loaded / progressEvent.total) * 100);
      setProgress({ label: "Reading file", percent, detail: `${percent}% loaded` });
    };
    reader.onerror = () => {
      setStatus({ text: "The file could not be read.", error: true });
      setProgress(null);
      setBusy(false);
    };
    reader.onload = async () => {
      try {
        let text: string;
        if (isExcel) {
          if (!window.XLSX) throw new Error("Spreadsheet reader did not load. Try a CSV or TXT file.");
          await yieldToBrowser();
          const workbook = window.XLSX.read(new Uint8Array(reader.result as ArrayBuffer), { type: "array" });
          const sheet = workbook.Sheets[workbook.SheetNames[0]];
          const sheetRows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
          const lines: string[] = [];
          for (let index = 0; index < sheetRows.length; index += 1_000) {
            for (const line of sheetRows.slice(index, index + 1_000)) {
              const joined = line.map((cell) => String(cell).trim()).filter(Boolean).join("|");
              if (joined) lines.push(joined);
            }
            const percent = Math.min(99, Math.floor(((index + 1_000) / sheetRows.length) * 100));
            setProgress({ label: "Reading spreadsheet", percent, detail: `${Math.min(index + 1_000, sheetRows.length).toLocaleString()} rows converted` });
            await yieldToBrowser();
          }
          text = lines.join("\n");
        } else {
          text = String(reader.result ?? "");
        }
        sourceTextRef.current = text;
        if (textareaRef.current) {
          textareaRef.current.value = text.length <= LARGE_INPUT_TEXTAREA_LIMIT ? text : "";
        }
        setInputReady(Boolean(text.length));
        setStatus({ text: "File loaded. Parse the vouchers to preview them before listing." });
        setProgress(null);
      } catch (cause) {
        setStatus({ text: cause instanceof Error ? cause.message : "This file could not be parsed.", error: true });
        setProgress(null);
      } finally {
        setBusy(false);
      }
    };
    if (isExcel) reader.readAsArrayBuffer(file);
    else reader.readAsText(file);
  }

  return (
    <div className="seller-page">
      <PageHeading
        eyebrow="INVENTORY"
        title="Upload inventory."
        description="Paste or import up to 1,000,000 vouchers. Once the batches are saved, server-side processing continues even if you leave this page."
        action={<Link className="seller-button seller-button-quiet" href="/listings"><Package size={15} /> My listings</Link>}
      />
      <div className="seller-upload-layout">
        <section className="seller-card seller-upload-card">
          <div className="seller-card-heading">
            <div><span className="seller-card-overline">BULK INTAKE</span><h2>Inventory details</h2></div>
            <span className="seller-count-chip"><FileSpreadsheet size={14} /> {parsed ? `${totalRows.toLocaleString()} vouchers` : inputReady ? "Ready to parse" : "0 vouchers"}</span>
          </div>
          <label className="seller-field-label" htmlFor="sellerInventoryInput">Paste inventory vouchers</label>
          <textarea
            ref={textareaRef}
            id="sellerInventoryInput"
            className="seller-textarea seller-mono"
            disabled={busy}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData("text/plain");
              const target = event.currentTarget;
              const replacesAll = !target.value.length
                || (target.selectionStart === 0 && target.selectionEnd === target.value.length);
              if (pasted.length < LARGE_PASTE_LIMIT || !replacesAll) return;
              event.preventDefault();
              sourceTextRef.current = pasted;
              target.value = "";
              clearParsedState();
              setInputReady(Boolean(pasted.length));
              setFileName("Pasted inventory");
              setStatus({ text: "Large paste captured without loading it into the text editor. Parse to review the vouchers." });
            }}
            onChange={(event) => {
              sourceTextRef.current = null;
              clearParsedState();
              setInputReady(Boolean(event.currentTarget.value.length));
              setFileName("");
            }}
            placeholder={inputReady && fileName
              ? `${fileName} is loaded and ready. Parse the vouchers to preview them before listing.`
              : "123456789012|07|28|APP-PIN|name|address\ncity|state|ZIP|country|email|phone|IP|user-agent\n987654321098|08|28|APP-PIN|name|address|city|state|ZIP|country|email|phone|IP|user-agent\n\nEach voucher starts with its voucher number. Following lines belong to it until the next voucher number. Pipe-separated field order: voucher number | date month | date year | app PIN | name | address | city | state | ZIP | country | email | phone | IP | user agent"}
            rows={9}
          />
          <div className="seller-upload-bottom">
            <label className="seller-file-button">
              <Upload size={15} /> Choose file
              <input type="file" disabled={busy} accept=".txt,.csv,.xlsx,.xls,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" onChange={loadFile} />
            </label>
            <span className="seller-file-name">{fileName || "TXT · CSV · XLSX · XLS"}</span>
            <span className="seller-upload-hint">First spreadsheet sheet is used.</span>
          </div>
          <div className="seller-form-row seller-price-row">
            <div><label className="seller-field-label" htmlFor="sellerPrice">Price per item</label><p>Customers pay in the marketplace's current currency.</p></div>
            <div className="seller-input-with-prefix"><span>$</span><input id="sellerPrice" type="number" min="0.01" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} disabled={busy} /></div>
          </div>
          <div className="seller-form-row seller-refund-row">
            <div><label className="seller-field-label" htmlFor="sellerRefundPolicy">Refund policy <span className="seller-required-mark">*</span></label><p>Choose one policy for every item in this upload.</p></div>
            <div className="seller-select-wrap seller-refund-select">
              <select
                ref={refundPolicyRef}
                id="sellerRefundPolicy"
                value={refundPolicy}
                onChange={(event) => setRefundPolicy(event.target.value as typeof refundPolicy)}
                disabled={busy}
                required
                aria-required="true"
              >
                <option value="" disabled>Select a policy</option>
                <option value="REFUNDABLE">Refundable</option>
                <option value="NON-REFUNDABLE">Non-refundable</option>
              </select>
              <ChevronDown size={14} />
            </div>
          </div>
          <div className="seller-upload-actions">
            <button type="button" className="seller-button seller-button-quiet" disabled={busy} onClick={() => {
              sourceTextRef.current = null;
              if (textareaRef.current) textareaRef.current.value = "";
              setInputReady(false);
              setFileName("");
              setRefundPolicy("");
              clearParsedState();
            }}>Clear</button>
            <div>
              <button type="button" className="seller-button seller-button-quiet" disabled={!inputReady || busy} onClick={() => void parseInventory()}><FileText size={15} /> Parse and preview</button>
              <button type="button" className="seller-button seller-button-primary" disabled={!parsed || !totalRows || busy} onClick={() => void uploadRows()}>{busy ? "Saving…" : uploadedRows ? "Resume upload" : "Save and list"} <ArrowRight size={15} /></button>
            </div>
          </div>
          {progress && <div className="seller-upload-progress" aria-live="polite">
            <div className="seller-upload-progress-label"><span>{progress.label}</span><b>{progress.percent}%</b></div>
            <div className="seller-upload-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent} aria-label={progress.label}>
              <span style={{ width: `${progress.percent}%` }} />
            </div>
            <small>{progress.detail}</small>
          </div>}
          {status && <p className={`seller-status ${status.error ? "is-error" : "is-success"}`}>{status.error ? <X size={15} /> : <Check size={15} />}{status.text}</p>}
        </section>
        <aside className="seller-upload-aside">
          <div className="seller-callout seller-callout-mint"><span><ShieldCheck size={17} /></span><div><strong>Seller-only preview</strong><p>Private index and metadata fields are masked in the preview. Your internal seller ID is never shown to customers.</p></div></div>
          <div className="seller-card seller-format-card">
            <span className="seller-card-overline">VOUCHER FORMAT</span>
            <h3>Voucher-number boundaries</h3>
            <p>Each voucher starts with its voucher number. Any following non-empty lines belong to that voucher until the next voucher number starts. Separate fields with pipes. TXT, CSV, and Excel files are supported; up to 1,000,000 vouchers are saved in size-limited batches for server-side processing.</p>
            <div className="seller-format-example seller-mono">number | month | year | PIN | name | address | city | state | ZIP | country | email | phone | IP | user agent</div>
          </div>
        </aside>
      </div>
      <section className="seller-card seller-preview-card">
        <div className="seller-card-heading"><div><span className="seller-card-overline">REVIEW BEFORE LISTING</span><h2>Parsed inventory <span className="seller-heading-count">{totalRows.toLocaleString()}</span></h2>{parsed && totalRows > PREVIEW_VOUCHER_LIMIT && <p className="seller-field-helper">Showing the first {PREVIEW_VOUCHER_LIMIT} vouchers so large inventories stay responsive.</p>}</div>{totalRows > 0 && <span className="seller-preview-price">{money(Number(price))} each</span>}</div>
        <div className="seller-table-wrap">
          <table className="seller-table">
            <thead><tr><th>Voucher number</th><th>Date</th><th>City</th><th>State / region</th><th>Country</th><th>Private fields detected</th></tr></thead>
            <tbody>
              {rows.length ? rows.map((row, index) => (
                <tr key={`${row.id}-${index}`}>
                  <td className="seller-id-cell">{row.id}</td>
                  <td>{row.voucherDate || "—"}</td>
                  <td>{row.city || "—"}</td><td>{row.stateRegion || "—"}</td><td>{row.country || "—"}</td>
                  <td><span className="seller-private-value">{[
                    row.pin && "PIN",
                    row.holderName && "Name",
                    row.address && "Address",
                    row.email && "Email",
                    row.phone && "Phone",
                    row.ip && "IP",
                    row.userAgent && "User agent",
                  ].filter(Boolean).join(" · ") || "None"}</span></td>
                </tr>
              )) : <tr><td colSpan={6}><div className="seller-table-empty"><FileSpreadsheet size={19} /><span>Inventory preview will appear here after parsing.</span></div></td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section className="seller-card seller-import-history">
        <div className="seller-card-heading">
          <div><span className="seller-card-overline">SERVER PROCESSING</span><h2>Recent uploads</h2></div>
          <span className="seller-count-chip">{imports.length} jobs</span>
        </div>
        {imports.length ? <div className="seller-import-list">
          {imports.slice(0, 5).map((job) => {
            const percent = job.totalVouchers
              ? Math.min(100, Math.floor((job.processedVouchers / job.totalVouchers) * 100))
              : 0;
            const statusLabel = job.status === "RECEIVING"
              ? "Waiting for upload batches"
              : job.status === "PROCESSING"
                ? `Processing ${job.processedVouchers.toLocaleString()} / ${job.totalVouchers.toLocaleString()}`
                : job.status === "COMPLETED"
                  ? "Complete"
                  : "Needs attention";
            return <div className="seller-import-row" key={job.id}>
              <div className="seller-import-row-top">
                <strong>{job.totalVouchers.toLocaleString()} vouchers</strong>
                <span className={`seller-import-status ${job.status.toLowerCase()}`}>{job.status === "PROCESSING" ? `${percent}% · ${statusLabel}` : statusLabel}</span>
              </div>
              {job.status === "PROCESSING" && <div className="seller-upload-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Server-side import progress"><span style={{ width: `${percent}%` }} /></div>}
              {job.status === "COMPLETED" && <small>{job.inserted.toLocaleString()} listed · {job.duplicates.toLocaleString()} duplicates · {(job.rejected - job.duplicates).toLocaleString()} other rejected</small>}
              {job.status === "RECEIVING" && <small>{job.receivedVouchers.toLocaleString()} of {job.totalVouchers.toLocaleString()} saved; continue sending from the loaded source.</small>}
              {job.status === "FAILED" && <div className="seller-import-failed">
                <small>{job.lastError || "Processing stopped. Your saved batches are still available."}</small>
                <button type="button" className="seller-button seller-button-quiet" disabled={busy} onClick={() => void retryImport(job.id)}>Resume processing</button>
              </div>}
            </div>;
          })}
        </div> : <EmptyState icon={FileSpreadsheet} title="No uploads yet" body="Upload progress and results will stay available here while the server processes your vouchers." />}
      </section>
      <section className="seller-card seller-recent-listings">
        <div className="seller-card-heading"><div><span className="seller-card-overline">YOUR SHOP</span><h2>Recently listed</h2></div><Link className="seller-text-link" href="/listings">All listings <ArrowRight size={14} /></Link></div>
        {listings.data?.listings?.length ? <ListingTable rows={listings.data.listings.slice(0, 4)} compact /> : <EmptyState icon={Package} title="No items listed yet" body="Your first upload will appear in this seller-only list." />}
      </section>
    </div>
  );
}

function ListingsPage() {
  const { isSignedIn } = useLocalAuth();
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [bulkBin, setBulkBin] = useState("");
  const [bulkPrice, setBulkPrice] = useState("");
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Listing | null>(null);
  const [busy, setBusy] = useState(false);
  const [pricingBusy, setPricingBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const pageSize = 10;
  const listingPath = `/seller/listings?page=${page}&pageSize=${pageSize}&status=${filter}&search=${encodeURIComponent(search.trim())}`;
  const { data, loading, error, reload } = useSellerApi<{
    listings: Listing[];
    pagination: { page: number; pageSize: number; total: number; totalPages: number };
  }>(listingPath, isSignedIn);
  const rows = data?.listings ?? [];
  const pagination = data?.pagination ?? { page, pageSize, total: 0, totalPages: 1 };
  const allVisibleSelected = rows.length > 0 && rows.every((row) => selectedIds.has(row.id));

  useEffect(() => {
    setSelectedIds((current) => new Set([...current].filter((id) => rows.some((row) => row.id === id))));
  }, [data]);

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allVisibleSelected) rows.forEach((row) => next.delete(row.id));
      else rows.forEach((row) => next.add(row.id));
      return next;
    });
  }

  async function deleteListings(ids: string[]) {
    if (!ids.length || !window.confirm(`Delete ${ids.length} selected listing${ids.length === 1 ? "" : "s"}? This removes them from your inventory and the customer marketplace.`)) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await sellerApi<{ deleted: number; message: string }>("/seller/listings", {
        method: "DELETE",
        body: JSON.stringify({ ids }),
      });
      setSelectedIds(new Set());
      setNotice({ text: result.message });
      reload();
    } catch (cause) {
      setNotice({ text: cause instanceof Error ? cause.message : "Listings could not be deleted.", error: true });
    } finally {
      setBusy(false);
    }
  }

  async function updateBinPrice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const bin = bulkBin.trim();
    const price = Number(bulkPrice);
    if (!/^\d{6}$/.test(bin)) {
      setNotice({ text: "Enter exactly six digits for the BIN.", error: true });
      return;
    }
    if (!Number.isFinite(price) || price < 0.01 || price > 1_000_000) {
      setNotice({ text: "Enter a price between $0.01 and $1,000,000.", error: true });
      return;
    }

    setPricingBusy(true);
    setNotice(null);
    try {
      const result = await sellerApi<{ bin: string; price: number; updatedCount: number }>(
        "/seller/listings/pricing-by-bin",
        { method: "PATCH", body: JSON.stringify({ bin, price }) },
      );
      setNotice({
        text: result.updatedCount
          ? `Set ${result.updatedCount} active listing${result.updatedCount === 1 ? "" : "s"} for BIN ${result.bin} to ${money(result.price)}.`
          : `No active listings found for BIN ${result.bin}.`,
      });
      reload();
    } catch (cause) {
      setNotice({ text: cause instanceof Error ? cause.message : "Matching listing prices could not be updated.", error: true });
    } finally {
      setPricingBusy(false);
    }
  }

  return (
    <div className="seller-page">
      <PageHeading eyebrow="INVENTORY" title="My listings." description="Only items associated with your signed-in seller account are shown here." action={<Link className="seller-button seller-button-primary" href="/upload"><Plus size={16} /> Upload items</Link>} />
      <section className="seller-card seller-bulk-price-card">
        <div className="seller-card-heading">
          <div><span className="seller-card-overline">QUICK PRICE UPDATE</span><h2>Set price by BIN</h2></div>
          <span className="seller-bulk-price-mark"><BadgeDollarSign size={17} /></span>
        </div>
        <p className="seller-bulk-price-warning">This updates every active listing in your inventory with this six-digit BIN. Sold listings are not changed.</p>
        <form className="seller-bulk-price-form" onSubmit={(event) => void updateBinPrice(event)}>
          <label><span>Six-digit BIN</span><input required inputMode="numeric" autoComplete="off" maxLength={6} pattern="[0-9]{6}" value={bulkBin} onChange={(event) => setBulkBin(event.target.value)} placeholder="e.g. 433012" aria-label="Six-digit BIN to update" /></label>
          <label><span>New price</span><input required type="number" min="0.01" max="1000000" step="0.01" value={bulkPrice} onChange={(event) => setBulkPrice(event.target.value)} placeholder="0.00" aria-label="New price for matching listings" /></label>
          <button type="submit" className="seller-button seller-button-primary" disabled={pricingBusy}><BadgeDollarSign size={15} />{pricingBusy ? "Updating…" : "Update all matching"}</button>
        </form>
      </section>
      <section className="seller-card">
        <div className="seller-card-heading seller-listing-heading">
          <div><span className="seller-card-overline">YOUR INVENTORY</span><h2>{pagination.total} total item{pagination.total === 1 ? "" : "s"}</h2></div>
          <div className="seller-listing-controls">
            <label className="seller-listing-search">
              <span>Search BIN</span>
              <input
                type="search"
                value={search}
                onChange={(event) => { setSearch(event.target.value); setPage(1); }}
                placeholder="BIN 433"
                aria-label="Search listings by BIN"
              />
            </label>
            <label className="seller-filter-wrap"><span>Status</span><select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }}><option value="ALL">All items</option><option value="AVAILABLE">Active</option><option value="SOLD">Sold</option></select><ChevronDown size={14} /></label>
          </div>
        </div>
        <div className="seller-selection-toolbar">
          <button type="button" className="seller-button seller-button-quiet" onClick={toggleAllVisible} disabled={!rows.length}>
            <Check size={14} /> {allVisibleSelected ? "Clear selection" : "Select all on page"}
          </button>
          <span>{selectedIds.size} selected · page {pagination.page} of {pagination.totalPages}</span>
          <button type="button" className="seller-button seller-button-danger" onClick={() => void deleteListings([...selectedIds])} disabled={!selectedIds.size || busy}>
            <X size={14} /> {busy ? "Deleting…" : "Delete selected"}
          </button>
        </div>
        {notice && <p className={`seller-status seller-listing-notice ${notice.error ? "is-error" : "is-success"}`}>{notice.error ? <X size={15} /> : <Check size={15} />}{notice.text}</p>}
        {error && <InlineError message={error} onRetry={reload} />}
        {loading ? <LoadingInline /> : rows.length ? <ListingTable rows={rows} selectedIds={selectedIds} onToggleSelected={toggleSelected} onEdit={setEditing} onDelete={(id) => void deleteListings([id])} /> : <EmptyState icon={Package} title={search ? `No listings match ${search}.` : filter === "ALL" ? "No listings yet" : `No ${filter.toLowerCase()} items`} body={search ? "Clear the search to see your listings." : filter === "ALL" ? "Upload your inventory to start selling on Card Market." : "Try another status filter to see your other items."} action={!search && filter === "ALL" ? <Link className="seller-text-link" href="/upload">Upload inventory <ArrowRight size={14} /></Link> : undefined} />}
        {pagination.totalPages > 1 && <div className="seller-pagination"><button type="button" className="seller-icon-link" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))} aria-label="Previous page"><ArrowLeft size={15} /></button><span>Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, pagination.total)} of {pagination.total}</span><button type="button" className="seller-icon-link" disabled={page >= pagination.totalPages} onClick={() => setPage((current) => Math.min(pagination.totalPages, current + 1))} aria-label="Next page"><ArrowRight size={15} /></button></div>}
      </section>
      {editing && <ListingEditor listing={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setNotice({ text: "Listing updated and marketplace details refreshed." }); reload(); }} />}
    </div>
  );
}

function ListingTable({
  rows,
  compact = false,
  selectedIds = new Set<string>(),
  onToggleSelected,
  onEdit,
  onDelete,
}: {
  rows: Listing[];
  compact?: boolean;
  selectedIds?: Set<string>;
  onToggleSelected?: (id: string) => void;
  onEdit?: (listing: Listing) => void;
  onDelete?: (id: string) => void;
}) {
  return (
    <div className="seller-table-wrap">
      <table className="seller-table">
        <thead><tr>{!compact && <th aria-label="Select listings"><span className="seller-visually-hidden">Select</span></th>}<th>Item</th><th>BIN</th><th>Location</th><th>Price</th><th>Status</th>{!compact && <th>Actions</th>}</tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.id}>
            {!compact && <td><input type="checkbox" checked={selectedIds.has(row.id)} onChange={() => onToggleSelected?.(row.id)} aria-label={`Select ${row.title}`} /></td>}
            <td><div className="seller-listing-item"><span className={`seller-listing-thumb seller-issuer-thumb issuer-${(row.issuerNetwork || "other").toLowerCase().replaceAll(" ", "-")}`} aria-label={`${row.issuerNetwork || "Other"} issuer`}>{row.issuerNetwork || "Other"}</span><span><strong>{row.title}</strong><small>{row.issuerNetwork || "Other"} · {row.brand}</small></span></div></td>
            <td className="mono">{row.binPrefix || "—"}</td>
            <td>{[row.city, row.country].filter(Boolean).join(", ") || "—"}</td>
            <td className="seller-money-cell">{money(row.price)}</td>
            <td><span className={`seller-status-pill ${row.status === "SOLD" ? "is-sold" : "is-live"}`}><i />{row.status === "SOLD" ? "Sold" : "Active"}</span></td>
            {!compact && <td><div className="seller-row-actions"><button type="button" className="seller-icon-link" onClick={() => onEdit?.(row)} disabled={row.status !== "AVAILABLE"} aria-label={`Edit ${row.title}`} title={row.status === "AVAILABLE" ? "Edit listing" : "Sold listings cannot be edited"}><Pencil size={14} /></button><button type="button" className="seller-icon-link is-danger" onClick={() => onDelete?.(row.id)} disabled={row.status !== "AVAILABLE"} aria-label={`Delete ${row.title}`} title={row.status === "AVAILABLE" ? "Delete listing" : "Sold listings cannot be deleted"}><X size={14} /></button></div></td>}
          </tr>
        ))}</tbody>
      </table>
      {compact && rows.length === 0 && <p className="seller-empty-note">No items yet.</p>}
    </div>
  );
}

function ListingEditor({ listing, onClose, onSaved }: { listing: Listing; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState(listing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const update = (key: keyof Listing) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const value = event.target.type === "checkbox"
      ? (event.target as HTMLInputElement).checked
      : event.target.value;
    setDraft((current) => ({ ...current, [key]: value }));
  };
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await sellerApi(`/seller/listings/${encodeURIComponent(listing.id)}`, {
        method: "PUT",
        body: JSON.stringify({
          title: draft.title,
          token: draft.token,
          price: Number(draft.price),
          countryPrefix: draft.country,
          city: draft.city,
          stateRegion: draft.stateRegion,
          postalCode: draft.postalCode,
          brand: draft.brand,
          voucherType: draft.voucherType,
          voucherLevel: draft.voucherLevel,
          issuingInstitution: draft.issuingInstitution,
          baseBatchNumber: draft.baseBatchNumber,
          refundAllowed: draft.refundAllowed,
          voucherDate: draft.voucherDate,
          pin: draft.pin,
          holderName: draft.holderName,
          address: draft.address,
          email: draft.email,
          phone: draft.phone,
          ip: draft.ip,
          userAgent: draft.userAgent,
          rawLine: draft.rawLine,
        }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Listing could not be updated.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="seller-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="seller-editor-modal" role="dialog" aria-modal="true" aria-labelledby="listing-editor-title">
        <div className="seller-modal-heading"><div><span className="seller-card-overline">EDIT LISTING</span><h2 id="listing-editor-title">{listing.title}</h2><p>Update every marketplace and seller-private field for this active voucher.</p></div><button type="button" className="seller-icon-link" onClick={onClose} aria-label="Close editor"><X size={17} /></button></div>
        <form onSubmit={(event) => void save(event)} className="seller-editor-form">
          <div className="seller-editor-grid">
            <EditorField label="Title" value={draft.title} onChange={update("title")} required />
            <EditorField label="Price (USD)" type="number" value={String(draft.price)} onChange={update("price")} min="0.01" step="0.01" required />
            <EditorField label="Voucher number / token" value={draft.token} onChange={update("token")} required />
            <EditorField label="Country prefix" value={draft.country} onChange={update("country")} />
            <EditorField label="City" value={draft.city} onChange={update("city")} />
            <EditorField label="State / region" value={draft.stateRegion} onChange={update("stateRegion")} />
            <EditorField label="Postal code" value={draft.postalCode} onChange={update("postalCode")} />
            <EditorField label="Brand / network" value={draft.brand} onChange={update("brand")} />
            <EditorField label="Voucher type" value={draft.voucherType} onChange={update("voucherType")} />
            <EditorField label="Voucher level" value={draft.voucherLevel} onChange={update("voucherLevel")} />
            <EditorField label="Issuing institution" value={draft.issuingInstitution} onChange={update("issuingInstitution")} />
            <EditorField label="Base batch number" value={draft.baseBatchNumber} onChange={update("baseBatchNumber")} />
            <EditorField label="Voucher date" value={draft.voucherDate} onChange={update("voucherDate")} />
            <label className="seller-editor-field"><span>Refund policy</span><select value={draft.refundAllowed ? "REFUNDABLE" : "NON-REFUNDABLE"} onChange={(event) => setDraft((current) => ({ ...current, refundAllowed: event.target.value === "REFUNDABLE" }))}><option value="REFUNDABLE">Refundable</option><option value="NON-REFUNDABLE">Non-refundable</option></select></label>
            <EditorField label="PIN" value={draft.pin} onChange={update("pin")} />
            <EditorField label="Holder name" value={draft.holderName} onChange={update("holderName")} />
            <EditorField label="Email" type="email" value={draft.email} onChange={update("email")} />
            <EditorField label="Phone" value={draft.phone} onChange={update("phone")} />
            <EditorField label="IP address" value={draft.ip} onChange={update("ip")} />
            <EditorField label="User agent" value={draft.userAgent} onChange={update("userAgent")} />
          </div>
          <label className="seller-editor-field"><span>Address</span><textarea value={draft.address} onChange={update("address")} rows={2} /></label>
          <label className="seller-editor-field"><span>Raw source line</span><textarea value={draft.rawLine} onChange={update("rawLine")} rows={3} /></label>
          {error && <p className="seller-status is-error">{error}</p>}
          <div className="seller-modal-actions"><button type="button" className="seller-button seller-button-quiet" onClick={onClose}>Cancel</button><button type="submit" className="seller-button seller-button-primary" disabled={busy}>{busy ? "Saving…" : "Save listing"} <Check size={15} /></button></div>
        </form>
      </section>
    </div>
  );
}

function EditorField({ label, type = "text", value, onChange, required = false, min, step }: { label: string; type?: string; value: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void; required?: boolean; min?: string; step?: string }) {
  return <label className="seller-editor-field"><span>{label}</span><input type={type} value={value} onChange={onChange} required={required} min={min} step={step} /></label>;
}

function WalletPage() {
  const { isSignedIn } = useLocalAuth();
  const minimumPayout = 50;
  const wallet = useSellerApi<{
    wallet: { availableBalance: number; lifetimeSales: number; requestedWithdrawals: number };
    entries: SellerActivity[];
    withdrawals: Array<{ id: string; amount: number | string; payout_network: string; status: string; created_at: string }>;
    history: {
      pageSize: number;
      entryTotal: number;
      withdrawalTotal: number;
      entryCursor: { beforeCreatedAt: string; beforeId: string } | null;
      withdrawalCursor: { beforeCreatedAt: string; beforeId: string } | null;
    };
  }>("/seller/wallet", isSignedIn);
  const profile = useSellerApi<{ profile: SellerProfile }>("/seller/profile", isSignedIn);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<SellerActivity[]>([]);
  const [withdrawalHistory, setWithdrawalHistory] = useState<Array<{ id: string; amount: number | string; payout_network: string; status: string; created_at: string }>>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    const initial = wallet.data;
    let active = true;
    if (!initial) {
      setLedgerEntries([]);
      setWithdrawalHistory([]);
      setHistoryLoading(false);
      return () => { active = false; };
    }

    setLedgerEntries(initial.entries);
    setWithdrawalHistory(initial.withdrawals);
    let entryCursor = initial.history.entryCursor;
    let withdrawalCursor = initial.history.withdrawalCursor;
    let hasMoreEntries = Boolean(entryCursor && initial.history.entryTotal > initial.entries.length);
    let hasMoreWithdrawals = Boolean(withdrawalCursor && initial.history.withdrawalTotal > initial.withdrawals.length);
    if (!hasMoreEntries && !hasMoreWithdrawals) {
      setHistoryLoading(false);
      return () => { active = false; };
    }

    setHistoryLoading(true);
    void (async () => {
      try {
        while (active && (hasMoreEntries || hasMoreWithdrawals)) {
          const query = new URLSearchParams({ limit: String(initial.history.pageSize) });
          if (hasMoreEntries && entryCursor) {
            query.set("entryBeforeCreatedAt", entryCursor.beforeCreatedAt);
            query.set("entryBeforeId", entryCursor.beforeId);
          }
          if (hasMoreWithdrawals && withdrawalCursor) {
            query.set("withdrawalBeforeCreatedAt", withdrawalCursor.beforeCreatedAt);
            query.set("withdrawalBeforeId", withdrawalCursor.beforeId);
          }
          const page = await sellerApi<{
            entries: SellerActivity[];
            withdrawals: Array<{ id: string; amount: number | string; payout_network: string; status: string; created_at: string }>;
            hasMoreEntries: boolean;
            hasMoreWithdrawals: boolean;
            entryCursor: { beforeCreatedAt: string; beforeId: string } | null;
            withdrawalCursor: { beforeCreatedAt: string; beforeId: string } | null;
          }>(`/seller/wallet/history?${query.toString()}`);
          if (!active) return;
          setLedgerEntries((current) => [...current, ...page.entries]);
          setWithdrawalHistory((current) => [...current, ...page.withdrawals]);
          hasMoreEntries = hasMoreEntries && page.hasMoreEntries && Boolean(page.entryCursor);
          hasMoreWithdrawals = hasMoreWithdrawals && page.hasMoreWithdrawals && Boolean(page.withdrawalCursor);
          entryCursor = page.entryCursor;
          withdrawalCursor = page.withdrawalCursor;
          await new Promise((resolve) => window.setTimeout(resolve, 0));
        }
      } catch (cause) {
        if (active) {
          setNotice({ text: cause instanceof Error ? cause.message : "Some wallet history could not be loaded.", error: true });
        }
      } finally {
        if (active) setHistoryLoading(false);
      }
    })();

    return () => { active = false; };
  }, [wallet.data]);

  async function requestWithdrawal(event: FormEvent) {
    event.preventDefault();
    const requestedAmount = Number(amount);
    if (!Number.isFinite(requestedAmount) || requestedAmount < minimumPayout) {
      setNotice({ text: "Minimum payout request is $50.00.", error: true });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const result = await sellerApi<{ message: string }>("/seller/withdrawals", {
        method: "POST",
        body: JSON.stringify({ amount: Number(amount) }),
      });
      setNotice({ text: result.message });
      setAmount("");
      wallet.reload();
    } catch (cause) {
      setNotice({ text: cause instanceof Error ? cause.message : "Withdrawal request could not be recorded.", error: true });
    } finally {
      setBusy(false);
    }
  }

  const balance = wallet.data?.wallet.availableBalance ?? 0;
  const payoutReady = Boolean(profile.data?.profile?.payout_network && profile.data?.profile?.payout_address);

  return (
    <div className="seller-page">
      <PageHeading eyebrow="SELLER WALLET" title="Your ledger." description="Every marketplace sale is credited to your seller balance. Withdrawal requests reserve funds until reviewed." />
      {notice && <p className={`seller-status seller-wallet-notice ${notice.error ? "is-error" : "is-success"}`}>{notice.error ? <X size={15} /> : <Check size={15} />}{notice.text}</p>}
      <div className="seller-wallet-grid">
        <section className="seller-card seller-wallet-balance">
          <span className="seller-card-overline">AVAILABLE TO REQUEST</span>
          <strong>{money(balance)}</strong>
          <p>USD ledger balance</p>
          <div className="seller-wallet-balance-meta"><span><BadgeDollarSign size={15} /> Lifetime sales</span><b>{money(wallet.data?.wallet.lifetimeSales)}</b></div>
          <div className="seller-wallet-balance-meta"><span><ArrowDownToLine size={15} /> Requests reserved</span><b>{money(wallet.data?.wallet.requestedWithdrawals)}</b></div>
          <div className="seller-wallet-secure-note"><ShieldCheck size={16} /><span>Seller credits are calculated from completed customer purchases.</span></div>
        </section>
        <section className="seller-card seller-withdraw-card">
          <div className="seller-card-heading"><div><span className="seller-card-overline">CRYPTO PAYOUT</span><h2>Request a withdrawal</h2></div><span className="seller-crypto-icon"><CreditCard size={18} /></span></div>
          {payoutReady ? (
            <form onSubmit={(event) => void requestWithdrawal(event)}>
              <div className="seller-payout-destination"><span>{profile.data?.profile.payout_network}</span><small>{maskAddress(profile.data?.profile.payout_address ?? "")}</small></div>
              <label className="seller-field-label" htmlFor="withdrawAmount">Amount (USD ledger value)</label>
              <div className="seller-input-with-prefix"><span>$</span><input id="withdrawAmount" type="number" min={minimumPayout} max={balance} step="0.01" required value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="50.00" /></div>
              <p className="seller-field-helper">{balance < minimumPayout ? "A minimum available balance of $50.00 is required to request a payout." : "Minimum payout request is $50.00."}</p>
              <button className="seller-button seller-button-primary seller-full-button" type="submit" disabled={busy || balance < minimumPayout}>{busy ? "Submitting…" : "Submit payout request"} <ArrowRight size={15} /></button>
            </form>
          ) : (
            <div className="seller-payout-setup"><Wallet size={19} /><strong>Add your wallet details first</strong><p>Choose a crypto network and save your receiving address in your profile to request a payout.</p><Link className="seller-button seller-button-quiet" href="/profile">Set up crypto wallet <ArrowRight size={14} /></Link></div>
          )}
          <p className="seller-payout-disclaimer">Requests are recorded for review. No crypto is sent automatically from this panel.</p>
        </section>
      </div>
      <div className="seller-wallet-history-grid">
        <section className="seller-card"><div className="seller-card-heading"><div><span className="seller-card-overline">ACCOUNTING</span><h2>Ledger entries</h2></div></div>{wallet.loading ? <LoadingInline /> : ledgerEntries.length ? <><ActivityList items={ledgerEntries} showFullDate />{historyLoading && <p className="seller-field-helper">Loading older ledger entries…</p>}</> : <EmptyState icon={Activity} title="Nothing in your ledger yet" body="Earnings are added when a customer completes a purchase." />}</section>
        <section className="seller-card"><div className="seller-card-heading"><div><span className="seller-card-overline">PAYOUT HISTORY</span><h2>Withdrawal requests</h2></div></div>{withdrawalHistory.length ? <><div className="seller-withdrawal-list">{withdrawalHistory.map((item) => <div className="seller-withdrawal-row" key={item.id}><span className="seller-withdrawal-icon"><ArrowDownToLine size={15} /></span><div><strong>{money(item.amount)}</strong><small>{item.payout_network} · {dateLabel(item.created_at)}</small></div><span className="seller-pending-pill"><Clock3 size={12} /> Pending review</span></div>)}</div>{historyLoading && <p className="seller-field-helper">Loading older payout requests…</p>}</> : <EmptyState icon={Clock3} title="No payout requests" body="Your submitted withdrawal requests will be listed here." />}</section>
      </div>
    </div>
  );
}

function StatisticsPage() {
  const { isSignedIn } = useLocalAuth();
  const { data, loading, error, reload } = useSellerApi<{ dailySales: DailySale[] }>("/seller/stats", isSignedIn);
  const dashboard = useSellerApi<{ stats: SellerStats; recentActivity: SellerActivity[] }>("/seller/dashboard", isSignedIn);
  const points = data?.dailySales ?? [];
  const total = points.reduce((sum, point) => sum + point.sales, 0);
  const orders = points.reduce((sum, point) => sum + point.orders, 0);
  const max = Math.max(...points.map((point) => point.sales), 1);

  return (
    <div className="seller-page">
      <PageHeading eyebrow="PERFORMANCE" title="Sales statistics." description="Track completed seller sales over the last 30 days." />
      {error && <InlineError message={error} onRetry={reload} />}
      <div className="seller-metric-grid seller-stats-metric-grid">
        <MetricCard title="Sales · 30 days" value={money(total)} icon={BadgeDollarSign} detail="Seller credits posted" accent="mint" />
        <MetricCard title="Items sold · 30 days" value={String(orders)} icon={Package} detail="Completed transactions" accent="violet" />
        <MetricCard title="Lifetime sales" value={money(dashboard.data?.stats.lifetimeSales)} icon={Activity} detail="All posted sale credits" accent="amber" />
        <MetricCard title="Currently listed" value={String(dashboard.data?.stats.activeListings ?? 0)} icon={Store} detail="Active marketplace items" accent="blue" />
      </div>
      <section className="seller-card seller-stat-chart-card">
        <div className="seller-card-heading"><div><span className="seller-card-overline">DAILY CREDITS</span><h2>Last 30 days</h2></div><span className="seller-period-pill">Past month</span></div>
        {loading ? <LoadingInline /> : points.length ? (
          <div className="seller-stat-chart">
            {points.map((point) => (
              <div className="seller-stat-bar-column" key={point.day} title={`${dateLabel(point.day)}: ${money(point.sales)} · ${point.orders} sales`}>
                <span style={{ height: `${Math.max(3, (point.sales / max) * 100)}%` }} />
                <small>{new Date(`${point.day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</small>
              </div>
            ))}
          </div>
        ) : <div className="seller-chart-empty"><span className="seller-chart-empty-icon"><BarChart3 size={20} /></span><strong>No sales in this period</strong><p>Once a customer buys your item, the credited sale will appear here.</p></div>}
      </section>
      <section className="seller-card seller-performance-footnote"><ShieldCheck size={17} /><p>Statistics come from completed marketplace orders. Pending withdrawal requests are shown separately in your wallet and do not count as sales.</p></section>
    </div>
  );
}

function ProfilePage() {
  const { isSignedIn, user } = useAuthAndUser();
  const { data, loading, error, reload } = useSellerApi<{ profile: SellerProfile }>("/seller/profile", isSignedIn);
  const [form, setForm] = useState({
    displayName: "",
    email: "",
    bio: "",
    payoutNetwork: "",
    payoutAddress: "",
  });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    if (!data?.profile) return;
    setForm({
      displayName: data.profile.display_name || user?.username || "",
      email: data.profile.email || user?.email || "",
      bio: data.profile.bio || "",
      payoutNetwork: data.profile.payout_network || "",
      payoutAddress: data.profile.payout_address || "",
    });
  }, [data, user]);

  function updateField(field: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      await sellerApi<{ profile: SellerProfile }>("/seller/profile", {
        method: "PUT",
        body: JSON.stringify(form),
      });
      setNotice({ text: "Seller profile saved." });
      reload();
    } catch (cause) {
      setNotice({ text: cause instanceof Error ? cause.message : "Profile could not be saved.", error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="seller-page">
      <PageHeading eyebrow="ACCOUNT" title="Seller profile." description="Manage the business details and crypto wallet used for payout requests." />
      {error && <InlineError message={error} onRetry={reload} />}
      {notice && <p className={`seller-status ${notice.error ? "is-error" : "is-success"}`}>{notice.error ? <X size={15} /> : <Check size={15} />}{notice.text}</p>}
      <form onSubmit={(event) => void saveProfile(event)} className="seller-profile-grid">
        <section className="seller-card seller-profile-details">
          <div className="seller-card-heading"><div><span className="seller-card-overline">PUBLIC-FACING DETAILS</span><h2>Shop profile</h2></div><span className="seller-profile-icon"><UserRound size={18} /></span></div>
          <div className="seller-profile-form">
            <div className="seller-field"><label className="seller-field-label" htmlFor="sellerDisplayName">Display name</label><input id="sellerDisplayName" maxLength={80} value={form.displayName} onChange={(event) => updateField("displayName", event.target.value)} placeholder="Your shop name" /></div>
            <div className="seller-field"><label className="seller-field-label" htmlFor="sellerEmail">Verified account email</label><input id="sellerEmail" type="email" value={form.email} readOnly aria-readonly="true" /><span className="seller-field-helper">This verified email identifies the seller account.</span></div>
            <div className="seller-field"><label className="seller-field-label" htmlFor="sellerBio">About your shop</label><textarea id="sellerBio" rows={4} maxLength={320} value={form.bio} onChange={(event) => updateField("bio", event.target.value)} placeholder="A short description of your shop." /><span className="seller-field-helper">{form.bio.length}/320</span></div>
          </div>
        </section>
        <section className="seller-card seller-profile-payout">
          <div className="seller-card-heading"><div><span className="seller-card-overline">CRYPTO PAYOUT</span><h2>Receiving wallet</h2></div><span className="seller-crypto-icon"><Wallet size={17} /></span></div>
          <p className="seller-profile-intro">Use a receiving address you control. Never enter a seed phrase or private key.</p>
          <div className="seller-field"><label className="seller-field-label" htmlFor="sellerNetwork">Network</label><div className="seller-select-wrap"><select id="sellerNetwork" value={form.payoutNetwork} onChange={(event) => updateField("payoutNetwork", event.target.value)}><option value="">Select network</option><option>Bitcoin</option><option>Ethereum</option><option>Base</option><option>Polygon</option><option>USDT-TRC20</option><option>USDT-ERC20</option><option>USDT-BEP20</option><option>TRX</option><option>LTC</option><option>SOL</option></select><ChevronDown size={15} /></div></div>
          <div className="seller-field"><label className="seller-field-label" htmlFor="sellerAddress">Wallet address</label><input id="sellerAddress" maxLength={160} value={form.payoutAddress} onChange={(event) => updateField("payoutAddress", event.target.value)} placeholder="Paste your public receiving address" /></div>
          <div className="seller-profile-security"><ShieldCheck size={16} /><span>Only a public receiving address is stored. Payout requests remain pending until reviewed.</span></div>
          <div className="seller-profile-actions"><button className="seller-button seller-button-primary" type="submit" disabled={saving || loading}>{saving ? "Saving…" : "Save profile"} <Check size={15} /></button></div>
        </section>
      </form>
      <section className="seller-card seller-auth-info"><span className="seller-auth-info-icon"><ShieldCheck size={18} /></span><div><strong>Password-protected seller access</strong><p>Your seller account is secured by a salted password hash. Seller data is linked to this account.</p></div><Link className="seller-text-link" href="/sign-in">Access settings <ArrowRight size={14} /></Link></section>
    </div>
  );
}


function RejectedVouchersPage() {
  const { isSignedIn } = useLocalAuth();
  const { data, loading, error, reload } = useSellerApi<{ items: Array<Record<string, string>>; total: number }>("/seller/rejected-vouchers?limit=100", isSignedIn);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const items = data?.items ?? [];

  async function publishItem(item: Record<string, string>) {
    setBusyId(item.id);
    setStatus(null);
    try {
      await sellerApi("/seller/rejected-vouchers/" + item.id, {
        method: "PUT",
        body: JSON.stringify({
          primaryId: item.primaryId,
          voucherDate: item.voucherDate,
          pin: item.pin,
          holderName: item.holderName,
          address: item.address,
          city: item.city,
          stateRegion: item.stateRegion,
          postal: item.postal,
          country: item.country,
          email: item.email,
          phone: item.phone,
          ip: item.ip,
          userAgent: item.userAgent,
          rawLine: item.rawLine,
          price: 48,
          refundPolicy: "NON-REFUNDABLE",
        }),
      });
      setStatus({ text: "Item corrected and published to live inventory." });
      reload();
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : "Publish failed.", error: true });
    } finally {
      setBusyId(null);
    }
  }

  async function deleteItems(ids: string[]) {
    setBusyId("delete");
    try {
      await sellerApi("/seller/rejected-vouchers", {
        method: "DELETE",
        body: JSON.stringify({ ids }),
      });
      setStatus({ text: "Selected rejected items deleted." });
      reload();
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : "Delete failed.", error: true });
    } finally {
      setBusyId(null);
    }
  }

  async function clearAllItems() {
    const count = data?.total ?? items.length;
    if (!count || !window.confirm(`Clear all ${count.toLocaleString()} rejected vouchers from your account? This cannot be undone.`)) return;
    setBusyId("delete-all");
    setStatus(null);
    try {
      const result = await sellerApi<{ message: string }>("/seller/rejected-vouchers", {
        method: "DELETE",
        body: JSON.stringify({ all: true }),
      });
      setStatus({ text: result.message });
      reload();
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : "Rejected vouchers could not be cleared.", error: true });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="seller-page">
      <PageHeading eyebrow="CORRECTION QUEUE" title="Rejected vouchers." description="Rows that were missing a Brand Identification Prefix (retailer identifier) or failed format checks. Edit and publish, or delete." />
      {status && <p className={`seller-status ${status.error ? "is-error" : "is-success"}`}>{status.text}</p>}
      {loading ? <LoadingInline /> : error ? <p className="seller-status is-error">{error}</p> : items.length === 0 ? (
        <EmptyState icon={FileText} title="No rejected vouchers" body="Malformed paste rows will appear here for correction." />
      ) : (
        <div className="seller-card">
          <div className="seller-card-heading">
            <div><span className="seller-card-overline">{data?.total ?? items.length} TOTAL</span><h2>Rejected voucher rows</h2></div>
            <button type="button" className="seller-button seller-button-quiet" disabled={!!busyId} onClick={() => void clearAllItems()}>
              {busyId === "delete-all" ? "Clearing…" : "Clear all"}
            </button>
          </div>
          <div className="seller-table-wrap">
            <table className="seller-table">
              <thead>
                <tr>
                  <th>Reason for Rejection</th>
                  <th>Voucher / Prefix</th>
                  <th>Raw line</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td><span className="seller-status is-error" style={{ display: "inline" }}>{item.reason}</span></td>
                    <td>
                      <input
                        className="seller-input"
                        defaultValue={item.primaryId}
                        onChange={(e) => { item.primaryId = e.target.value; }}
                        placeholder="Brand prefix / voucher number"
                      />
                    </td>
                    <td className="seller-mono" style={{ maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis" }}>{item.rawLine || "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button type="button" className="seller-button seller-button-primary" disabled={busyId === item.id} onClick={() => void publishItem(item)}>
                        {busyId === item.id ? "…" : "Correct & publish"}
                      </button>{" "}
                      <button type="button" className="seller-button seller-button-quiet" disabled={!!busyId} onClick={() => void deleteItems([item.id])}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="seller-field-helper">{data?.total ?? 0} total rejected item(s).</p>
        </div>
      )}
    </div>
  );
}

function SessionManagerPage() {
  const { isSignedIn } = useLocalAuth();
  const { data, loading, error, reload } = useSellerApi<{ sessions: Array<{ id: string; tokenHash: string; createdAt: string; expiresAt: string; userAgent: string | null; ipAddress: string | null; isCurrent: boolean }>; limit: number }>("/auth/sessions?accountType=seller", isSignedIn);
  const [busy, setBusy] = useState<string | null>(null);
  const sessions = data?.sessions ?? [];

  async function revoke(tokenHash: string) {
    setBusy(tokenHash);
    try {
      await sellerApi("/auth/sessions/" + encodeURIComponent(tokenHash) + "?accountType=seller", { method: "DELETE" });
      reload();
    } catch {
      // ignore
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="seller-page">
      <PageHeading eyebrow="SECURITY" title="Session manager." description={`Up to ${data?.limit ?? 10} concurrent active sessions per account. Revoke any session you do not recognize.`} />
      {loading ? <LoadingInline /> : error ? <p className="seller-status is-error">{error}</p> : (
        <div className="seller-card">
          <div className="seller-table-wrap">
            <table className="seller-table">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Created</th>
                  <th>Expires</th>
                  <th>IP / Agent</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.tokenHash}>
                    <td className="seller-mono">{s.id}{s.isCurrent ? " (current)" : ""}</td>
                    <td>{dateLabel(s.createdAt)}</td>
                    <td>{dateLabel(s.expiresAt)}</td>
                    <td style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {s.ipAddress || "—"} · {(s.userAgent || "—").slice(0, 48)}
                    </td>
                    <td>
                      <button type="button" className="seller-button seller-button-quiet" disabled={!!busy || s.isCurrent} onClick={() => void revoke(s.tokenHash)}>
                        {busy === s.tokenHash ? "…" : s.isCurrent ? "Current" : "Revoke"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!sessions.length && <EmptyState icon={ShieldCheck} title="No active sessions" body="Your sessions will appear here after sign-in." />}
        </div>
      )}
    </div>
  );
}

function useAuthAndUser() {
  return useLocalAuth();
}

function PageHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="seller-page-heading">
      <div><span className="seller-page-eyebrow">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>
      {action}
    </div>
  );
}

function MetricCard({
  title,
  value,
  icon: Icon,
  detail,
  accent,
}: {
  title: string;
  value: string;
  icon: typeof Wallet;
  detail: string;
  accent: string;
}) {
  return (
    <section className={`seller-metric-card accent-${accent}`}>
      <div className="seller-metric-top"><span>{title}</span><span className="seller-metric-icon"><Icon size={17} /></span></div>
      <strong>{value}</strong>
      <small>{detail}</small>
    </section>
  );
}

function ActivityList({ items, showFullDate = false }: { items: SellerActivity[]; showFullDate?: boolean }) {
  return (
    <div className="seller-activity-list">
      {items.map((item) => {
        const isSale = item.entry_type === "SALE_CREDIT";
        return (
          <div className="seller-activity-row" key={item.id}>
            <span className={`seller-activity-icon ${isSale ? "is-sale" : "is-withdrawal"}`}>{isSale ? <ArrowUpRight size={15} /> : <ArrowDownToLine size={15} />}</span>
            <div className="seller-activity-copy"><strong>{item.title || (isSale ? "Marketplace sale" : "Withdrawal request")}</strong><small>{showFullDate ? dateLabel(item.created_at) : relativeDate(item.created_at)}</small></div>
            <b className={isSale ? "is-positive" : "is-negative"}>{isSale ? "+" : "−"}{money(Math.abs(Number(item.amount)))}</b>
          </div>
        );
      })}
    </div>
  );
}

function relativeDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Date unavailable";
  const days = Math.max(0, Math.floor((Date.now() - date.valueOf()) / 86400000));
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${days} days ago`;
}

function maskAddress(address: string) {
  if (address.length < 14) return address;
  return `${address.slice(0, 7)}…${address.slice(-6)}`;
}

function EmptyState({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: typeof Package;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return <div className="seller-empty-state"><span><Icon size={19} /></span><strong>{title}</strong><p>{body}</p>{action}</div>;
}

function InlineError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="seller-inline-error"><span>{message}</span><button type="button" onClick={onRetry}>Retry</button></div>;
}

function LoadingInline() {
  return <div className="seller-loading-inline"><span className="seller-spinner" /> Loading seller data…</div>;
}

function LoadingScreen() {
  return <main className="seller-auth-screen"><div className="seller-loading-card"><span className="seller-spinner" />Loading your seller workspace…</div></main>;
}