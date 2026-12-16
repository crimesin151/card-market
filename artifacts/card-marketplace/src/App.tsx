import { type ChangeEvent, type CSSProperties, type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LocalAuthProvider, useLocalAuth } from './auth-context';
import {
  getGetMySupportTicketQueryKey,
  getGetMyTicketsQueryKey,
  getGetWalletDepositDetailsQueryKey,
  useConfirmCryptoDeposit,
  useConfirmTronDeposit,
  useCreateSupportTicket,
  useGetMySupportTicket,
  useGetMyTickets,
  useGetWalletDepositDetails,
  useReplyToMySupportTicket,
} from '@workspace/api-client-react';
import {
  ArrowRight,
  AlertTriangle,
  BadgeCheck,
  Bookmark,
  BookmarkCheck,
  Check,
  CircleCheck,
  CircleHelp,
  Compass,
  Copy,
  CreditCard,
  Eye,
  Filter,
  Gem,
  Globe2,
  Grid2X2,
  Hash,
  LayoutDashboard,
  LayoutList,
  LogOut,
  LoaderCircle,
  Mail,
  MapPin,
  Menu,
  PackageCheck,
  Pencil,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Tag,
  Ticket,
  UserRound,
  WalletCards,
  X,
} from 'lucide-react';
import {
  Link,
  Route,
  Router as WouterRouter,
  Switch,
  useLocation,
  useParams,
} from 'wouter';
import './issuer.css';

type User = {
  id: string;
  username: string;
  email: string;
  jabber: string;
  telegram: string;
  memberSince: string;
  verified: boolean;
};

type StoredSession = {
  user: User;
  ownedIds: string[];
  saved: string[];
  cart: CartLine[];
  validationResults: Record<string, ValidationResult>;
  balance: number;
  expiresAt: number;
};

type MemberState = {
  user: { id: string; username: string; email: string; memberSince: string };
  walletBalance: number;
  ownedVoucherIds: string[];
  savedVoucherIds: string[];
  unavailableSavedVoucherIds: string[];
  cartItems: CartLine[];
  validationResults: ValidationResult[];
};

const LEGACY_SESSION_STORAGE_KEY = 'vaultline-session';
const SESSION_STORAGE_KEY = 'vaultline-session-v2';
const SESSION_TTL_MS = 72 * 60 * 60 * 1000;

function loadStoredSession(): StoredSession | null {
  if (typeof window === 'undefined') return null;
  try {
    window.localStorage.removeItem(LEGACY_SESSION_STORAGE_KEY);
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (!parsed?.user?.id || (parsed.expiresAt && parsed.expiresAt <= Date.now())) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    const cart = Array.isArray(parsed.cart)
      ? parsed.cart
        .filter((line): line is CartLine => Boolean(line) && typeof line.id === 'string')
        .map((line) => ({ id: line.id, expiresAt: typeof line.expiresAt === 'number' ? line.expiresAt : Date.now() + 30 * 60 * 1000 }))
      : [];
    return { ...parsed, cart, expiresAt: parsed.expiresAt || Date.now() + SESSION_TTL_MS };
  } catch {
    return null;
  }
}

type VoucherListing = {
  id: string;
  title: string;
  setName: string;
  category: string;
  rarity: string;
  condition: string;
  price: number;
  currency: string;
  seller: string;
  sellerRating: number;
  stock: number;
  accent: string;
  featured: boolean;
  imageTreatment: { a: string; b: string; symbol: string };
};

type VoucherMeta = {
  voucherNumber: string;
  token: string;
  binPrefix?: string;
  voucherDate: string;
  listedAt?: string | null;
  countryPrefix: string;
  countryName?: string;
  city: string;
  stateRegion: string;
  postalCode: string;
  brand: string;
  issuingBank: string;
  voucherType: string;
  voucherLevel: string;
  issuingInstitution: string;
  baseBatchNumber: string;
  refundPolicy: 'REFUNDABLE' | 'NON-REFUNDABLE' | '';
  availableFields?: {
    holder: boolean;
    address: boolean;
    postalCode: boolean;
    phone: boolean;
    email: boolean;
    country: boolean;
    cardDetails: boolean;
  };
};

function normalizeVoucherSearch(value: string) {
  return value.trim().toLowerCase().replace(/\bbin\b/g, '').replace(/[\s-]/g, '');
}

function matchesVoucherNumberOrBin(meta: VoucherMeta, search: string) {
  const query = normalizeVoucherSearch(search);
  if (!query) return true;
  return [meta.voucherNumber, meta.token, meta.binPrefix ?? '', meta.baseBatchNumber]
    .some((value) => normalizeVoucherSearch(value).includes(query));
}

function matchesLocation(meta: VoucherMeta, citySearch: string, stateRegionSearch: string) {
  const city = meta.city.trim().toLowerCase();
  const stateRegion = meta.stateRegion.trim().toLowerCase();
  const cityQuery = citySearch.trim().toLowerCase();
  const stateRegionQuery = stateRegionSearch.trim().toLowerCase();
  return (!cityQuery || city.includes(cityQuery) || stateRegion.includes(cityQuery))
    && (!stateRegionQuery || stateRegion.includes(stateRegionQuery));
}

function availableFeatureKeys(meta: VoucherMeta) {
  const availability = meta.availableFields;
  if (!availability) return [];
  return [
    availability.holder && 'HOLDER',
    availability.address && 'ADDRESS',
    availability.postalCode && 'ZIP',
    availability.phone && 'PHONE',
    availability.email && 'EMAIL',
    availability.country && 'COUNTRY',
    availability.cardDetails && 'CARD',
  ].filter((value): value is string => Boolean(value));
}

type CartLine = { id: string; expiresAt: number };
type FilterKey = keyof Omit<VoucherMeta, 'token' | 'voucherNumber'>;
type FilterState = {
  voucherNumber: string;
  city: string;
  countryPrefix: string;
  stateRegion: string;
  postalCode: string;
  brand: string;
  voucherType: string;
  transactionType: string;
  voucherLevel: string;
  bank: string;
  network: string;
  feature: string;
  issuingInstitution: string;
  baseBatchNumber: string;
  refundPolicy: string;
  minPrice: string;
  maxPrice: string;
};

type VoucherPrivateDetails = {
  title: string;
  token: string;
  countryPrefix: string;
  countryName?: string;
  city: string;
  stateRegion: string;
  postalCode: string;
  brand: string;
  voucherType: string;
  voucherLevel: string;
  issuingInstitution: string;
  baseBatchNumber: string;
  refundAllowed: boolean;
  voucherDate?: string;
  pin?: string;
  holderName?: string;
  address?: string;
  email?: string;
  phone?: string;
  ip?: string;
  userAgent?: string;
  rawLine?: string;
};

type ValidationResult = {
  voucherId: string;
  status: 'VALID' | 'INVALID';
  refunded: boolean;
  token: string;
  details?: VoucherPrivateDetails;
};

type PurchasedVoucher = {
  voucherId: string;
  checkId: string;
  voucherNumber: string;
  binPrefix?: string;
  date: string;
  price: number;
  countryPrefix: string;
  countryName?: string;
  city: string;
  details?: VoucherPrivateDetails;
  validationStatus: 'VALID' | 'INVALID' | null;
  validationRefunded: boolean;
};

type VoucherOrder = {
  orderId: string;
  purchasedAt: string;
  total: number;
  count: number;
  vouchers: PurchasedVoucher[];
};

type DepositRecord = {
  id: string;
  cryptoCurrency: string;
  grossAmount: number;
  processingFee: number;
  creditedAmount: number;
  createdAt: string;
};

/** Listing metadata is populated only from live seller records returned by the API. */
const voucherMeta: Record<string, VoucherMeta> = {};
const voucherTransactionTypes: Record<string, string> = {};
const voucherBanks: Record<string, string> = {};
const voucherNetworks: Record<string, string> = {};
const voucherFeatures: Record<string, string[]> = {};

/** Seller bulk uploads (from /seller.html → POST /api/vouchers/bulk). Merged at runtime. */
let sellerVouchers: VoucherListing[] = [];
const sellerSourceIds = new Set<string>();

function catalogVouchers(): VoucherListing[] {
  return sellerVouchers;
}

function availableBankNames() {
  const banksByName = new Map<string, string>();
  for (const bank of worldBanks) {
    banksByName.set(bank.toLowerCase(), bank);
  }
  for (const voucher of sellerVouchers) {
    const bank = voucherBanks[voucher.id]?.trim();
    if (!bank) continue;
    const normalized = bank.toLowerCase();
    if (!banksByName.has(normalized)) banksByName.set(normalized, bank);
  }
  return [...banksByName.values()].sort((left, right) =>
    left.localeCompare(right, undefined, { sensitivity: 'base' }),
  );
}

function isSellerListing(id: string) {
  return sellerSourceIds.has(id) || id.startsWith('seller-');
}

async function loadSellerListingsFromApi(onPageLoaded: () => void) {
  try {
    const pageSize = 100;
    let cursor: { beforeListedAt: string; beforeId: string } | null = null;
    sellerVouchers = [];
    sellerSourceIds.clear();
    for (const id of Object.keys(voucherMeta)) delete voucherMeta[id];
    for (const id of Object.keys(voucherTransactionTypes)) delete voucherTransactionTypes[id];
    for (const id of Object.keys(voucherBanks)) delete voucherBanks[id];
    for (const id of Object.keys(voucherNetworks)) delete voucherNetworks[id];
    for (const id of Object.keys(voucherFeatures)) delete voucherFeatures[id];

    while (true) {
      const query = new URLSearchParams({ limit: String(pageSize) });
      if (cursor) {
        query.set('beforeListedAt', cursor.beforeListedAt);
        query.set('beforeId', cursor.beforeId);
      }
      const response = await fetch(`/api/vouchers?${query.toString()}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!response.ok) throw new Error('Voucher listings could not be loaded.');
      const data = (await response.json()) as {
      vouchers?: Array<{
        id: string;
        title: string;
        price: number;
        countryPrefix: string | null;
        countryName?: string | null;
        city: string | null;
        stateRegion?: string | null;
        postalCode?: string | null;
        brand?: string | null;
        issuingBank?: string | null;
        voucherDate?: string | null;
        voucherType?: string | null;
        voucherLevel?: string | null;
        baseBatchNumber?: string | null;
        refundPolicy?: 'REFUNDABLE' | 'NON-REFUNDABLE' | null;
        network?: string | null;
        availableFields?: VoucherMeta['availableFields'] | null;
        listedAt: string | null;
        binPrefix?: string;
        source?: string;
      }>;
        pagination?: {
          hasMore: boolean;
          nextCursor: { beforeListedAt: string; beforeId: string } | null;
        };
      };
      const incoming = (data.vouchers ?? []).filter((v) => v.source === 'seller' || v.id.startsWith('seller-'));
      sellerVouchers.push(...incoming.map((v) => {
        sellerSourceIds.add(v.id);
        voucherMeta[v.id] = {
          voucherNumber: v.binPrefix ? `BIN ${v.binPrefix}` : 'BIN unavailable',
          token: '',
          binPrefix: v.binPrefix ?? '',
          voucherDate: v.voucherDate ?? '',
          listedAt: v.listedAt,
          countryPrefix: v.countryPrefix ?? '',
          countryName: v.countryName ?? undefined,
          city: v.city ?? '',
          stateRegion: v.stateRegion ?? '',
          postalCode: v.postalCode ?? '',
          brand: v.brand ?? '',
          issuingBank: v.issuingBank ?? '',
          voucherType: v.voucherType ?? '',
          voucherLevel: v.voucherLevel ?? '',
          issuingInstitution: '',
          baseBatchNumber: v.baseBatchNumber ?? '',
          refundPolicy: v.refundPolicy ?? '',
          availableFields: v.availableFields ?? undefined,
        };
        voucherNetworks[v.id] = v.network ?? '';
        voucherBanks[v.id] = v.issuingBank ?? '';
        voucherTransactionTypes[v.id] = 'PURCHASE';
        voucherFeatures[v.id] = [];
        return {
          id: v.id,
          title: v.title,
          setName: 'Seller Intake',
          category: 'Promotional',
          rarity: 'Standard',
          condition: 'Near mint',
          price: v.price,
          currency: 'USD',
          seller: 'partner',
          sellerRating: 4.9,
          stock: 1,
          accent: 'indigo',
          featured: false,
          imageTreatment: { a: '239 68% 42%', b: '222 47% 20%', symbol: '◇' },
        } satisfies VoucherListing;
      }));
      onPageLoaded();
      if (!data.pagination?.hasMore || !data.pagination.nextCursor) break;
      cursor = data.pagination.nextCursor;
      // Yield between pages so the first results stay interactive while the rest load.
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
  } catch {
    // Without the API, no seller-backed listings are available.
  }
}

const worldCities = ['Amsterdam', 'Athens', 'Auckland', 'Bangkok', 'Barcelona', 'Beijing', 'Berlin', 'Boston', 'Brisbane', 'Brussels', 'Cairo', 'Cape Town', 'Chicago', 'Copenhagen', 'Dar es Salaam', 'Delhi', 'Dubai', 'Dublin', 'Hanoi', 'Harare', 'Hong Kong', 'Istanbul', 'Jakarta', 'Johannesburg', 'Kampala', 'Kigali', 'Lagos', 'Lima', 'Lisbon', 'London', 'Los Angeles', 'Lusaka', 'Madrid', 'Manila', 'Melbourne', 'Mexico City', 'Milan', 'Mogadishu', 'Montreal', 'Mumbai', 'Nairobi', 'New Delhi', 'New York', 'Osaka', 'Paris', 'Perth', 'Prague', 'Reykjavik', 'Rome', 'San Francisco', 'Santiago', 'Sao Paulo', 'Seattle', 'Seoul', 'Shanghai', 'Singapore', 'Sydney', 'Taipei', 'Tel Aviv', 'Tokyo', 'Toronto', 'Tunis', 'Vienna', 'Warsaw', 'Washington DC', 'Wellington', 'Windhoek', 'Yangon', 'Zurich'];
const countryPrefixes = ['US', 'CA', 'MX', 'BR', 'AR', 'CL', 'CO', 'PE', 'GB', 'IE', 'FR', 'DE', 'ES', 'PT', 'IT', 'NL', 'BE', 'CH', 'AT', 'SE', 'NO', 'DK', 'FI', 'PL', 'CZ', 'GR', 'RO', 'UA', 'TR', 'EG', 'MA', 'NG', 'GH', 'KE', 'UG', 'TZ', 'ZA', 'ET', 'RW', 'AE', 'SA', 'IL', 'IN', 'PK', 'BD', 'LK', 'TH', 'VN', 'MY', 'SG', 'ID', 'PH', 'CN', 'HK', 'TW', 'KR', 'JP', 'AU', 'NZ'];
const worldBanks = ['JPMorgan Chase', 'Bank of America', 'Citibank', 'Wells Fargo', 'U.S. Bank', 'PNC Bank', 'Truist', 'Capital One', 'TD Bank', 'BMO', 'RBC Royal Bank', 'Scotiabank', 'CIBC', 'National Bank of Canada', 'Banco do Brasil', 'Itaú Unibanco', 'Bradesco', 'Santander', 'BBVA', 'HSBC', 'Barclays', 'Lloyds Bank', 'NatWest', 'Standard Chartered', 'Deutsche Bank', 'Commerzbank', 'BNP Paribas', 'Crédit Agricole', 'Société Générale', 'ING', 'ABN AMRO', 'UniCredit', 'Intesa Sanpaolo', 'UBS', 'Credit Suisse', 'Nordea', 'SEB', 'Danske Bank', 'DNB', 'Swedbank', 'PKO Bank Polski', 'Erste Group', 'Raiffeisen Bank', 'Eurobank', 'National Bank of Egypt', 'QNB', 'Attijariwafa Bank', 'Access Bank', 'First Bank of Nigeria', 'Guaranty Trust Bank', 'Ecobank', 'KCB Bank', 'Equity Bank', 'Absa Bank', 'Standard Bank', 'FirstRand', 'Nedbank', 'Emirates NBD', 'First Abu Dhabi Bank', 'Al Rajhi Bank', 'Bank Hapoalim', 'State Bank of India', 'HDFC Bank', 'ICICI Bank', 'Axis Bank', 'Bank of China', 'ICBC', 'China Construction Bank', 'MUFG Bank', 'SMBC', 'Mizuho Bank', 'DBS Bank', 'OCBC Bank', 'Maybank', 'Bank Mandiri', 'Kasikornbank', 'ANZ', 'Westpac', 'Commonwealth Bank', 'NAB', 'ASB Bank'];
export const queryClient = new QueryClient();

async function apiRequest<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  const rawBody = await response.text();
  let body: (T & { message?: string }) | null = null;
  try {
    body = rawBody ? (JSON.parse(rawBody) as T & { message?: string }) : null;
  } catch {
    body = null;
  }
  if (!response.ok) throw new Error(body?.message ?? 'The request could not be completed.');
  if (!body) throw new Error('The server returned an invalid response.');
  return body;
}

async function loadMemberState(userId: string) {
  return apiRequest<MemberState>(`/api/users/${userId}/state`, { method: 'GET', cache: 'no-store' });
}

function Logo({ compact = false }: { compact?: boolean }) {
  return <Link href="/market" className="flex items-center gap-3" data-testid="link-gameloft-vaultline-logo"><span className="relative flex h-9 w-9 items-center justify-center rounded-[11px] border border-primary/40 bg-primary/10 text-primary"><Gem size={18} strokeWidth={1.8} /><span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-accent" /></span>{!compact && <span className="leading-none"><span className="block text-[.58rem] font-bold tracking-[.2em] text-primary">GAMELOFT</span><span className="mt-1 block text-[1.02rem] font-extrabold tracking-[.08em] text-foreground">VAULTLINE</span></span>}</Link>;
}

function AuthGate({ mode, onAuthenticate }: { mode: 'login' | 'register'; onAuthenticate: (values: { mode: 'login' | 'register'; username: string; email: string; password: string }) => Promise<void> }) {
  const [, setLocation] = useLocation();
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [values, setValues] = useState({ username: '', email: '', password: '', jabber: '', telegram: '' });
  const isRegister = mode === 'register';
  const update = (key: keyof typeof values) => (event: ChangeEvent<HTMLInputElement>) => setValues((current) => ({ ...current, [key]: event.target.value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onAuthenticate({
        mode,
        username: values.username || values.email.split('@')[0] || 'newcollector',
        email: values.email || 'member@vaultline.test',
        password: values.password,
      });
      setLocation('/market');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to enter Vaultline.');
    } finally {
      setBusy(false);
    }
  };
  return <main className="grain relative flex min-h-[100dvh] items-center justify-center overflow-hidden px-5 py-12"><div className="absolute left-[-8rem] top-[-10rem] h-[28rem] w-[28rem] rounded-full bg-primary/[.05] blur-3xl" /><div className="relative z-10 grid w-full max-w-[1020px] overflow-hidden rounded-2xl border border-border bg-surface shadow-[0_28px_100px_hsl(230_35%_3%/.35)] md:grid-cols-[.82fr_1fr]"><div className="relative hidden min-h-[650px] flex-col justify-between overflow-hidden border-r border-border bg-[linear-gradient(155deg,hsl(229_24%_8%),hsl(229_20%_12%))] p-10 md:flex"><Logo /><div className="relative z-10 max-w-sm"><p className="eyebrow mb-5">private market / 01</p><h1 className="text-4xl font-extrabold leading-[1.06] tracking-[-.04em]">Keep the rare<br />things close.</h1><p className="mt-6 max-w-[290px] text-sm leading-6 text-muted-foreground">A quiet exchange for verified Vouchers, considered collections, and the people who know what to look for.</p></div><div className="relative z-10 flex items-center gap-3 text-xs text-muted-foreground"><ShieldCheck size={16} className="text-primary" /><span>Every Voucher is checked before it moves.</span></div></div><section className="p-7 sm:p-12"><div className="mb-10 flex items-center justify-between md:hidden"><Logo /><span className="eyebrow">gate / {isRegister ? '02' : '01'}</span></div><div className="mb-9"><p className="eyebrow mb-3">welcome to the line</p><h2 className="text-3xl font-extrabold tracking-[-.04em]">{isRegister ? 'Make a quiet entrance.' : 'Good to see you.'}</h2><p className="mt-3 text-sm leading-6 text-muted-foreground">{isRegister ? 'Create a member profile and initialize your wallet.' : 'Sign in to continue to your private market.'}</p></div><form onSubmit={submit} className="space-y-4">{isRegister && <AuthField label="Username" value={values.username} onChange={update('username')} placeholder="your-handle" />}<AuthField label="Email address" type="email" value={values.email} onChange={update('email')} placeholder="you@somewhere.test" /><div><label className="mb-2 block text-xs font-semibold text-muted-foreground">Passphrase</label><div className="relative"><input required data-testid="input-password" type={showPassword ? 'text' : 'password'} value={values.password} onChange={update('password')} placeholder="At least 8 characters" className="h-12 w-full rounded-lg border border-input bg-background/70 px-3 pr-20 text-sm outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15" /><button type="button" onClick={() => setShowPassword((visible) => !visible)} className="absolute right-3 top-1/2 -translate-y-1/2 text-[.68rem] font-bold uppercase tracking-[.12em] text-muted-foreground hover:text-primary">{showPassword ? 'Hide' : 'Reveal'}</button></div></div>{isRegister && <div className="grid gap-4 sm:grid-cols-2"><AuthField label="Jabber (optional)" value={values.jabber} onChange={update('jabber')} placeholder="handle@server" /><AuthField label="Telegram (optional)" value={values.telegram} onChange={update('telegram')} placeholder="@handle" /></div>}{error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{error}</p>}<button disabled={busy} type="submit" data-testid="button-submit-auth" className="group mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary px-5 text-sm font-extrabold text-primary-foreground transition hover:-translate-y-0.5 hover:brightness-105 disabled:opacity-50">{busy ? 'Opening Vaultline…' : isRegister ? 'Create member profile' : 'Enter the market'}<ArrowRight size={17} className="transition-transform group-hover:translate-x-1" /></button></form><div className="mt-8 flex items-center justify-between border-t border-border pt-6 text-sm"><span className="text-muted-foreground">{isRegister ? 'Already a member?' : 'New to Vaultline?'}</span><Link href={isRegister ? '/login' : '/register'} className="font-bold text-primary hover:text-accent">{isRegister ? 'Sign in' : 'Create an account'}</Link></div><p className="mt-8 flex items-center gap-2 text-[.68rem] leading-5 text-muted-foreground"><CircleHelp size={13} /> Your saved Vouchers stay private.</p></section></div></main>;
}

function AuthField({ label, type = 'text', value, onChange, placeholder, required = label !== 'Jabber (optional)' && label !== 'Telegram (optional)', minLength }: { label: string; type?: string; value: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void; placeholder: string; required?: boolean; minLength?: number }) {
  return <div><label className="mb-2 block text-xs font-semibold text-muted-foreground">{label}</label><input required={required} minLength={minLength ?? (label === 'Username' ? 2 : undefined)} maxLength={label === 'Username' ? 80 : undefined} data-testid={`input-${label.toLowerCase().replaceAll(' ', '-')}`} type={type} value={value} onChange={onChange} placeholder={placeholder} className="h-12 w-full rounded-lg border border-input bg-background/70 px-3 text-sm outline-none transition placeholder:text-muted-foreground/45 focus:border-primary focus:ring-2 focus:ring-primary/15" /></div>;
}

function WalletSummary({ balance, compact = false }: { balance: number; compact?: boolean }) {
  return <div className={`rounded-xl border border-border bg-surface/75 ${compact ? 'px-3 py-2' : 'p-3.5'}`}><div className="flex items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2"><WalletCards size={15} className="shrink-0 text-muted-foreground" /><span className="mono text-[.72rem] font-medium text-foreground">${balance.toFixed(2)}</span><RefreshCw size={12} className="text-muted-foreground" /></div><span className="flex shrink-0 items-center gap-1 rounded-full border border-accent/40 px-2 py-1 text-[.58rem] font-bold text-accent"><Sparkles size={10} /> Lv.1</span></div>{!compact && <p className="mt-2 text-[.62rem] text-muted-foreground">Available wallet balance</p>}</div>;
}

function AppShell({ children, user, onSignOut, savedCount, cartCount, balance }: { children: ReactNode; user: User; onSignOut: () => void; savedCount: number; cartCount: number; balance: number }) {
  const [location] = useLocation();
  const [mobileMenu, setMobileMenu] = useState(false);
  const navItems = [{ href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard }, { href: '/market', label: 'Market', icon: Compass }, { href: '/saved', label: 'Saved', icon: Bookmark }, { href: '/cart', label: 'Cart', icon: ShoppingCart }, { href: '/orders', label: 'My Vouchers', icon: PackageCheck }, { href: '/deposit', label: 'Deposit', icon: WalletCards }, { href: '/tickets', label: 'Tickets', icon: CircleHelp }];
  const isActive = (href: string) => location === href || (href === '/market' && (location === '/market' || location.startsWith('/voucher/')));
  return <div className="grain min-h-[100dvh]"><aside className="fixed inset-y-0 left-0 z-40 hidden w-[238px] flex-col border-r border-sidebar-border bg-sidebar px-5 py-6 lg:flex"><Logo /><div className="mt-9"><WalletSummary balance={balance} /></div><div className="mt-8"><p className="eyebrow mb-4 px-3 text-[.6rem] text-muted-foreground">collection room</p><nav className="space-y-1">{navItems.map(({ href, label, icon: Icon }) => <Link key={href} href={href} data-testid={`link-nav-${label.toLowerCase().replaceAll(' ', '-')}`} className={`flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-semibold transition ${isActive(href) ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}><Icon size={17} strokeWidth={1.8} />{label}{label === 'Cart' && <span className="mono ml-auto text-[.65rem] text-muted-foreground">{String(cartCount).padStart(2, '0')}</span>}{label === 'Saved' && <span className="mono ml-auto text-[.65rem] text-muted-foreground">{String(savedCount).padStart(2, '0')}</span>}</Link>)}</nav><div className="mt-7 border-t border-border pt-5"><Link href="/account" className={`flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-semibold transition ${isActive('/account') ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}><UserRound size={17} strokeWidth={1.8} /> Account</Link></div></div><div className="mt-auto rounded-xl border border-border bg-surface/55 p-4"><div className="mb-3 flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-md bg-accent/15 text-xs font-extrabold text-accent">{user.username.slice(0, 2).toUpperCase()}</span><div className="min-w-0"><p className="truncate text-xs font-bold">{user.username}</p><p className="mono text-[.58rem] text-muted-foreground">verified member</p></div></div><button onClick={onSignOut} className="flex w-full items-center gap-2 text-xs text-muted-foreground transition hover:text-destructive"><LogOut size={14} /> Sign out</button></div></aside><header className="sticky top-0 z-30 flex h-[68px] items-center justify-between border-b border-border bg-background/90 px-4 backdrop-blur-xl lg:hidden"><Logo compact={false} /><div className="flex items-center gap-1.5"><Link href="/cart" aria-label="Open cart" className="relative rounded-lg p-2 text-muted-foreground hover:text-primary"><ShoppingCart size={18} />{cartCount > 0 && <span className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[.5rem] font-bold text-primary-foreground">{cartCount}</span>}</Link><Link href="/account" aria-label="Open account" className="rounded-lg p-2 text-primary"><UserRound size={18} /></Link><button aria-label="Toggle menu" onClick={() => setMobileMenu((open) => !open)} className="rounded-lg p-2 text-muted-foreground">{mobileMenu ? <X size={19} /> : <Menu size={19} />}</button></div>{mobileMenu && <div className="absolute inset-x-3 top-[60px] rounded-xl border border-border bg-surface p-3 shadow-2xl"><WalletSummary balance={balance} compact /><nav className="mt-3 grid gap-1">{navItems.map(({ href, label, icon: Icon }) => <Link key={href} href={href} onClick={() => setMobileMenu(false)} className={`flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-semibold ${isActive(href) ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}><Icon size={17} /> {label}</Link>)}</nav><button onClick={onSignOut} className="mt-2 flex w-full items-center gap-3 border-t border-border px-3 pt-3 text-sm font-semibold text-destructive"><LogOut size={17} /> Sign out</button></div>}</header><div className="lg:pl-[238px]">{children}</div></div>;
}

function VoucherVisual({ item, large = false }: { item: VoucherListing; large?: boolean }) {
  return <div className={`voucher-art flex ${large ? 'aspect-[1.42/1] sm:aspect-[1.65/1]' : 'aspect-[1.45/1]'} flex-col justify-between rounded-xl p-4 text-white shadow-lg`} style={{ '--art-a': item.imageTreatment.a, '--art-b': item.imageTreatment.b } as CSSProperties}><div className="flex items-start justify-between gap-3"><span className="mono text-[.62rem] tracking-[.18em] text-white/65">VL / {item.id.slice(0, 3).toUpperCase()}</span><div className="flex items-center gap-2"><span className="issuer-card-badge" aria-label={`${voucherNetwork(item.id)} issuer`}><IssuerLogo network={voucherNetwork(item.id)} /></span><span className="rounded-full border border-white/25 px-2 py-1 text-[.55rem] font-bold uppercase tracking-[.13em] text-white/80">{item.rarity}</span></div></div><div className="relative z-10"><p className={`${large ? 'text-3xl sm:text-4xl' : 'text-2xl'} font-extrabold tracking-[-.05em]`}>{item.title}</p><p className="mt-1 text-[.68rem] uppercase tracking-[.12em] text-white/60">{item.setName}</p></div><span className="symbol">{item.imageTreatment.symbol}</span></div>;
}

function LegacyMarketFilters({ filters, setFilters, onClear }: { filters: FilterState; setFilters: (value: FilterState) => void; onClear: () => void }) {
  const update = (key: keyof FilterState) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilters({ ...filters, [key]: event.target.value });
  return <section className="filter-panel relative z-20 overflow-hidden rounded-2xl border border-border bg-surface p-4 shadow-[0_18px_48px_hsl(230_35%_3%/.18)] sm:p-6"><div className="mb-5 flex flex-wrap items-center justify-between gap-3"><div><p className="eyebrow mb-1">market controls</p><h1 className="flex items-center gap-2 text-lg font-extrabold"><Filter size={16} className="text-primary" /> Filter Vouchers</h1></div><button onClick={onClear} className="flex items-center gap-1.5 rounded-md bg-secondary px-3 py-2 text-xs font-bold text-muted-foreground hover:text-foreground"><X size={13} /> Clear all</button></div><div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6"><FilterInput label="Voucher number / BIN" value={filters.voucherNumber} onChange={update('voucherNumber')} placeholder="VL-414720" wide /><label className="min-w-0 text-xs font-semibold text-muted-foreground">Global city<input list="world-cities" value={filters.city} onChange={update('city')} placeholder="Type or choose a city" className="mt-2 h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-xs outline-none focus:border-primary" /><datalist id="world-cities">{worldCities.map((city) => <option key={city} value={city} />)}</datalist></label><FilterSelect label="Country prefix" value={filters.countryPrefix} options={['All', 'US', 'KE', 'UG', 'TZ', 'GB', 'FR', 'CA', 'DE', 'AU', 'JP']} onChange={update('countryPrefix')} /><FilterInput label="State / region" value={filters.stateRegion} onChange={update('stateRegion')} placeholder="California" /><FilterInput label="Zip / postal code" value={filters.postalCode} onChange={update('postalCode')} placeholder="10080" /><FilterSelect label="Voucher brand" value={filters.brand} options={['All', 'Global', 'Regional', 'Local', 'Corporate']} onChange={update('brand')} /><FilterSelect label="Voucher type" value={filters.voucherType} options={['All', 'Store Credit', 'Reward Coupon', 'Promotional Token']} onChange={update('voucherType')} /><FilterSelect label="Voucher level" value={filters.voucherLevel} options={['All', 'Standard', 'Silver', 'Gold', 'Platinum', 'Executive']} onChange={update('voucherLevel')} /><FilterInput label="Issuing institution" value={filters.issuingInstitution} onChange={update('issuingInstitution')} placeholder="Northstar Reserve" /><FilterInput label="Base batch number" value={filters.baseBatchNumber} onChange={update('baseBatchNumber')} placeholder="VL-414720" /><FilterSelect label="Refund policy eligibility" value={filters.refundPolicy} options={['All', 'REFUNDABLE', 'NON-REFUNDABLE']} onChange={update('refundPolicy')} /><div className="grid grid-cols-2 gap-2"><FilterInput label="Minimum USD" value={filters.minPrice} onChange={update('minPrice')} placeholder="0" /><FilterInput label="Maximum USD" value={filters.maxPrice} onChange={update('maxPrice')} placeholder="500" /></div></div></section>;
}

function MarketFilters({ filters, setFilters, onClear, bankOptions = availableBankNames() }: { filters: FilterState; setFilters: (value: FilterState) => void; onClear: () => void; bankOptions?: string[] }) {
  const update = (key: keyof FilterState) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilters({ ...filters, [key]: event.target.value });
  return <section className="filter-panel relative z-20 overflow-hidden rounded-2xl border border-border bg-surface p-4 shadow-[0_18px_48px_hsl(230_35%_3%/.18)] sm:p-6">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div><p className="eyebrow mb-1">market controls</p><h1 className="flex items-center gap-2 text-lg font-extrabold"><Filter size={16} className="text-primary" /> Filter Vouchers</h1></div>
      <button onClick={onClear} className="flex items-center gap-1.5 rounded-md bg-secondary px-3 py-2 text-xs font-bold text-muted-foreground hover:text-foreground"><X size={13} /> Clear all</button>
    </div>
    <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
      <FilterInput label="Voucher number / BIN" value={filters.voucherNumber} onChange={update('voucherNumber')} placeholder="414720, 510510…" wide />
      <FilterInput label="ZIP / postal code" value={filters.postalCode} onChange={update('postalCode')} placeholder="10080, 90210…" />
      <label className="min-w-0 text-xs font-semibold text-muted-foreground">Global city<input list="world-cities" value={filters.city} onChange={update('city')} placeholder="Type or choose a city" className="mt-2 h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-xs outline-none focus:border-primary" /><datalist id="world-cities">{worldCities.map((city) => <option key={city} value={city} />)}</datalist></label>
      <div className="min-w-0"><FilterInput label="Country prefix" value={filters.countryPrefix === 'All' ? '' : filters.countryPrefix} onChange={update('countryPrefix')} placeholder="Type ISO prefix, e.g. US" list="country-prefixes" /><datalist id="country-prefixes">{countryPrefixes.map((prefix) => <option key={prefix} value={prefix} />)}</datalist></div>
      <FilterSelect label="Type" value={filters.transactionType} options={['All', 'Credit', 'Debit', 'Charge']} onChange={update('transactionType')} />
      <FilterSelect label="Refund policy" value={filters.refundPolicy} options={['All', 'REFUNDABLE', 'NON-REFUNDABLE']} onChange={update('refundPolicy')} />
      <FilterSelect label="Bank" value={filters.bank} options={['All', ...bankOptions]} onChange={update('bank')} />
      <FilterSelect label="Level" value={filters.voucherLevel} options={['All', 'Standard', 'Silver', 'Gold', 'Platinum', 'Executive', 'Titanium', 'Signature', 'Infinite', 'World Elite', 'Black', 'Diamond']} onChange={update('voucherLevel')} />
      <FilterSelect label="Card issuer" value={filters.network} options={['All', 'Visa', 'Mastercard', 'Discover', 'Amex', 'JCB', 'UnionPay', 'Diners Club', 'Maestro', 'RuPay', 'Other']} onChange={update('network')} />
      <FilterSelect label="Feature" value={filters.feature} options={['All', 'HOLDER', 'ADDRESS', 'ZIP', 'PHONE', 'EMAIL', 'IP', 'USERAGENT']} onChange={update('feature')} />
      <FilterInput label="State / region" value={filters.stateRegion} onChange={update('stateRegion')} placeholder="California" />
      <FilterInput label="Base batch number" value={filters.baseBatchNumber} onChange={update('baseBatchNumber')} placeholder="VL-414720" />
      <div className="grid grid-cols-2 gap-2"><FilterInput label="Minimum USD" value={filters.minPrice} onChange={update('minPrice')} placeholder="0" /><FilterInput label="Maximum USD" value={filters.maxPrice} onChange={update('maxPrice')} placeholder="500" /></div>
    </div>
  </section>;
}

function FilterInput({ label, value, onChange, placeholder, wide = false, list }: { label: string; value: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void; placeholder: string; wide?: boolean; list?: string }) {
  return <label className={`${wide ? 'sm:col-span-2 lg:col-span-2' : ''} min-w-0 text-xs font-semibold text-muted-foreground`}>{label}<input list={list} value={value} onChange={onChange} placeholder={placeholder} className="mt-2 h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-xs outline-none placeholder:text-muted-foreground/45 focus:border-primary" /></label>;
}

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (event: ChangeEvent<HTMLSelectElement>) => void }) {
  return <label className="min-w-0 text-xs font-semibold text-muted-foreground">{label}<select value={value} onChange={onChange} className="mt-2 h-10 w-full min-w-0 rounded-lg border border-input bg-secondary px-3 text-xs text-muted-foreground outline-none focus:border-primary">{options.map((option) => <option key={option}>{option}</option>)}</select></label>;
}

function LegacyMarketPage({ saved, onToggleSaved, cart, onAddToCart }: { saved: string[]; onToggleSaved: (id: string) => void; cart: CartLine[]; onAddToCart: (id: string) => void }) {
  const [, setLocation] = useLocation();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [sort, setSort] = useState('Featured first');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [filters, setFilters] = useState<FilterState>({ voucherNumber: '', city: '', countryPrefix: 'All', stateRegion: '', postalCode: '', brand: 'All', voucherType: 'All', transactionType: 'All', voucherLevel: 'All', bank: 'All', network: 'All', feature: 'All', issuingInstitution: '', baseBatchNumber: '', refundPolicy: 'All', minPrice: '', maxPrice: '' });
  const filtered = useMemo(() => catalogVouchers().filter((item) => {
    const meta = voucherMeta[item.id];
    if (!meta) return false;
    return matchesVoucherNumberOrBin(meta, filters.voucherNumber)
      && matchesLocation(meta, filters.city, filters.stateRegion)
      && (!filters.countryPrefix || filters.countryPrefix === 'All' || meta.countryPrefix.toLowerCase() === filters.countryPrefix.toLowerCase())
      && (!filters.postalCode || meta.postalCode.toLowerCase().includes(filters.postalCode.toLowerCase()))
      && (filters.brand === 'All' || meta.brand === filters.brand)
      && (filters.voucherType === 'All' || meta.voucherType === filters.voucherType)
      && (filters.voucherLevel === 'All' || meta.voucherLevel === filters.voucherLevel)
      && (filters.bank === 'All' || voucherBanks[item.id]?.trim().toLowerCase() === filters.bank.trim().toLowerCase())
      && (!filters.issuingInstitution || meta.issuingInstitution.toLowerCase().includes(filters.issuingInstitution.toLowerCase()))
      && (!filters.baseBatchNumber || meta.baseBatchNumber.toLowerCase().includes(filters.baseBatchNumber.toLowerCase()))
      && (filters.refundPolicy === 'All' || meta.refundPolicy === filters.refundPolicy)
      && (!filters.minPrice || item.price >= Number(filters.minPrice))
      && (!filters.maxPrice || item.price <= Number(filters.maxPrice));
  }).sort((a, b) => sort === 'Price: low to high' ? a.price - b.price : sort === 'Price: high to low' ? b.price - a.price : Number(b.featured) - Number(a.featured)), [filters, sort, sellerVouchers]);
  const clearFilters = () => setFilters({ voucherNumber: '', city: '', countryPrefix: 'All', stateRegion: '', postalCode: '', brand: 'All', voucherType: 'All', transactionType: 'All', voucherLevel: 'All', bank: 'All', network: 'All', feature: 'All', issuingInstitution: '', baseBatchNumber: '', refundPolicy: 'All', minPrice: '', maxPrice: '' });
  const toggleSelected = (id: string) => setSelectedIds((current) => current.includes(id) ? current.filter((selectedId) => selectedId !== id) : [...current, id]);
  const addSelected = () => { selectedIds.forEach(onAddToCart); setSelectedIds([]); };
  return <main className="mx-auto max-w-[1430px] px-5 py-6 sm:px-8 lg:px-12 lg:py-8"><MarketFilters filters={filters} setFilters={setFilters} onClear={clearFilters} /><div className="mt-7 flex flex-wrap items-center justify-between gap-4 border-b border-border pb-5"><div><p className="eyebrow mb-2">gameloft / live market</p><h2 className="text-3xl font-extrabold tracking-[-.045em]">Browse Vouchers.</h2><p className="mt-2 text-sm text-muted-foreground">{filtered.length} of {catalogVouchers().length} Vouchers available in the current view.</p></div><div className="flex flex-wrap items-center gap-2"><select value={sort} onChange={(event) => setSort(event.target.value)} className="h-10 rounded-lg border border-input bg-surface px-3 text-xs font-bold text-muted-foreground outline-none focus:border-primary"><option>Featured first</option><option>Price: low to high</option><option>Price: high to low</option></select><div className="hidden items-center rounded-lg border border-input p-1 sm:flex"><button onClick={() => setView('grid')} className={`rounded-md p-2 ${view === 'grid' ? 'bg-secondary text-foreground' : 'text-muted-foreground'}`}><Grid2X2 size={15} /></button><button onClick={() => setView('list')} className={`rounded-md p-2 ${view === 'list' ? 'bg-secondary text-foreground' : 'text-muted-foreground'}`}><LayoutList size={15} /></button></div></div></div><div className="my-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface/70 px-4 py-3"><span className="text-xs text-muted-foreground">selected: <strong className="text-foreground">{selectedIds.length}</strong></span><button onClick={addSelected} disabled={!selectedIds.length} className="flex items-center gap-2 rounded-md bg-secondary px-3 py-2 text-xs font-bold text-muted-foreground transition enabled:hover:bg-primary enabled:hover:text-primary-foreground disabled:cursor-not-allowed disabled:opacity-45"><ShoppingCart size={14} /> Add selected to cart</button></div>{filtered.length ? <div className={view === 'grid' ? 'grid gap-5 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3'}>{filtered.map((item, index) => <VoucherRow key={item.id} item={item} saved={saved.includes(item.id)} selected={selectedIds.includes(item.id)} inCart={cart.some((line) => line.id === item.id)} onToggleSaved={onToggleSaved} onToggleSelected={() => toggleSelected(item.id)} onAddToCart={() => onAddToCart(item.id)} onOpen={() => setLocation(`/voucher/${item.id}`)} list={view === 'list'} index={index} />)}</div> : <EmptyState title="No Vouchers match these filters." body="Clear one or more filters to return to the live market." action={clearFilters} actionLabel="Reset filters" />}</main>;
}

function MarketPage({ saved, ownedIds, onToggleSaved, cart, onAddToCart }: { saved: string[]; ownedIds: string[]; onToggleSaved: (id: string) => void; cart: CartLine[]; onAddToCart: (id: string) => void }) {
  const [, setLocation] = useLocation();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [sort, setSort] = useState('Featured first');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const bankOptions = useMemo(availableBankNames, [sellerVouchers]);
  const defaultFilters: FilterState = { voucherNumber: '', city: '', countryPrefix: 'All', stateRegion: '', postalCode: '', brand: 'All', voucherType: 'All', transactionType: 'All', voucherLevel: 'All', bank: 'All', network: 'All', feature: 'All', issuingInstitution: '', baseBatchNumber: '', refundPolicy: 'All', minPrice: '', maxPrice: '' };
  const [filters, setFilters] = useState<FilterState>(defaultFilters);
  const filtered = useMemo(() => catalogVouchers().filter((item) => {
    if (ownedIds.includes(item.id)) return false;
    const meta = voucherMeta[item.id];
    if (!meta) return false;
    const features = isSellerListing(item.id) ? availableFeatureKeys(meta) : (voucherFeatures[item.id] ?? []);
    return matchesVoucherNumberOrBin(meta, filters.voucherNumber)
      && matchesLocation(meta, filters.city, filters.stateRegion)
      && (!filters.countryPrefix || filters.countryPrefix === 'All' || meta.countryPrefix.toLowerCase() === filters.countryPrefix.toLowerCase())
      && (!filters.postalCode || meta.postalCode.toLowerCase().includes(filters.postalCode.toLowerCase()))
      && (filters.brand === 'All' || meta.brand === filters.brand)
      && (filters.voucherType === 'All' || meta.voucherType === filters.voucherType)
      && (filters.transactionType === 'All' || voucherTransactionTypes[item.id] === filters.transactionType)
      && (filters.voucherLevel === 'All' || meta.voucherLevel === filters.voucherLevel)
      && (filters.bank === 'All' || voucherBanks[item.id]?.trim().toLowerCase() === filters.bank.trim().toLowerCase())
      && (filters.network === 'All' || voucherNetworks[item.id] === filters.network)
      && (filters.feature === 'All' || features.includes(filters.feature))
      && (!filters.baseBatchNumber || meta.baseBatchNumber.toLowerCase().includes(filters.baseBatchNumber.toLowerCase()))
      && (filters.refundPolicy === 'All' || meta.refundPolicy === filters.refundPolicy)
      && (!filters.minPrice || item.price >= Number(filters.minPrice))
      && (!filters.maxPrice || item.price <= Number(filters.maxPrice));
  }).sort((a, b) => sort === 'Price: low to high' ? a.price - b.price : sort === 'Price: high to low' ? b.price - a.price : Number(b.featured) - Number(a.featured)), [filters, sort, ownedIds, bankOptions]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageItems = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const firstVisible = filtered.length ? (currentPage - 1) * pageSize + 1 : 0;
  const lastVisible = Math.min(currentPage * pageSize, filtered.length);
  const pageNumbers = useMemo(() => [...new Set([1, totalPages, currentPage - 1, currentPage, currentPage + 1].filter((value) => value >= 1 && value <= totalPages))].sort((a, b) => a - b), [currentPage, totalPages]);
  useEffect(() => {
    setPage(1);
  }, [filters, sort, pageSize]);
  const clearFilters = () => setFilters(defaultFilters);
  const toggleSelected = (id: string) => setSelectedIds((current) => current.includes(id) ? current.filter((selectedId) => selectedId !== id) : [...current, id]);
  const addSelected = () => { selectedIds.forEach(onAddToCart); setSelectedIds([]); };
   return <main className="mx-auto max-w-[1430px] px-5 py-6 sm:px-8 lg:px-12 lg:py-8"><MarketFilters filters={filters} setFilters={setFilters} onClear={clearFilters} bankOptions={bankOptions} /><div className="mt-4 flex flex-wrap items-center justify-end gap-2"><select aria-label="Sort Vouchers" value={sort} onChange={(event) => setSort(event.target.value)} className="h-9 rounded-lg border border-input bg-surface px-3 text-xs font-bold text-muted-foreground outline-none focus:border-primary"><option>Featured first</option><option>Price: low to high</option><option>Price: high to low</option></select><button onClick={addSelected} disabled={!selectedIds.length} className="flex h-9 items-center gap-2 rounded-lg bg-primary px-3 text-xs font-bold text-primary-foreground transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"><ShoppingCart size={14} /> Add selected</button></div>{filtered.length ? <>{pageItems.some((item) => isSellerListing(item.id)) && <SellerMarketHeader />}<div className="mt-3 space-y-2">{pageItems.map((item, index) => <VoucherRow key={item.id} item={item} saved={saved.includes(item.id)} selected={selectedIds.includes(item.id)} inCart={cart.some((line) => line.id === item.id)} onToggleSaved={onToggleSaved} onToggleSelected={() => toggleSelected(item.id)} onAddToCart={() => onAddToCart(item.id)} onOpen={() => setLocation(`/voucher/${item.id}`)} index={index} />)}</div><div className="mt-5 flex flex-col gap-4 rounded-xl border border-border bg-surface/70 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"><p className="text-xs text-muted-foreground">Showing <strong className="text-foreground">{firstVisible}–{lastVisible}</strong> of <strong className="text-foreground">{filtered.length}</strong> Vouchers</p><div className="flex flex-wrap items-center gap-3"><label className="flex items-center gap-2 text-xs text-muted-foreground">Rows<select aria-label="Rows per page" value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))} className="h-8 rounded-md border border-border bg-background px-2 text-xs font-bold text-foreground outline-none focus:border-primary">{[10, 20, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}</select></label><nav aria-label="Voucher pages" className="flex items-center gap-1"><button onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={currentPage === 1} className="rounded-md border border-border px-2.5 py-1.5 text-xs font-bold text-muted-foreground hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40">Previous</button>{pageNumbers.map((pageNumber, index) => <span key={pageNumber} className="flex items-center gap-1">{index > 0 && pageNumber - pageNumbers[index - 1] > 1 && <span className="px-1 text-xs text-muted-foreground">…</span>}<button onClick={() => setPage(pageNumber)} aria-current={currentPage === pageNumber ? 'page' : undefined} className={`min-w-8 rounded-md border px-2 py-1.5 text-xs font-bold ${currentPage === pageNumber ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:border-primary hover:text-primary'}`}>{pageNumber}</button></span>)}<button onClick={() => setPage((value) => Math.min(totalPages, value + 1))} disabled={currentPage === totalPages} className="rounded-md border border-border px-2.5 py-1.5 text-xs font-bold text-muted-foreground hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40">Next</button></nav></div></div></> : <div className="mt-3"><EmptyState title="No Vouchers match these filters." body="Clear one or more filters to return to the live market." action={clearFilters} actionLabel="Reset filters" /></div>}</main>;
}

function IssuerLogo({ network }: { network: string }) {
  const normalized = network.trim().toLowerCase();
  if (normalized === 'visa') return <span className="issuer-logo issuer-logo-visa">VISA</span>;
  if (normalized === 'mastercard') return <span className="issuer-logo issuer-logo-mastercard"><span className="issuer-circles" /><span className="issuer-word">mastercard</span></span>;
  if (normalized === 'maestro') return <span className="issuer-logo issuer-logo-maestro"><span className="issuer-circles" /><span className="issuer-word">maestro</span></span>;
  if (normalized === 'discover') return <span className="issuer-logo issuer-logo-discover">DISC<span>OVER</span></span>;
  if (normalized === 'amex') return <span className="issuer-logo issuer-logo-amex">AMERICAN<br />EXPRESS</span>;
  if (normalized === 'jcb') return <span className="issuer-logo issuer-logo-jcb">JCB</span>;
  if (normalized === 'unionpay') return <span className="issuer-logo issuer-logo-unionpay">UnionPay</span>;
  if (normalized === 'diners club') return <span className="issuer-logo issuer-logo-diners">DINERS<br />CLUB</span>;
  if (normalized === 'rupay') return <span className="issuer-logo issuer-logo-rupay">RuPay</span>;
  return <span className="issuer-logo issuer-logo-generic">{network.slice(0, 3).toUpperCase()}</span>;
}

function voucherNetwork(voucherId: string) {
  return voucherNetworks[voucherId] ?? 'Card';
}

function sellerTransactionLabel(voucherId: string, meta: VoucherMeta) {
  const transaction = voucherTransactionTypes[voucherId]?.toUpperCase();
  if (transaction === 'CREDIT' || transaction === 'DEBIT' || transaction === 'CHARGE') return transaction;
  const descriptor = `${meta.voucherType}`.toLowerCase();
  if (descriptor.includes('charge')) return 'CHARGE';
  if (descriptor.includes('debit')) return 'DEBIT';
  if (descriptor.includes('credit')) return 'CREDIT';
  return '—';
}

function sellerCountryFlag(countryPrefix: string) {
  const flags: Record<string, string> = {
    US: '🇺🇸',
    BE: '🇧🇪',
    CA: '🇨🇦',
    GB: '🇬🇧',
    FR: '🇫🇷',
    DE: '🇩🇪',
    AU: '🇦🇺',
    JP: '🇯🇵',
  };
  return flags[countryPrefix.toUpperCase()] ?? '🌐';
}

function voucherCountryLabel(countryPrefix?: string | null, countryName?: string | null) {
  if (countryName) return countryPrefix ? `${countryName} (${countryPrefix})` : countryName;
  return countryPrefix || 'Not identified by BIN';
}

function voucherCountry(meta: VoucherMeta) {
  return voucherCountryLabel(meta.countryPrefix, meta.countryName);
}

function compactListingDate(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', timeZone: 'UTC' });
}

function SellerFeatureStrip({ meta }: { meta: VoucherMeta }) {
  const availability = meta.availableFields ?? {
    holder: false,
    address: Boolean(meta.city || meta.stateRegion),
    postalCode: Boolean(meta.postalCode),
    phone: false,
    email: false,
    country: Boolean(meta.countryPrefix),
    cardDetails: false,
  };
  const features = [
    { label: 'Holder', Icon: UserRound, active: availability.holder },
    { label: 'Address', Icon: MapPin, active: availability.address },
    { label: 'Postal code', Icon: Hash, active: availability.postalCode },
    { label: 'Phone', Icon: Phone, active: availability.phone },
    { label: 'Email', Icon: Mail, active: availability.email },
    { label: 'Country', Icon: Globe2, active: availability.country },
    { label: 'Card details', Icon: CreditCard, active: availability.cardDetails },
  ];
  return <div className="seller-feature-strip" aria-label="Available voucher fields">{features.map(({ label, Icon, active }) => <span key={label} title={active ? `${label} available` : `${label} unavailable`} className={`seller-feature-icon${active ? ' is-active' : ''}`}><Icon size={12} strokeWidth={1.8} /></span>)}</div>;
}

function SellerMarketHeader() {
  return <div className="seller-voucher-header" aria-hidden="true">
    <span />
    <span>BIN / Bank</span>
    <span>Date</span>
    <span>Type</span>
    <span>Country</span>
    <span className="seller-voucher-header-postal">ZIP</span>
    <span>Features</span>
    <span>City</span>
    <span>Refund</span>
    <span>Price</span>
    <span>Actions</span>
  </div>;
}

function SellerVoucherRow({ item, saved, selected, inCart, unavailable, cartMode = false, cartHoldLabel, onToggleSaved, onToggleSelected, onAddToCart, onRemove, onOpen, index }: { item: VoucherListing; saved: boolean; selected: boolean; inCart: boolean; unavailable: boolean; cartMode?: boolean; cartHoldLabel?: string; onToggleSaved: (id: string) => void; onToggleSelected: () => void; onAddToCart: () => void; onRemove?: (id: string) => void; onOpen: () => void; index: number }) {
  const meta = voucherMeta[item.id];
  if (!meta) return null;
  const network = voucherNetwork(item.id);
  const code = meta.binPrefix || meta.voucherNumber.replace(/^BIN\s+/i, '') || '—';
  const bank = meta.issuingBank || 'Bank unavailable';
  const type = sellerTransactionLabel(item.id, meta);
  const level = meta.voucherLevel || '—';
  const country = voucherCountry(meta);
  const city = meta.city || '—';
  const region = meta.stateRegion && meta.stateRegion !== city ? meta.stateRegion : '';
  const refund = meta.refundPolicy === 'REFUNDABLE' ? 'Yes' : meta.refundPolicy === 'NON-REFUNDABLE' ? 'No' : '—';
  return <article className={`seller-voucher-row animate-drift-in delay-${Math.min(index + 1, 3)}${unavailable ? ' is-unavailable' : ''}`}>
    <button disabled={unavailable} onClick={onToggleSelected} aria-label={selected ? 'Deselect Voucher' : 'Select Voucher'} className={`seller-select-box${selected ? ' is-selected' : ''}`}>{selected ? <Check size={13} /> : <span />}</button>
    <div className="seller-voucher-bin-bank">
      <button onClick={onOpen} aria-label={`Open ${meta.voucherNumber}`} className="seller-network-button"><IssuerLogo network={network} /></button>
      <button onClick={onOpen} className="seller-voucher-identity">
        <span className="seller-voucher-code-line"><span className="seller-voucher-code">{code}</span></span>
        <span className="seller-voucher-bank">{bank}</span>
      </button>
    </div>
    <span className="seller-voucher-date">{meta.voucherDate || compactListingDate(meta.listedAt)}</span>
    <div className="seller-voucher-type"><span>{type}</span><small>{level}</small></div>
     <div className="seller-voucher-country" title={country} aria-label={`Country ${country}`}><span className="seller-country-flag" aria-hidden="true">{sellerCountryFlag(meta.countryPrefix)}</span><span className="seller-country-code">{country}</span></div>
    <span className="seller-voucher-postal">{meta.postalCode || '—'}</span>
    <SellerFeatureStrip meta={meta} />
    <div className="seller-voucher-city"><span>{city}</span>{region && <small>{region}</small>}</div>
    <span className="seller-voucher-refund">{refund}</span>
    <span className="seller-voucher-price">${item.price.toFixed(2)}{cartHoldLabel && <small className="block text-[.55rem] font-medium text-muted-foreground">Held {cartHoldLabel}</small>}</span>
    <div className="seller-voucher-actions">
      {cartMode
        ? <button type="button" onClick={() => onRemove?.(item.id)} aria-label="Remove Voucher from cart" title="Remove from cart" className="seller-cart-button"><X size={14} /></button>
        : <button disabled={unavailable} onClick={onAddToCart} aria-label={inCart ? 'Voucher added to cart' : 'Add Voucher to cart'} className={`seller-cart-button${inCart ? ' is-added' : ''}`}>{inCart ? <Check size={14} /> : <ShoppingCart size={14} />}</button>}
      <SaveButton saved={saved} onClick={() => onToggleSaved(item.id)} id={item.id} />
    </div>
  </article>;
}

function VoucherRow({ item, saved, selected, inCart, unavailable = false, cartMode = false, cartHoldLabel, onToggleSaved, onToggleSelected, onAddToCart, onRemove, onOpen, index = 0 }: { item: VoucherListing; saved: boolean; selected: boolean; inCart: boolean; unavailable?: boolean; cartMode?: boolean; cartHoldLabel?: string; onToggleSaved: (id: string) => void; onToggleSelected: () => void; onAddToCart: () => void; onRemove?: (id: string) => void; onOpen: () => void; list?: boolean; index?: number }) {
  const meta = voucherMeta[item.id];
  if (!meta) return null;
  const seller = isSellerListing(item.id);
  if (seller) return <SellerVoucherRow item={item} saved={saved} selected={selected} inCart={inCart} unavailable={unavailable} cartMode={cartMode} cartHoldLabel={cartHoldLabel} onToggleSaved={onToggleSaved} onToggleSelected={onToggleSelected} onAddToCart={onAddToCart} onRemove={onRemove} onOpen={onOpen} index={index} />;
  const network = voucherNetwork(item.id);
  return <article className={`animate-drift-in delay-${Math.min(index + 1, 3)} flex min-h-[74px] items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2 transition hover:border-primary/35 sm:gap-4 ${unavailable ? 'border-destructive/25 bg-secondary/70 grayscale opacity-65' : ''}${seller ? ' border-indigo-500/20' : ''}`}>
    <button disabled={unavailable} onClick={onToggleSelected} aria-label={selected ? 'Deselect Voucher' : 'Select Voucher'} className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition ${selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input text-muted-foreground hover:border-primary'} disabled:cursor-not-allowed`}>{selected ? <Check size={14} /> : <span className="h-2.5 w-2.5 rounded-sm border border-current" />}</button>
    <button onClick={onOpen} aria-label={`Open ${meta.voucherNumber}`} className="flex h-10 min-w-10 shrink-0 items-center justify-center rounded-md border border-primary/25 bg-primary/10 px-1.5 text-primary">{seller ? <span className="text-[.55rem] font-black">BIN</span> : <IssuerLogo network={network} />}</button>
     <div className="min-w-0 flex-1"><div className="flex min-w-0 items-center gap-2"><button onClick={onOpen} className="block max-w-full truncate text-left text-sm font-extrabold tracking-[-.02em] hover:text-primary">{meta.voucherNumber}</button><span className={`shrink-0 text-[.62rem] font-bold ${unavailable ? 'text-destructive' : 'text-primary'}`} title={unavailable ? 'Unavailable' : 'Available'}>{unavailable ? '🛑' : '✅'}</span></div><p className="mt-1 truncate text-[.68rem] text-muted-foreground">{voucherNetworks[item.id]} · {voucherCountry(meta)} · {meta.city} · {meta.issuingInstitution}</p></div>
    <div className="min-w-[74px] text-right"><p className="text-[.65rem] text-muted-foreground">{meta.voucherLevel}</p><p className="mono mt-1 text-sm font-bold text-amber-400">${item.price.toFixed(2)}</p>{cartHoldLabel && <p className="mono mt-1 text-[.52rem] text-muted-foreground">Held {cartHoldLabel}</p>}</div>
    {cartMode
      ? <button type="button" onClick={() => onRemove?.(item.id)} aria-label="Remove Voucher from cart" title="Remove from cart" className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border px-2 text-[.6rem] font-extrabold text-muted-foreground transition hover:border-destructive/50 hover:text-destructive"><X size={13} /><span className="hidden sm:inline">Remove</span></button>
      : <button disabled={unavailable} onClick={onAddToCart} className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[.6rem] font-extrabold transition ${inCart ? 'border-primary/30 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:border-primary/50 hover:text-primary'} disabled:cursor-not-allowed disabled:opacity-50`}>{inCart ? <Check size={13} /> : <ShoppingCart size={13} />}<span className="hidden sm:inline">{inCart ? 'Added' : 'Cart'}</span></button>}<SaveButton saved={saved} onClick={() => onToggleSaved(item.id)} id={item.id} />
  </article>;
}

function SaveButton({ saved, onClick, id }: { saved: boolean; onClick: () => void; id: string }) {
  return <button onClick={onClick} aria-label={saved ? 'Remove Voucher from saved' : 'Save Voucher'} className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition ${saved ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:border-primary/50 hover:text-primary'}`}>{saved ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}</button>;
}

function VoucherDetailPage({ saved, onToggleSaved, onAddToCart }: { saved: string[]; onToggleSaved: (id: string) => void; onAddToCart: (id: string) => void }) {
  const params = useParams<{ id: string }>();
  const [, setLocation] = useLocation();
  const [added, setAdded] = useState(false);
  const item = catalogVouchers().find((voucher) => voucher.id === params.id);
  if (!item) return <NotFoundState />;
  const meta = voucherMeta[item.id];
  const seller = isSellerListing(item.id);
  return <main className="mx-auto max-w-[1200px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <button onClick={() => setLocation('/market')} className="mb-8 flex items-center gap-2 text-xs font-bold text-muted-foreground hover:text-primary">← Back to market</button>
    <div className="grid gap-8 lg:grid-cols-[1.12fr_.88fr] lg:gap-12">
      <div><VoucherVisual item={item} large />{!seller && <div className="mt-4 grid grid-cols-3 gap-3">{['front view', 'value check', 'issuer check'].map((label) => <div key={label} className="flex aspect-[1.6/1] items-end rounded-lg border border-border bg-secondary/45 p-3 text-[.58rem] uppercase tracking-[.12em] text-muted-foreground">{label}</div>)}</div>}</div>
      <div className="flex flex-col">
        <div className="flex items-center justify-between"><p className="eyebrow">{seller ? 'Seller voucher' : 'Voucher'} / {meta.voucherNumber}</p><SaveButton saved={saved.includes(item.id)} onClick={() => onToggleSaved(item.id)} id={item.id} /></div>
        <h1 className="mt-5 text-3xl font-extrabold tracking-[-.05em] sm:text-4xl">{seller ? meta.voucherNumber : item.title}</h1>
        {seller
           ? <p className="mt-2 text-sm text-muted-foreground">Listed {formatDateOnly(meta.listedAt)} · {meta.city || '—'} · {voucherCountry(meta)}</p>
          : <p className="mt-2 text-sm text-muted-foreground">{meta.issuingInstitution} <span className="mx-2 text-border">/</span> {voucherCountry(meta)}</p>}
         <div className="my-8 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border">
          {seller ? <>
            <DetailStat label="BIN" value={meta.binPrefix || 'Unavailable'} />
             <DetailStat label="Network" value={voucherNetwork(item.id)} />
             <DetailStat label="Type" value={sellerTransactionLabel(item.id, meta)} />
             <DetailStat label="Level" value={meta.voucherLevel || '—'} />
             <DetailStat label="Country" value={voucherCountry(meta)} />
             <DetailStat label="Postal code" value={meta.postalCode || '—'} />
          </> : <>
            <DetailStat label="Voucher number" value={meta.voucherNumber} />
            <DetailStat label="Voucher level" value={meta.voucherLevel} />
            <DetailStat label="City" value={meta.city} />
            <DetailStat label="Refund policy" value={meta.refundPolicy} />
          </>}
        </div>
        <div className="mt-auto rounded-xl border border-primary/20 bg-primary/[.06] p-5"><p className="mono text-[.62rem] uppercase tracking-[.14em] text-muted-foreground">current asking</p><p className="mt-2 text-3xl font-black tracking-wide text-amber-400">${item.price.toFixed(2)}</p><button onClick={() => { onAddToCart(item.id); setAdded(true); }} disabled={added} className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary text-sm font-extrabold text-primary-foreground transition hover:brightness-105 disabled:cursor-default disabled:bg-primary/20 disabled:text-primary">{added ? <><Check size={17} /> Added to cart</> : <><ShoppingCart size={17} /> Add to cart</>}</button><p className="mt-3 text-center text-xs leading-5 text-muted-foreground">{seller ? 'Voucher details remain protected until purchase and an explicit check.' : 'A Voucher is held for you until checkout confirms the wallet transaction.'}</p></div>
        {seller ? <div className="mt-5 flex items-center gap-3 border-t border-border pt-5"><ShieldCheck size={17} className="text-primary" /><p className="text-xs text-muted-foreground">The full voucher details are revealed only after purchase and “Check Voucher”.</p></div> : <div className="mt-5 flex items-center gap-3 border-t border-border pt-5"><span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent/15 text-xs font-extrabold text-accent">{item.seller.slice(0, 2).toUpperCase()}</span><div><p className="text-sm font-bold">{item.seller}</p><p className="text-xs text-muted-foreground">Trusted issuer · {item.sellerRating} rating</p></div><ShieldCheck size={17} className="ml-auto text-primary" /></div>}
      </div>
    </div>
  </main>;
}

function DetailStat({ label, value }: { label: string; value: string }) {
  return <div className="bg-surface p-4"><p className="mono text-[.58rem] uppercase tracking-[.11em] text-muted-foreground">{label}</p><p className="mt-2 break-words text-sm font-bold capitalize">{value}</p></div>;
}

function DashboardPage({ user, balance, cartCount, savedCount }: { user: User; balance: number; cartCount: number; savedCount: number }) {
  const [, setLocation] = useLocation();
  const featuredVouchers = catalogVouchers().slice(0, 3);
  return <main className="mx-auto max-w-[1200px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <div className="mb-10"><p className="eyebrow mb-3">gameloft / overview</p><h1 className="text-3xl font-extrabold tracking-[-.045em] sm:text-4xl">Welcome back, {user.username}.</h1><p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">Your Vaultline activity, wallet, and Voucher inventory in one place.</p></div>
    <div className="grid gap-4 sm:grid-cols-3"><SummaryCard icon={WalletCards} label="Wallet balance" value={`$${balance.toFixed(2)}`} action={() => setLocation('/deposit')} actionLabel="Deposit" /><SummaryCard icon={ShoppingCart} label="Cart items" value={String(cartCount).padStart(2, '0')} action={() => setLocation('/cart')} actionLabel="Open cart" /><SummaryCard icon={Ticket} label="My Vouchers" value={String(savedCount).padStart(2, '0')} action={() => setLocation('/orders')} actionLabel="View Vouchers" /></div>
    <section className="mt-6 rounded-2xl border border-border bg-surface p-5 sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-4"><div><p className="eyebrow mb-2 text-accent">live inventory</p><h2 className="text-xl font-extrabold">Find your next Voucher.</h2><p className="mt-2 text-sm text-muted-foreground">Browse the latest verified Vaultline Vouchers.</p></div><button onClick={() => setLocation('/market')} className="flex items-center gap-2 rounded-lg bg-primary px-4 py-3 text-xs font-extrabold text-primary-foreground hover:brightness-105">Open market <ArrowRight size={15} /></button></div>
      {featuredVouchers.length ? <div className="mt-6 grid gap-3 sm:grid-cols-3">{featuredVouchers.map((item) => <button key={item.id} onClick={() => setLocation(`/voucher/${item.id}`)} className="text-left"><VoucherVisual item={item} /><span className="mt-2 block truncate text-xs font-bold">{item.title}</span></button>)}</div> : <p className="mt-6 rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">No seller vouchers are available right now.</p>}
    </section>
  </main>;
}

function SummaryCard({ icon: Icon, label, value, action, actionLabel }: { icon: typeof WalletCards; label: string; value: string; action: () => void; actionLabel: string }) {
  return <section className="rounded-xl border border-border bg-surface p-5"><div className="flex items-center justify-between"><Icon size={18} className="text-primary" /><span className="eyebrow text-[.58rem]">{label}</span></div><p className="mt-5 text-2xl font-extrabold">{value}</p><button onClick={action} className="mt-4 text-xs font-bold text-muted-foreground hover:text-primary">{actionLabel} <ArrowRight size={13} className="ml-1 inline" /></button></section>;
}

function formatCartTime(expiresAt: number, now: number) {
  const remaining = Math.max(0, expiresAt - now);
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function CartPage({ cart, balance, saved, onToggleSaved, onRemove, onClear, onCheckout, checkoutError }: { cart: CartLine[]; balance: number; saved: string[]; onToggleSaved: (id: string) => void; onRemove: (id: string) => void; onClear: () => void; onCheckout: (voucherIds: string[]) => Promise<void>; checkoutError: string }) {
  const [, setLocation] = useLocation();
  const cartItems = cart.map((line) => ({ line, item: catalogVouchers().find((voucher) => voucher.id === line.id) })).filter((entry): entry is { line: CartLine; item: VoucherListing } => Boolean(entry.item));
  const [selectedIds, setSelectedIds] = useState<string[]>(() => cart.map((line) => line.id));
  const selectedItems = cartItems.filter(({ item }) => selectedIds.includes(item.id));
  const subtotal = selectedItems.reduce((total, entry) => total + entry.item.price, 0);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const allSelected = cartItems.length > 0 && selectedItems.length === cartItems.length;
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    cart.filter((line) => line.expiresAt <= now).forEach((line) => onRemove(line.id));
  }, [cart, now, onRemove]);
  useEffect(() => {
    const cartIds = new Set(cart.map((line) => line.id));
    setSelectedIds((current) => current.filter((id) => cartIds.has(id)));
  }, [cart]);
  const toggleSelected = (id: string) => setSelectedIds((current) => current.includes(id) ? current.filter((selectedId) => selectedId !== id) : [...current, id]);
  const removeSelected = () => selectedItems.forEach(({ item }) => onRemove(item.id));
  const checkout = async () => {
    if (!selectedItems.length) return;
    setBusy(true);
    try {
      await onCheckout(selectedItems.map(({ item }) => item.id));
    } finally {
      setBusy(false);
    }
  };
  return <main className="mx-auto max-w-[1430px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div><p className="eyebrow mb-3">gameloft / cart</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">Your Voucher cart.</h1><p className="mt-3 text-sm text-muted-foreground">{cartItems.length ? 'Choose the Vouchers to include in checkout.' : 'Vouchers you add from the market will appear here.'}</p></div>
      {cartItems.length > 0 && <button onClick={onClear} className="flex items-center gap-2 rounded-lg border border-destructive/30 px-3 py-2 text-xs font-bold text-destructive hover:bg-destructive/10"><X size={14} /> Clear cart</button>}
    </div>
    {cartItems.length ? <div className="grid gap-6 lg:grid-cols-[1fr_330px]">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface/70 px-4 py-3">
          <label className="flex cursor-pointer items-center gap-2.5 text-xs font-bold text-foreground">
            <input type="checkbox" checked={allSelected} aria-checked={selectedItems.length > 0 && !allSelected ? 'mixed' : allSelected} onChange={(event) => setSelectedIds(event.target.checked ? cartItems.map(({ item }) => item.id) : [])} className="h-4 w-4 accent-primary" />
            Select all Vouchers
            <span className="font-normal text-muted-foreground">{selectedItems.length} of {cartItems.length} selected</span>
          </label>
          <button onClick={removeSelected} disabled={!selectedItems.length} className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-[.65rem] font-bold text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40"><X size={13} /> Remove selected</button>
        </div>
        {cartItems.some(({ item }) => isSellerListing(item.id)) && <SellerMarketHeader />}
        <div className="space-y-2">
          {cartItems.map(({ item, line }, index) => <VoucherRow
            key={item.id}
            item={item}
            saved={saved.includes(item.id)}
            selected={selectedIds.includes(item.id)}
            inCart
            cartMode
            cartHoldLabel={formatCartTime(line.expiresAt, now)}
            onToggleSaved={onToggleSaved}
            onToggleSelected={() => toggleSelected(item.id)}
            onAddToCart={() => undefined}
            onRemove={onRemove}
            onOpen={() => setLocation(`/voucher/${item.id}`)}
            index={index}
          />)}
        </div>
      </div>
      <aside className="h-fit rounded-xl border border-border bg-surface p-5">
        <p className="eyebrow mb-4">order summary</p>
        <div className="flex justify-between gap-3 text-sm"><span className="text-muted-foreground">Selected Vouchers</span><strong>{selectedItems.length}</strong></div>
        <div className="mt-3 flex justify-between gap-3 text-sm"><span className="text-muted-foreground">Selected subtotal</span><strong>${subtotal.toFixed(2)}</strong></div>
        <div className="mt-3 flex justify-between gap-3 text-sm"><span className="text-muted-foreground">Wallet balance</span><strong className="text-primary">${balance.toFixed(2)}</strong></div>
        <div className="my-5 border-t border-border pt-5"><div className="flex justify-between"><span className="font-bold">Total</span><strong className="text-xl">${subtotal.toFixed(2)}</strong></div></div>
        {checkoutError && <p className="mb-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{checkoutError}</p>}
        <button onClick={checkout} disabled={busy || !selectedItems.length} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary text-xs font-extrabold text-primary-foreground hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50">{busy ? 'Processing…' : <><ShoppingCart size={15} /> Checkout {selectedItems.length} Voucher{selectedItems.length === 1 ? '' : 's'}</>}</button>
        <button onClick={() => setLocation('/deposit')} className="mt-2 flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-primary/30 text-xs font-bold text-primary hover:bg-primary/10"><WalletCards size={15} /> Add wallet funds</button>
      </aside>
    </div> : <EmptyState title="Your Voucher cart is empty." body="Browse the market and select Vouchers you want to keep together." action={() => setLocation('/market')} actionLabel="Browse market" />}
  </main>;
}

function formatOrderDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatDateOnly(value?: string | null) {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
}

function PageControls({ page, pageSize, total, onPageChange, label }: { page: number; pageSize: number; total: number; onPageChange: (page: number) => void; label: string }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pages = [...new Set([1, currentPage - 1, currentPage, currentPage + 1, totalPages].filter((value) => value >= 1 && value <= totalPages))];
  return <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface/70 px-4 py-3">
    <p className="text-xs text-muted-foreground">{label} · Page <strong className="text-foreground">{currentPage}</strong> of <strong className="text-foreground">{totalPages}</strong></p>
    <nav aria-label={`${label} pages`} className="flex items-center gap-1">
      <button onClick={() => onPageChange(Math.max(1, currentPage - 1))} disabled={currentPage === 1} className="rounded-md border border-border px-2.5 py-1.5 text-xs font-bold text-muted-foreground hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40">Previous</button>
      {pages.map((pageNumber, index) => <span key={pageNumber} className="flex items-center gap-1">{index > 0 && pageNumber - pages[index - 1] > 1 && <span className="px-1 text-xs text-muted-foreground">…</span>}<button onClick={() => onPageChange(pageNumber)} aria-current={currentPage === pageNumber ? 'page' : undefined} className={`min-w-8 rounded-md border px-2 py-1.5 text-xs font-bold ${currentPage === pageNumber ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:border-primary hover:text-primary'}`}>{pageNumber}</button></span>)}
      <button onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))} disabled={currentPage === totalPages} className="rounded-md border border-border px-2.5 py-1.5 text-xs font-bold text-muted-foreground hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40">Next</button>
    </nav>
  </div>;
}

function OrderTable({ orders, onOpen }: { orders: VoucherOrder[]; onOpen: (orderId: string) => void }) {
  return <div className="overflow-hidden rounded-xl border border-border bg-surface">
    <div className="hidden border-b border-border bg-secondary/55 px-4 py-3 text-[.58rem] font-bold uppercase tracking-[.13em] text-muted-foreground md:grid md:grid-cols-[1.2fr_.6fr_.7fr_1.3fr_auto] md:items-center md:gap-4"><span>Order ID</span><span>Vouchers</span><span>Total</span><span>Purchased at</span><span>Actions</span></div>
    {orders.map((order) => <div key={order.orderId} className="grid gap-3 border-b border-border px-4 py-4 last:border-0 md:grid-cols-[1.2fr_.6fr_.7fr_1.3fr_auto] md:items-center md:gap-4">
      <div><p className="mono text-xs font-bold text-foreground">#{order.orderId.slice(0, 8)}</p><p className="mt-1 text-[.62rem] text-muted-foreground md:hidden">Order ID</p></div>
      <div><p className="text-sm font-bold">{order.count}</p><p className="text-[.62rem] text-muted-foreground md:hidden">Vouchers</p></div>
      <div><p className="text-sm font-black text-primary">${order.total.toFixed(2)}</p><p className="text-[.62rem] text-muted-foreground md:hidden">Total</p></div>
      <div><p className="text-xs text-muted-foreground">{formatOrderDate(order.purchasedAt)}</p><p className="text-[.62rem] text-muted-foreground md:hidden">Purchased at</p></div>
      <button onClick={() => onOpen(order.orderId)} className="flex h-9 w-fit items-center gap-2 rounded-md border border-primary/30 px-3 text-[.62rem] font-extrabold text-primary hover:bg-primary/10">View Vouchers <ArrowRight size={13} /></button>
    </div>)}
  </div>;
}

function OrdersPage({ userId }: { userId: string }) {
  const [, setLocation] = useLocation();
  const [orders, setOrders] = useState<VoucherOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 10;
  useEffect(() => {
    let active = true;
    setLoading(true);
    apiRequest<{ orders: VoucherOrder[] }>(`/api/users/${userId}/orders`, { method: 'GET' })
      .then((result) => { if (active) setOrders(result.orders); })
      .catch((requestError) => { if (active) setError(requestError instanceof Error ? requestError.message : 'Orders could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [userId]);
  const pageOrders = orders.slice((page - 1) * pageSize, page * pageSize);
  return <main className="mx-auto max-w-[1280px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <div className="mb-8"><p className="eyebrow mb-3">gameloft / vouchers</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">My Vouchers.</h1><p className="mt-3 text-sm text-muted-foreground">Your Vouchers are grouped here by order ID, including multi-Voucher purchases.</p></div>
    {error && <p className="mb-5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{error}</p>}
     {loading ? <div className="rounded-xl border border-border bg-surface p-6 text-sm text-muted-foreground">Loading orders…</div> : orders.length ? <><OrderTable orders={pageOrders} onOpen={(orderId) => setLocation(`/orders/${orderId}`)} /><PageControls page={page} pageSize={pageSize} total={orders.length} onPageChange={setPage} label="My Vouchers" /></> : <EmptyState title="No orders yet." body="Vouchers you purchase together will appear here as one order." action={() => setLocation('/market')} actionLabel="Browse market" />}
  </main>;
}

function OrderVouchersPage({ userId, onBalanceChange }: { userId: string; onBalanceChange: (value: number) => void }) {
  const params = useParams<{ orderId: string }>();
  const [, setLocation] = useLocation();
  const [order, setOrder] = useState<VoucherOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setLoading(true);
    apiRequest<{ orders: VoucherOrder[] }>(`/api/users/${userId}/orders`, { method: 'GET' })
      .then((result) => {
        if (!active) return;
        const found = result.orders.find((entry) => entry.orderId === params.orderId);
        if (found) setOrder(found);
        else setError('That order could not be found.');
      })
      .catch((requestError) => { if (active) setError(requestError instanceof Error ? requestError.message : 'Order could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [params.orderId, userId]);
  const validate = async (ids: string[]) => {
    if (!order) return;
    const pendingIds = ids.filter((id) => {
      const voucher = order.vouchers.find((entry) => entry.checkId === id);
      return voucher && !voucher.validationStatus;
    });
    if (!pendingIds.length) {
      setMessage('These Vouchers have already been checked.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const result = await apiRequest<{ results: ValidationResult[]; walletBalance: number }>('/api/validate-vouchers', { method: 'POST', body: JSON.stringify({ userId, voucherIds: pendingIds }) });
      const resultById = Object.fromEntries(result.results.map((entry) => [entry.voucherId, entry]));
      setOrder((current) => current ? {
        ...current,
        vouchers: current.vouchers.map((voucher) => {
          const checkedVoucher = resultById[voucher.checkId];
          return checkedVoucher
            ? { ...voucher, validationStatus: checkedVoucher.status, validationRefunded: checkedVoucher.refunded, details: checkedVoucher.details }
            : voucher;
        }),
      } : current);
      onBalanceChange(result.walletBalance);
      setMessage(result.results.some((entry) => entry.refunded) ? 'Invalid refundable Vouchers were refunded to your wallet.' : 'Voucher checks completed. Token details are now revealed below.');
    } catch (requestError) {
      setMessage(requestError instanceof Error ? requestError.message : 'Voucher validation could not be completed.');
    } finally {
      setBusy(false);
    }
  };
  if (order) return <main className="mx-auto max-w-[980px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <button onClick={() => setLocation('/orders')} className="mb-8 flex items-center gap-2 text-xs font-bold text-muted-foreground hover:text-primary">← Back to My Vouchers</button>
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div><p className="eyebrow mb-3">order / {order.orderId.slice(0, 8)}</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">Purchased Vouchers.</h1><p className="mt-3 text-sm text-muted-foreground">{formatOrderDate(order.purchasedAt)} · {order.count} Voucher{order.count === 1 ? '' : 's'}</p></div>
      <div className="flex items-center gap-3"><button onClick={() => validate(order.vouchers.map((voucher) => voucher.checkId))} disabled={busy || order.vouchers.every((voucher) => voucher.validationStatus)} className="flex h-10 items-center gap-2 rounded-lg bg-primary px-3 text-xs font-extrabold text-primary-foreground hover:brightness-105 disabled:opacity-50"><ShieldCheck size={14} /> {busy ? 'Checking…' : 'Check All'}</button><p className="text-xl font-black text-primary">${order.total.toFixed(2)}</p></div>
    </div>
    {message && <p className={`mb-5 rounded-lg border p-3 text-xs ${message.includes('could not') || message.includes('already') ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-primary/30 bg-primary/10 text-primary'}`}>{message}</p>}
    <div className="space-y-3">{order.vouchers.map((voucher) => {
      const checked = Boolean(voucher.validationStatus);
      const details = voucher.details;
      return <article key={voucher.checkId} className="rounded-xl border border-border bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0"><h2 className="mono text-base font-black tracking-wide text-amber-400">{voucher.voucherNumber}</h2><p className="mt-2 truncate text-xs text-muted-foreground">{formatDateOnly(voucher.date)} · {voucher.city || '—'} · {voucherCountryLabel(voucher.countryPrefix, voucher.countryName)}</p></div>
          <div className="flex items-center gap-3"><span className={`rounded-md border px-2 py-1 text-[.58rem] font-black uppercase ${checked ? 'border-primary/20 bg-primary/[.06] text-primary' : 'border-border text-muted-foreground'}`}>{voucher.validationStatus ?? 'Not checked'}</span><p className="text-sm font-black">${voucher.price.toFixed(2)}</p></div>
        </div>
        <div className="mt-4 grid gap-3 border-t border-border/70 pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <OrderDetailLine label="BIN" value={voucher.binPrefix ? `BIN ${voucher.binPrefix}` : '—'} />
          <OrderDetailLine label="Date" value={formatDateOnly(voucher.date)} />
          <OrderDetailLine label="City" value={voucher.city || '—'} />
          <OrderDetailLine label="Country" value={voucherCountryLabel(voucher.countryPrefix, voucher.countryName)} />
        </div>
        {checked && details && <>
          <div className="mt-4 grid gap-3 border-t border-border/70 pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <OrderDetailLine label="Full token" value={details.token} />
            <OrderDetailLine label="Date" value={details.voucherDate || '—'} />
            <OrderDetailLine label="PIN" value={details.pin || '—'} />
            <OrderDetailLine label="Holder name" value={details.holderName || '—'} />
            <OrderDetailLine label="Address" value={details.address || '—'} />
            <OrderDetailLine label="City" value={details.city || '—'} />
            <OrderDetailLine label="State / region" value={details.stateRegion || '—'} />
            <OrderDetailLine label="Postal code" value={details.postalCode || '—'} />
            <OrderDetailLine label="Country" value={voucherCountryLabel(details.countryPrefix, details.countryName)} />
            <OrderDetailLine label="Email" value={details.email || '—'} />
            <OrderDetailLine label="Phone" value={details.phone || '—'} />
            <OrderDetailLine label="IP" value={details.ip || '—'} />
            <OrderDetailLine label="User agent" value={details.userAgent || '—'} />
            <OrderDetailLine label="Brand" value={details.brand || '—'} />
            <OrderDetailLine label="Refund eligible" value={details.refundAllowed ? 'Yes' : 'No'} />
          </div>
          {details.rawLine && (
            <div className="mt-4 rounded-lg border border-primary/25 bg-primary/[.05] p-3">
              <div className="mb-2 flex items-center justify-between gap-3">
                <p className="text-[.62rem] font-bold uppercase tracking-[.12em] text-muted-foreground">Seller original line</p>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(details.rawLine || '');
                  }}
                  className="flex items-center gap-1.5 rounded-md border border-primary/30 px-2.5 py-1 text-[.62rem] font-extrabold text-primary hover:bg-primary/10"
                >
                  Copy
                </button>
              </div>
              <p className="mono break-all text-xs leading-5 text-foreground">{details.rawLine}</p>
            </div>
          )}
        </>}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-4"><p className="text-xs text-muted-foreground">{voucher.validationRefunded ? 'Invalid refundable Voucher refunded to your wallet.' : checked ? 'Full voucher details revealed after your check.' : 'Full voucher details stay protected until you check this purchased Voucher.'}</p><button onClick={() => validate([voucher.checkId])} disabled={busy || checked} className="flex items-center gap-2 rounded-md border border-primary/30 px-3 py-2 text-xs font-extrabold text-primary hover:bg-primary/10 disabled:opacity-50"><ShieldCheck size={14} /> {checked ? 'Already checked' : 'Check Voucher'}</button></div>
      </article>;
    })}</div>
  </main>;
  return <main className="mx-auto max-w-[980px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <button onClick={() => setLocation('/orders')} className="mb-8 flex items-center gap-2 text-xs font-bold text-muted-foreground hover:text-primary">← Back to My Vouchers</button>
    {loading
      ? <div className="rounded-xl border border-border bg-surface p-6 text-sm text-muted-foreground">Loading Vouchers…</div>
      : <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-6 text-sm text-destructive">{error || 'That order could not be found.'}</div>}
  </main>;
}

function OrderDetailLine({ label, value }: { label: string; value: string }) {
  return <div><p className="mono text-[.55rem] uppercase tracking-[.1em] text-muted-foreground">{label}</p><p className="mt-1 truncate text-xs font-bold">{value}</p></div>;
}

function DepositPage({ userId, balance, onBalanceChange }: { userId: string; balance: number; onBalanceChange: (walletBalance: number) => void }) {
  type DepositAsset = 'BTC' | 'USDT' | 'ETH' | 'LTC' | 'SOL';
  type DepositNetwork = 'BITCOIN' | 'BEP20' | 'TRC20' | 'ERC20' | 'ETHEREUM' | 'LITECOIN' | 'SOLANA';
  const assetForNetwork: Record<DepositNetwork, DepositAsset> = {
    BITCOIN: 'BTC',
    BEP20: 'USDT',
    TRC20: 'USDT',
    ERC20: 'USDT',
    ETHEREUM: 'ETH',
    LITECOIN: 'LTC',
    SOLANA: 'SOL',
  };
  const decimalsForNetwork: Record<DepositNetwork, number> = {
    BITCOIN: 8,
    BEP20: 18,
    TRC20: 6,
    ERC20: 6,
    ETHEREUM: 18,
    LITECOIN: 8,
    SOLANA: 9,
  };
  const [network, setNetwork] = useState<DepositNetwork>('TRC20');
  const [transactionInput, setTransactionInput] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [balanceRefreshError, setBalanceRefreshError] = useState('');
  const [history, setHistory] = useState<DepositRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [confirmationError, setConfirmationError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [transactionId, setTransactionId] = useState('');
  const [confirmation, setConfirmation] = useState<{
    status: 'PENDING' | 'CREDITED';
    amount: string | null;
    asset: DepositAsset | null;
    network: DepositNetwork | null;
    creditedUsd: number | null;
    walletBalance: number;
    message: string | null;
  } | null>(null);
  const [isPolling, setIsPolling] = useState(false);
  const pollingRef = useRef(false);
  const historyPageSize = 8;
  const depositDetailsQuery = useGetWalletDepositDetails({
    query: {
      queryKey: [...getGetWalletDepositDetailsQueryKey(), userId],
      enabled: Boolean(userId),
      refetchOnMount: 'always',
      retry: false,
    },
    request: { cache: 'no-store' },
  });
  const confirmDeposit = useConfirmCryptoDeposit();
  const details = depositDetailsQuery.data;
  const selectedOption = details?.assets.find((option) => option.network === network);
  const asset = selectedOption?.asset ?? assetForNetwork[network];
  const receiveAddress = selectedOption?.address ?? null;
  const selectedNetworkLabel = selectedOption?.networkLabel ?? network;
  const transactionIdLabel = network === 'SOLANA'
    ? 'Solana transaction signature'
    : '64-character hexadecimal transaction ID';

  const loadHistory = useCallback(async (showLoading = true) => {
    if (showLoading) setHistoryLoading(true);
    try {
      const result = await apiRequest<{ deposits: DepositRecord[] }>(`/api/users/${userId}/deposits`, { method: 'GET', cache: 'no-store' });
      setHistory(result.deposits);
      setHistoryError('');
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Deposit history could not be loaded.');
    } finally {
      if (showLoading) setHistoryLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    let active = true;
    const sync = async (showLoading: boolean) => {
      try {
        const memberState = await loadMemberState(userId);
        if (active) {
          onBalanceChange(memberState.walletBalance);
          setBalanceRefreshError('');
        }
      } catch (error) {
        if (active) setBalanceRefreshError(error instanceof Error ? error.message : 'Wallet balance could not be refreshed.');
      }
      if (active) await loadHistory(showLoading);
    };
    void sync(true);
    const interval = window.setInterval(() => { void sync(false); }, 45_000);
    return () => {
      active = false;
      window.clearInterval(interval);
      pollingRef.current = false;
    };
  }, [loadHistory, onBalanceChange, userId]);

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyMessage(`${label} copied.`);
    } catch {
      setCopyMessage('Copy is unavailable here. Select the address to copy it.');
    }
  };

  const displayConfirmation = (result: Awaited<ReturnType<typeof confirmDeposit.mutateAsync>>) => {
    setConfirmation({
      status: result.status,
      amount: result.amount,
      asset: result.asset,
      network: result.network,
      creditedUsd: result.creditedUsd,
      walletBalance: result.walletBalance,
      message: result.message,
    });
  };

  const refreshAfterCredit = async (walletBalance: number) => {
    onBalanceChange(walletBalance);
    setBalanceRefreshError('');
    await loadHistory();
  };

  const pollWhilePending = async (
    txId: string,
    amount: string,
    selectedAsset: DepositAsset,
    selectedNetwork: DepositNetwork,
  ) => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    setIsPolling(true);
    setConfirmationError('');
    try {
      while (pollingRef.current) {
        await new Promise((resolve) => window.setTimeout(resolve, 4_000));
        if (!pollingRef.current) break;
        try {
          const result = await confirmDeposit.mutateAsync({
            data: { transactionId: txId, asset: selectedAsset, network: selectedNetwork, amount },
          });
          setConfirmationError('');
          displayConfirmation(result);
          if (result.status === 'CREDITED') {
            pollingRef.current = false;
            await refreshAfterCredit(result.walletBalance);
            break;
          }
        } catch (error) {
          setConfirmationError(error instanceof Error ? error.message : 'Confirmation is temporarily unavailable. Retrying automatically.');
        }
      }
    } finally {
      pollingRef.current = false;
      setIsPolling(false);
    }
  };

  const confirmTransaction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const txId = transactionInput.trim();
    const amount = depositAmount.trim();
    const validTxId = network === 'SOLANA'
      ? txId.length >= 80 && txId.length <= 90 && /^[1-9A-HJ-NP-Za-km-z]+$/.test(txId)
      : /^[A-Fa-f0-9]{64}$/.test(txId);
    if (!validTxId) {
      setConfirmationError(`Enter a valid ${transactionIdLabel.toLowerCase()}.`);
      return;
    }
    const decimals = decimalsForNetwork[network];
    const validAmount = new RegExp(`^\\d+(?:\\.\\d{1,${decimals}})?$`).test(amount) && Number(amount) > 0;
    if (!validAmount) {
      setConfirmationError(`Enter a positive transfer amount with up to ${decimals} decimal places.`);
      return;
    }
    if (asset === 'USDT' && Number(amount) < 15) {
      setConfirmationError('The minimum USDT deposit is 15 USDT.');
      return;
    }
    if (pollingRef.current || isSubmitting) return;
    setConfirmationError('');
    setConfirmation(null);
    setTransactionId(txId);
    setIsSubmitting(true);
    try {
      const result = await confirmDeposit.mutateAsync({
        data: { transactionId: txId, asset, network, amount },
      });
      displayConfirmation(result);
      if (result.status === 'CREDITED') {
        await refreshAfterCredit(result.walletBalance);
      } else {
        void pollWhilePending(txId, amount, asset, network);
      }
    } catch (error) {
      setConfirmationError(error instanceof Error ? error.message : 'This transaction could not be confirmed. Check the ID and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const visibleHistory = history.slice((historyPage - 1) * historyPageSize, historyPage * historyPageSize);
  const addressReady = Boolean(receiveAddress);
  const isBusy = isSubmitting || isPolling;

  return <main className="mx-auto max-w-[980px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <header className="mb-8 flex flex-wrap items-end justify-between gap-5">
      <div><p className="eyebrow mb-3">cardmarket / wallet</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">Add funds.</h1><p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">Deposit Bitcoin, USDT, Ethereum, Litecoin, or Solana. Submit the transaction ID and CardMarket will verify it on the selected chain.</p></div>
      <div className="rounded-xl border border-primary/25 bg-primary/[.07] px-4 py-3"><p className="eyebrow text-[.55rem]">available balance</p><p className="mono mt-1 text-xl font-extrabold text-primary" data-testid="text-wallet-balance">${balance.toFixed(2)}</p></div>
    </header>

    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(270px,.75fr)]">
      <section className="rounded-2xl border border-border bg-surface p-5 sm:p-7">
        <div className="mb-6 flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary"><WalletCards size={19} /></div>
          <div><p className="eyebrow mb-1">external wallet transfer</p><h2 className="text-lg font-extrabold">Deposit to CardMarket</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">Select the exact asset and network, send to the displayed Bitget receiving address, then submit the transaction ID.</p></div>
        </div>

        <fieldset>
          <legend className="mb-3 text-xs font-semibold text-muted-foreground">Choose asset and network</legend>
          {depositDetailsQuery.isLoading
            ? <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Loading supported deposit networks">{Array.from({ length: 6 }, (_, index) => <div key={index} className="h-[66px] animate-pulse rounded-xl bg-secondary" />)}</div>
            : <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {(details?.assets ?? []).map((option) => (
                <button
                  key={option.network}
                  type="button"
                  onClick={() => {
                    setNetwork(option.network);
                    setTransactionInput('');
                    setDepositAmount('');
                    setConfirmation(null);
                    setConfirmationError('');
                    setCopyMessage('');
                  }}
                  disabled={isBusy}
                  aria-pressed={network === option.network}
                  className={`min-w-0 rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${network === option.network ? 'border-primary bg-primary/10 ring-1 ring-primary/30' : 'border-border bg-background/50 hover:border-primary/40'}`}
                >
                  <span className="block text-sm font-extrabold">{option.asset}</span>
                  <span className="mt-1 block truncate text-[.58rem] text-muted-foreground">{option.networkLabel}</span>
                  {network === option.network && <Check size={13} className="mt-2 text-primary" />}
                </button>
              ))}
            </div>}
        </fieldset>

        <div className="mt-5 rounded-xl border border-primary/20 bg-primary/[.055] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="eyebrow mb-1">destination / cardmarket</p><h3 className="text-sm font-extrabold">{selectedNetworkLabel} receiving address</h3></div><span className="rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-[.6rem] font-bold text-primary">{asset} · {selectedNetworkLabel}</span></div>
          {depositDetailsQuery.isLoading
            ? <div className="mt-4 h-[46px] animate-pulse rounded-lg bg-secondary" aria-label="Loading CardMarket receiving address" />
            : depositDetailsQuery.isError
              ? <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"><p>{depositDetailsQuery.error instanceof Error ? depositDetailsQuery.error.message : 'CardMarket receiving details could not be loaded.'}</p><button type="button" onClick={() => void depositDetailsQuery.refetch()} data-testid="button-retry-deposit-details" className="mt-2 font-bold underline">Retry</button></div>
              : receiveAddress
                ? <div className="mt-4 flex items-stretch gap-2"><input aria-label={`CardMarket ${selectedNetworkLabel} receiving address`} readOnly value={receiveAddress} onFocus={(event) => event.currentTarget.select()} data-testid="input-cardmarket-receive-address" className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-3 font-mono text-[.68rem] text-foreground outline-none focus:border-primary" /><button type="button" onClick={() => void copyText(receiveAddress, 'CardMarket receiving address')} data-testid="button-copy-receive-address" className="flex shrink-0 items-center gap-2 rounded-lg border border-primary/30 px-3 text-xs font-bold text-primary hover:bg-primary/10"><Copy size={14} /><span className="hidden sm:inline">Copy</span></button></div>
                : <div className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs leading-5 text-destructive"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>Deposit addresses could not be loaded. Do not send funds until the correct address is displayed.</span></div>}
          {copyMessage && <p className="mt-2 text-xs text-primary" role="status">{copyMessage}</p>}
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-accent/20 bg-background/70 p-3 text-xs leading-5 text-muted-foreground"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-accent" /><p><strong className="text-foreground">Verify the address and network in your own wallet.</strong> Send only {asset} on {selectedNetworkLabel} to the address above. Transfers sent on another network may be unrecoverable.</p></div>
          <button type="button" onClick={() => void depositDetailsQuery.refetch()} disabled={depositDetailsQuery.isFetching} data-testid="button-refresh-receiving-address" className="mt-3 flex items-center gap-2 text-xs font-bold text-muted-foreground hover:text-primary disabled:opacity-50"><RefreshCw size={13} className={depositDetailsQuery.isFetching ? 'animate-spin' : ''} />{depositDetailsQuery.isFetching ? 'Refreshing details…' : 'Refresh destination details'}</button>
        </div>

        <form onSubmit={(event) => void confirmTransaction(event)} className="mt-5 border-t border-border pt-5">
          <label htmlFor="deposit-amount" className="mb-2 block text-xs font-bold text-muted-foreground">Amount sent <span className="font-normal">· {asset}</span></label>
          <input id="deposit-amount" type="text" inputMode="decimal" autoComplete="off" required value={depositAmount} disabled={isBusy} onChange={(event) => setDepositAmount(event.target.value)} placeholder={asset === 'USDT' ? 'Minimum 15 USDT' : `Enter the exact ${asset} amount`} data-testid="input-deposit-amount" className="h-11 w-full rounded-lg border border-input bg-background px-3 font-mono text-xs outline-none transition placeholder:font-sans placeholder:text-muted-foreground/55 focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-50" />
          <p className="mt-2 text-[.65rem] leading-5 text-muted-foreground">{asset === 'USDT' ? 'Minimum deposit: 15 USDT. Enter the exact amount sent.' : 'Minimum deposit: $15 USD equivalent. Enter the exact amount sent.'}</p>
          <label htmlFor="deposit-transaction-id" className="mb-2 mt-4 block text-xs font-bold text-muted-foreground">Transaction ID <span className="font-normal">· {network === 'SOLANA' ? 'Solana signature' : '64 hexadecimal characters'}</span></label>
          <div className="flex flex-col gap-2 sm:flex-row"><input id="deposit-transaction-id" type="text" inputMode="text" autoComplete="off" spellCheck={false} maxLength={90} required disabled={isBusy} value={transactionInput} onChange={(event) => setTransactionInput(event.target.value)} placeholder={network === 'SOLANA' ? 'Paste the Solana transaction signature' : `Paste the ${selectedNetworkLabel} transaction ID`} data-testid="input-deposit-transaction-id" className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 font-mono text-xs outline-none transition placeholder:font-sans placeholder:text-muted-foreground/55 focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-50" /><button type="submit" disabled={isBusy || !addressReady} data-testid="button-confirm-deposit" className="flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-extrabold text-primary-foreground transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45">{isSubmitting ? <LoaderCircle size={14} className="animate-spin" /> : <Check size={14} />}{isSubmitting ? 'Checking transaction…' : 'Confirm deposit'}</button></div>
          <p className="mt-2 text-[.65rem] leading-5 text-muted-foreground">Submit the exact amount and transaction ID. Each transaction can be credited only once.</p>
        </form>

        {confirmationError && <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs leading-5 text-destructive" role="alert" data-testid="status-confirmation-error">{confirmationError}</div>}
        {transactionId && confirmation && <div className={`mt-5 rounded-xl border p-4 ${confirmation.status === 'CREDITED' ? 'border-primary/30 bg-primary/[.07]' : 'border-accent/30 bg-accent/[.06]'}`} data-testid="status-crypto-deposit">
          <div className="flex items-start gap-3">{confirmation.status === 'CREDITED' ? <CircleCheck size={19} className="mt-0.5 shrink-0 text-primary" /> : <LoaderCircle size={18} className={`mt-0.5 shrink-0 text-accent ${isPolling ? 'animate-spin' : ''}`} />}<div className="min-w-0 flex-1"><p className="text-sm font-extrabold">{confirmation.status === 'CREDITED' ? 'Transaction confirmed' : 'Transaction pending'}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{confirmation.status === 'CREDITED' ? `${confirmation.message ?? 'Transfer confirmed.'} Credited value: $${(confirmation.creditedUsd ?? 0).toFixed(2)} · current balance: $${confirmation.walletBalance.toFixed(2)}.` : confirmation.message ?? `CardMarket is checking the transaction on ${selectedNetworkLabel}.`}</p><p className="mono mt-2 break-all text-[.58rem] text-muted-foreground">Transaction ID: {transactionId}</p></div></div>
          {confirmation.status === 'PENDING' && <p className="mt-3 pl-8 text-[.65rem] text-muted-foreground">{isPolling ? 'Checking again automatically while this transaction is pending.' : 'Waiting for the next confirmation check.'}</p>}
        </div>}
      </section>

      <aside className="space-y-5">
        <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
          <p className="eyebrow mb-3">before you send</p><h2 className="text-lg font-extrabold">Keep the route exact.</h2>
          <ol className="mt-5 space-y-4">
            <li className="flex gap-3"><span className="mono flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/30 text-[.62rem] font-bold text-primary">01</span><p className="text-xs leading-5 text-muted-foreground">Choose the asset and network, then copy its receiving address.</p></li>
            <li className="flex gap-3"><span className="mono flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/30 text-[.62rem] font-bold text-primary">02</span><p className="text-xs leading-5 text-muted-foreground">Send only the selected asset on the exact network shown next to the address.</p></li>
            <li className="flex gap-3"><span className="mono flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/30 text-[.62rem] font-bold text-primary">03</span><p className="text-xs leading-5 text-muted-foreground">Paste the transaction ID or Solana signature. CardMarket checks the selected chain and credits your USD balance after confirmation.</p></li>
          </ol>
          <div className="mt-5 flex items-start gap-2 border-t border-border pt-4 text-[.65rem] leading-5 text-muted-foreground"><AlertTriangle size={14} className="mt-0.5 shrink-0 text-accent" /><p>Transfers sent on the wrong network may be unrecoverable. Check both the asset and network before sending.</p></div>
        </section>
        <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6"><div className="flex items-center gap-2"><ShieldCheck size={16} className="text-primary" /><h2 className="text-sm font-extrabold">What happens next</h2></div><p className="mt-3 text-xs leading-5 text-muted-foreground">CardMarket polls while the transaction is pending. Once the selected chain confirms it, your USD balance and deposit history update here.</p><div className="mt-4 flex items-center gap-2 border-t border-border pt-3 text-[.62rem] font-bold text-muted-foreground"><span className="h-1.5 w-1.5 rounded-full bg-primary" /> Bitcoin · BNB Smart Chain · TRON · Ethereum · Litecoin · Solana</div></section>
      </aside>
    </div>

    {balanceRefreshError && <p className="mt-5 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive" role="status">Your wallet balance could not be refreshed. {balanceRefreshError}</p>}

    <section className="mt-7 rounded-2xl border border-border bg-surface p-5 sm:p-7">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><p className="eyebrow mb-2">wallet ledger</p><h2 className="text-xl font-extrabold">Deposit history.</h2></div><span className="text-xs text-muted-foreground">{history.length} record{history.length === 1 ? '' : 's'}</span></div>
      {historyError && <p className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{historyError}</p>}
      {historyLoading ? <div className="space-y-2" aria-label="Loading deposit history"><div className="h-[68px] animate-pulse rounded-lg bg-secondary" /><div className="h-[68px] animate-pulse rounded-lg bg-secondary/70" /></div> : history.length ? <><div className="space-y-2">{visibleHistory.map((deposit) => <article key={deposit.id} className="grid gap-3 rounded-lg border border-border bg-background/45 p-3 sm:grid-cols-[1fr_auto_auto] sm:items-center"><div><p className="text-sm font-extrabold">{deposit.cryptoCurrency}</p><p className="mt-1 text-xs text-muted-foreground">{formatOrderDate(deposit.createdAt)}</p></div><div><p className="mono text-xs font-bold">${deposit.grossAmount.toFixed(2)}</p><p className="text-[.6rem] text-muted-foreground">input · ${deposit.processingFee.toFixed(2)} fee</p></div><div className="text-left sm:text-right"><p className="text-sm font-black text-primary">+${deposit.creditedAmount.toFixed(2)}</p><p className="text-[.6rem] text-muted-foreground">wallet credit</p></div></article>)}</div><PageControls page={historyPage} pageSize={historyPageSize} total={history.length} onPageChange={setHistoryPage} label="Deposit history" /></> : <div className="rounded-xl border border-dashed border-border bg-background/35 px-5 py-8 text-center"><WalletCards size={21} className="mx-auto text-muted-foreground" /><p className="mt-3 text-sm font-bold">No deposits yet</p><p className="mt-1 text-xs text-muted-foreground">Completed transfers will appear here after CardMarket credits them.</p></div>}
    </section>
  </main>;
}

export function LegacyTronDepositPage({ userId, balance, onBalanceChange }: { userId: string; balance: number; onBalanceChange: (walletBalance: number) => void }) {
  const [asset, setAsset] = useState<'TRX' | 'USDT'>('USDT');
  const [transactionInput, setTransactionInput] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [balanceRefreshError, setBalanceRefreshError] = useState('');
  const [history, setHistory] = useState<DepositRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [confirmationError, setConfirmationError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [transactionId, setTransactionId] = useState('');
  const [confirmation, setConfirmation] = useState<{
    status: 'PENDING' | 'CREDITED';
    amount: string | null;
    asset: 'TRX' | 'USDT' | null;
    creditedUsd: number | null;
    walletBalance: number;
    message: string | null;
  } | null>(null);
  const [isPolling, setIsPolling] = useState(false);
  const pollingRef = useRef(false);
  const historyPageSize = 8;
  const depositDetailsQuery = useGetWalletDepositDetails({
    query: {
      queryKey: [...getGetWalletDepositDetailsQueryKey(), userId],
      enabled: Boolean(userId),
      refetchOnMount: 'always',
      retry: false,
    },
    request: { cache: 'no-store' },
  });
  const confirmDeposit = useConfirmTronDeposit();
  const details = depositDetailsQuery.data;
  const receiveAddress = details?.receiveAddress ?? null;

  const loadHistory = useCallback(async (showLoading = true) => {
    if (showLoading) setHistoryLoading(true);
    try {
      const result = await apiRequest<{ deposits: DepositRecord[] }>(`/api/users/${userId}/deposits`, { method: 'GET', cache: 'no-store' });
      setHistory(result.deposits);
      setHistoryError('');
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Deposit history could not be loaded.');
    } finally {
      if (showLoading) setHistoryLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    let active = true;
    const sync = async (showLoading: boolean) => {
      try {
        const memberState = await loadMemberState(userId);
        if (active) {
          onBalanceChange(memberState.walletBalance);
          setBalanceRefreshError('');
        }
      } catch (error) {
        if (active) setBalanceRefreshError(error instanceof Error ? error.message : 'Wallet balance could not be refreshed.');
      }
      if (active) await loadHistory(showLoading);
    };
    void sync(true);
    const interval = window.setInterval(() => { void sync(false); }, 45_000);
    return () => {
      active = false;
      window.clearInterval(interval);
      pollingRef.current = false;
    };
  }, [loadHistory, onBalanceChange, userId]);

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyMessage(`${label} copied.`);
    } catch {
      setCopyMessage('Copy is unavailable here. Select the address to copy it.');
    }
  };

  const displayConfirmation = (result: Awaited<ReturnType<typeof confirmDeposit.mutateAsync>>) => {
    setConfirmation({
      status: result.status,
      amount: result.amount,
      asset: result.asset,
      creditedUsd: result.creditedUsd,
      walletBalance: result.walletBalance,
      message: result.message,
    });
  };

  const refreshAfterCredit = async (walletBalance: number) => {
    onBalanceChange(walletBalance);
    setBalanceRefreshError('');
    await loadHistory();
  };

  const pollWhilePending = async (txId: string, amount: string, selectedAsset: 'TRX' | 'USDT') => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    setIsPolling(true);
    setConfirmationError('');
    try {
      while (pollingRef.current) {
        await new Promise((resolve) => window.setTimeout(resolve, 4_000));
        if (!pollingRef.current) break;
        try {
          const result = await confirmDeposit.mutateAsync({ data: { transactionId: txId, asset: selectedAsset, amount } });
          setConfirmationError('');
          displayConfirmation(result);
          if (result.status === 'CREDITED') {
            pollingRef.current = false;
            await refreshAfterCredit(result.walletBalance);
            break;
          }
        } catch (error) {
          setConfirmationError(error instanceof Error ? error.message : 'Confirmation is temporarily unavailable. Retrying automatically.');
        }
      }
    } finally {
      pollingRef.current = false;
      setIsPolling(false);
    }
  };

  const confirmTransaction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const txId = transactionInput.trim();
    const amount = depositAmount.trim();
    if (!/^[A-Fa-f0-9]{64}$/.test(txId)) {
      setConfirmationError('Enter a valid TRON transaction ID containing exactly 64 hexadecimal characters.');
      return;
    }
    if (!/^\d+(?:\.\d{1,6})?$/.test(amount) || Number(amount) <= 0) {
      setConfirmationError('Enter a valid transfer amount with up to 6 decimal places.');
      return;
    }
    if (asset === 'USDT' && Number(amount) < 15) {
      setConfirmationError('The minimum USDT deposit is 15 USDT.');
      return;
    }
    if (pollingRef.current || isSubmitting) return;
    setConfirmationError('');
    setConfirmation(null);
    setTransactionId(txId);
    setIsSubmitting(true);
    try {
      const result = await confirmDeposit.mutateAsync({ data: { transactionId: txId, asset, amount } });
      displayConfirmation(result);
      if (result.status === 'CREDITED') {
        await refreshAfterCredit(result.walletBalance);
      } else {
        void pollWhilePending(txId, amount, asset);
      }
    } catch (error) {
      setConfirmationError(error instanceof Error ? error.message : 'This transaction could not be confirmed. Check the ID and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const visibleHistory = history.slice((historyPage - 1) * historyPageSize, historyPage * historyPageSize);
  const addressReady = Boolean(receiveAddress);
  const networkLabel = asset === 'USDT' ? 'TRON mainnet · TRC20' : 'TRON mainnet';

  return <main className="mx-auto max-w-[980px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <header className="mb-8 flex flex-wrap items-end justify-between gap-5">
      <div><p className="eyebrow mb-3">cardmarket / wallet</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">Add funds.</h1><p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">Move TRX or USDT from any external TRON wallet into your CardMarket USD balance.</p></div>
      <div className="rounded-xl border border-primary/25 bg-primary/[.07] px-4 py-3"><p className="eyebrow text-[.55rem]">available balance</p><p className="mono mt-1 text-xl font-extrabold text-primary" data-testid="text-wallet-balance">${balance.toFixed(2)}</p></div>
    </header>

    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(270px,.75fr)]">
      <section className="rounded-2xl border border-border bg-surface p-5 sm:p-7">
        <div className="mb-6 flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary"><WalletCards size={19} /></div>
          <div><p className="eyebrow mb-1">external wallet transfer</p><h2 className="text-lg font-extrabold">Deposit to CardMarket</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">Send from any TRON-compatible wallet to CardMarket’s shared receiving address, then submit the transaction ID.</p></div>
        </div>

        <fieldset>
          <legend className="mb-3 text-xs font-semibold text-muted-foreground">Choose a supported asset</legend>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setAsset('USDT')} disabled={isSubmitting || isPolling} aria-pressed={asset === 'USDT'} data-testid="button-select-usdt" className={`flex items-center gap-3 rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${asset === 'USDT' ? 'border-primary bg-primary/10 ring-1 ring-primary/30' : 'border-border bg-background/50 hover:border-primary/40'}`}><span className="flex h-9 w-9 items-center justify-center rounded-full border border-emerald-300/20 bg-emerald-400/10 text-sm font-black text-emerald-300">₮</span><span className="min-w-0 flex-1"><span className="block text-sm font-extrabold">USDT</span><span className="mono block text-[.58rem] text-muted-foreground">TRC20</span></span>{asset === 'USDT' && <Check size={15} className="text-primary" />}</button>
            <button type="button" onClick={() => setAsset('TRX')} disabled={isSubmitting || isPolling} aria-pressed={asset === 'TRX'} data-testid="button-select-trx" className={`flex items-center gap-3 rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${asset === 'TRX' ? 'border-primary bg-primary/10 ring-1 ring-primary/30' : 'border-border bg-background/50 hover:border-primary/40'}`}><span className="flex h-9 w-9 items-center justify-center rounded-full border border-rose-300/20 bg-rose-400/10 text-xs font-black text-rose-300">TRX</span><span className="min-w-0 flex-1"><span className="block text-sm font-extrabold">TRX</span><span className="mono block text-[.58rem] text-muted-foreground">TRON</span></span>{asset === 'TRX' && <Check size={15} className="text-primary" />}</button>
          </div>
        </fieldset>

        <div className="mt-5 rounded-xl border border-primary/20 bg-primary/[.055] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="eyebrow mb-1">destination / cardmarket</p><h3 className="text-sm font-extrabold">TRON mainnet receiving address</h3></div><span className="rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-[.6rem] font-bold text-primary">{networkLabel}</span></div>
          {depositDetailsQuery.isLoading
            ? <div className="mt-4 h-[46px] animate-pulse rounded-lg bg-secondary" aria-label="Loading CardMarket receiving address" />
            : depositDetailsQuery.isError
              ? <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"><p>{depositDetailsQuery.error instanceof Error ? depositDetailsQuery.error.message : 'CardMarket receiving details could not be loaded.'}</p><button type="button" onClick={() => void depositDetailsQuery.refetch()} data-testid="button-retry-deposit-details" className="mt-2 font-bold underline">Retry</button></div>
              : receiveAddress
                ? <div className="mt-4 flex items-stretch gap-2"><input aria-label="CardMarket TRON receiving address" readOnly value={receiveAddress} onFocus={(event) => event.currentTarget.select()} data-testid="input-cardmarket-receive-address" className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-3 font-mono text-[.68rem] text-foreground outline-none focus:border-primary" /><button type="button" onClick={() => void copyText(receiveAddress, 'CardMarket receiving address')} data-testid="button-copy-receive-address" className="flex shrink-0 items-center gap-2 rounded-lg border border-primary/30 px-3 text-xs font-bold text-primary hover:bg-primary/10"><Copy size={14} /><span className="hidden sm:inline">Copy</span></button></div>
                : <div className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs leading-5 text-destructive"><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>The CardMarket receiving address is not available. Do not send funds until this address is displayed.</span></div>}
          {copyMessage && <p className="mt-2 text-xs text-primary" role="status">{copyMessage}</p>}
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-accent/20 bg-background/70 p-3 text-xs leading-5 text-muted-foreground"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-accent" /><p><strong className="text-foreground">Verify the address and network in your own wallet.</strong> Send only {asset} on {asset === 'USDT' ? 'TRC20' : 'TRON'} mainnet to the shared CardMarket address above. Afterward, paste the transaction ID below so CardMarket can verify and credit your USD balance.</p></div>
          <button type="button" onClick={() => void depositDetailsQuery.refetch()} disabled={depositDetailsQuery.isFetching} data-testid="button-refresh-receiving-address" className="mt-3 flex items-center gap-2 text-xs font-bold text-muted-foreground hover:text-primary disabled:opacity-50"><RefreshCw size={13} className={depositDetailsQuery.isFetching ? 'animate-spin' : ''} />{depositDetailsQuery.isFetching ? 'Refreshing details…' : 'Refresh destination details'}</button>
        </div>

        <form onSubmit={(event) => void confirmTransaction(event)} className="mt-5 border-t border-border pt-5">
          <label htmlFor="deposit-amount" className="mb-2 block text-xs font-bold text-muted-foreground">Amount sent <span className="font-normal">· {asset}</span></label>
          <input id="deposit-amount" type="number" inputMode="decimal" min={asset === 'USDT' ? '15' : '0.000001'} step="0.000001" required value={depositAmount} disabled={isSubmitting || isPolling} onChange={(event) => setDepositAmount(event.target.value)} placeholder={asset === 'USDT' ? 'Minimum 15 USDT' : 'Enter the exact TRX amount'} data-testid="input-deposit-amount" className="h-11 w-full rounded-lg border border-input bg-background px-3 font-mono text-xs outline-none transition placeholder:font-sans placeholder:text-muted-foreground/55 focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-50" />
          <p className="mt-2 text-[.65rem] leading-5 text-muted-foreground">{asset === 'USDT' ? 'Minimum deposit: 15 USDT. Enter the exact amount sent.' : 'Minimum deposit: $15 USD value. Enter the exact TRX amount sent.'}</p>
          <label htmlFor="deposit-transaction-id" className="mb-2 block text-xs font-bold text-muted-foreground">Transaction ID <span className="font-normal">· 64 hexadecimal characters</span></label>
          <div className="flex flex-col gap-2 sm:flex-row"><input id="deposit-transaction-id" type="text" inputMode="text" autoComplete="off" spellCheck={false} maxLength={64} required disabled={isSubmitting || isPolling} value={transactionInput} onChange={(event) => setTransactionInput(event.target.value)} placeholder="Paste the TRON transaction ID" data-testid="input-deposit-transaction-id" className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 font-mono text-xs outline-none transition placeholder:font-sans placeholder:text-muted-foreground/55 focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-50" /><button type="submit" disabled={isSubmitting || isPolling || !addressReady} data-testid="button-confirm-deposit" className="flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-extrabold text-primary-foreground transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45">{isSubmitting ? <LoaderCircle size={14} className="animate-spin" /> : <Check size={14} />}{isSubmitting ? 'Checking transaction…' : 'Confirm deposit'}</button></div>
          <p className="mt-2 text-[.65rem] leading-5 text-muted-foreground">Send the transfer from any external TRON wallet first. Enter the amount and transaction ID; each transaction can be credited only once across CardMarket.</p>
        </form>

        {confirmationError && <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs leading-5 text-destructive" role="alert" data-testid="status-confirmation-error">{confirmationError}</div>}
        {transactionId && confirmation && <div className={`mt-5 rounded-xl border p-4 ${confirmation.status === 'CREDITED' ? 'border-primary/30 bg-primary/[.07]' : 'border-accent/30 bg-accent/[.06]'}`} data-testid="status-tron-deposit">
          <div className="flex items-start gap-3">{confirmation.status === 'CREDITED' ? <CircleCheck size={19} className="mt-0.5 shrink-0 text-primary" /> : <LoaderCircle size={18} className={`mt-0.5 shrink-0 text-accent ${isPolling ? 'animate-spin' : ''}`} />}<div className="min-w-0 flex-1"><p className="text-sm font-extrabold">{confirmation.status === 'CREDITED' ? 'Transaction confirmed' : 'Transaction pending'}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{confirmation.status === 'CREDITED' ? `${confirmation.message ?? 'Transfer confirmed.'} Credited value: $${(confirmation.creditedUsd ?? 0).toFixed(2)} · current balance: $${confirmation.walletBalance.toFixed(2)}.` : confirmation.message ?? 'CardMarket is checking the transaction on TRON.'}</p><p className="mono mt-2 break-all text-[.58rem] text-muted-foreground">Transaction ID: {transactionId}</p></div></div>
          {confirmation.status === 'PENDING' && <p className="mt-3 pl-8 text-[.65rem] text-muted-foreground">{isPolling ? 'Checking again automatically while this transaction is pending.' : 'Waiting for the next confirmation check.'}</p>}
        </div>}
      </section>

      <aside className="space-y-5">
        <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
          <p className="eyebrow mb-3">before you send</p><h2 className="text-lg font-extrabold">Keep the route exact.</h2>
          <ol className="mt-5 space-y-4">
            <li className="flex gap-3"><span className="mono flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/30 text-[.62rem] font-bold text-primary">01</span><p className="text-xs leading-5 text-muted-foreground">Choose the asset and copy CardMarket’s shared receiving address.</p></li>
            <li className="flex gap-3"><span className="mono flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/30 text-[.62rem] font-bold text-primary">02</span><p className="text-xs leading-5 text-muted-foreground">From any external wallet, send <strong className="text-foreground">TRX on TRON mainnet</strong> or <strong className="text-foreground">USDT on TRC20</strong> to that address.</p></li>
            <li className="flex gap-3"><span className="mono flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/30 text-[.62rem] font-bold text-primary">03</span><p className="text-xs leading-5 text-muted-foreground">Paste the 64-character transaction ID here. CardMarket checks it and credits your USD balance when confirmed.</p></li>
          </ol>
          <div className="mt-5 flex items-start gap-2 border-t border-border pt-4 text-[.65rem] leading-5 text-muted-foreground"><AlertTriangle size={14} className="mt-0.5 shrink-0 text-accent" /><p>Never send assets on another network or to an address copied from elsewhere. Transfers on the wrong network may be unrecoverable.</p></div>
        </section>
        <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6"><div className="flex items-center gap-2"><ShieldCheck size={16} className="text-primary" /><h2 className="text-sm font-extrabold">What happens next</h2></div><p className="mt-3 text-xs leading-5 text-muted-foreground">CardMarket polls while the transaction is pending. Once credited, your USD balance and deposit history update here.</p><div className="mt-4 flex items-center gap-2 border-t border-border pt-3 text-[.62rem] font-bold text-muted-foreground"><span className="h-1.5 w-1.5 rounded-full bg-primary" /> TRON mainnet only</div></section>
      </aside>
    </div>

    {balanceRefreshError && <p className="mt-5 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive" role="status">Your wallet balance could not be refreshed. {balanceRefreshError}</p>}

    <section className="mt-7 rounded-2xl border border-border bg-surface p-5 sm:p-7">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><p className="eyebrow mb-2">wallet ledger</p><h2 className="text-xl font-extrabold">Deposit history.</h2></div><span className="text-xs text-muted-foreground">{history.length} record{history.length === 1 ? '' : 's'}</span></div>
      {historyError && <p className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{historyError}</p>}
      {historyLoading ? <div className="space-y-2" aria-label="Loading deposit history"><div className="h-[68px] animate-pulse rounded-lg bg-secondary" /><div className="h-[68px] animate-pulse rounded-lg bg-secondary/70" /></div> : history.length ? <><div className="space-y-2">{visibleHistory.map((deposit) => <article key={deposit.id} className="grid gap-3 rounded-lg border border-border bg-background/45 p-3 sm:grid-cols-[1fr_auto_auto] sm:items-center"><div><p className="text-sm font-extrabold">{deposit.cryptoCurrency}</p><p className="mt-1 text-xs text-muted-foreground">{formatOrderDate(deposit.createdAt)}</p></div><div><p className="mono text-xs font-bold">${deposit.grossAmount.toFixed(2)}</p><p className="text-[.6rem] text-muted-foreground">input · ${deposit.processingFee.toFixed(2)} fee</p></div><div className="text-left sm:text-right"><p className="text-sm font-black text-primary">+${deposit.creditedAmount.toFixed(2)}</p><p className="text-[.6rem] text-muted-foreground">wallet credit</p></div></article>)}</div><PageControls page={historyPage} pageSize={historyPageSize} total={history.length} onPageChange={setHistoryPage} label="Deposit history" /></> : <div className="rounded-xl border border-dashed border-border bg-background/35 px-5 py-8 text-center"><WalletCards size={21} className="mx-auto text-muted-foreground" /><p className="mt-3 text-sm font-bold">No deposits yet</p><p className="mt-1 text-xs text-muted-foreground">Completed transfers will appear here after CardMarket credits them.</p></div>}
    </section>
  </main>;
}

function LegacyVouchersPage({ userId, ownedIds, balance, onBalanceChange }: { userId: string; ownedIds: string[]; balance: number; onBalanceChange: (value: number) => void }) {
  const owned = catalogVouchers().filter((item) => ownedIds.includes(item.id));
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Record<string, ValidationResult>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const validate = async (ids: string[]) => { setBusy(true); setMessage(''); try { const result = await apiRequest<{ results: ValidationResult[]; walletBalance: number }>('/api/validate-vouchers', { method: 'POST', body: JSON.stringify({ userId, voucherIds: ids }) }); setResults((current) => ({ ...current, ...Object.fromEntries(result.results.map((entry) => [entry.voucherId, entry])) })); setRevealed((current) => new Set([...current, ...result.results.map((entry) => entry.voucherId)])); onBalanceChange(result.walletBalance); } catch (error) { setMessage(error instanceof Error ? error.message : 'Voucher validation could not be completed.'); } finally { setBusy(false); } };
  return <main className="mx-auto max-w-[1200px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11"><div className="mb-7 flex flex-wrap items-end justify-between gap-4"><div><p className="eyebrow mb-3">gameloft / inventory</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">My Vouchers.</h1><p className="mt-3 text-sm text-muted-foreground">Voucher numbers, country prefixes, and issuing institutions remain visible. All other token details stay masked until checked.</p></div><button onClick={() => validate(ownedIds)} disabled={busy || !owned.length} className="flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-extrabold text-primary-foreground hover:brightness-105 disabled:opacity-50"><ShieldCheck size={15} /> {busy ? 'Checking…' : 'Check All'}</button></div>{message && <p className="mb-5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{message}</p>}{owned.length ? <div className="grid gap-4 md:grid-cols-2">{owned.map((item) => { const meta = voucherMeta[item.id]; const result = results[item.id]; const isRevealed = revealed.has(item.id); return <article key={item.id} className="overflow-hidden rounded-2xl border border-border bg-surface p-5"><div className="flex items-start justify-between gap-4"><div><p className="eyebrow text-[.58rem]">{meta.countryPrefix} · {meta.issuingInstitution}</p><h2 className="mt-2 text-xl font-black tracking-wide text-amber-400">{meta.voucherNumber}</h2></div>{result && <span className={`rounded-full px-2.5 py-1 text-[.58rem] font-extrabold ${result.status === 'VALID' ? 'bg-primary/10 text-primary' : 'bg-destructive/10 text-destructive'}`}>{result.status}</span>}</div><div className="mt-5 grid gap-3 overflow-hidden rounded-xl border border-border bg-background/40 p-4"><InventoryLine label="Country prefix" value={meta.countryPrefix} visible /><InventoryLine label="Issuing institution" value={meta.issuingInstitution} visible /><div className={isRevealed ? '' : 'privacy-mask'}><InventoryLine label="Full token" value={isRevealed ? (result?.token ?? meta.token) : meta.token} /><InventoryLine label="City / region" value={`${meta.city} / ${meta.stateRegion}`} /><InventoryLine label="Postal code" value={meta.postalCode} /><InventoryLine label="Voucher level" value={meta.voucherLevel} /><InventoryLine label="Base batch" value={meta.baseBatchNumber} /><InventoryLine label="Refund eligible" value={meta.refundPolicy === 'REFUNDABLE' ? 'Yes' : 'No'} /></div></div><div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">{result?.refunded ? 'Invalid Voucher refunded to your wallet.' : isRevealed ? 'Token details unmasked after validation.' : 'Token details are protected.'}</p><button onClick={() => validate([item.id])} disabled={busy} className="flex items-center gap-2 rounded-lg border border-primary/30 px-3 py-2 text-xs font-extrabold text-primary hover:bg-primary/10 disabled:opacity-50"><ShieldCheck size={14} /> Check Voucher</button></div></article>; })}</div> : <EmptyState title="No Vouchers in your inventory yet." body="Purchase a Voucher from the market and it will appear here." action={() => window.history.back()} actionLabel="Return to market" />}</main>;
}

function VouchersPage({ userId, ownedIds, balance, initialResults, onBalanceChange, onValidationResults }: { userId: string; ownedIds: string[]; balance: number; initialResults: Record<string, ValidationResult>; onBalanceChange: (value: number) => void; onValidationResults: (value: Record<string, ValidationResult>) => void }) {
  const owned = ownedIds.map((id) => catalogVouchers().find((item) => item.id === id)).filter((item): item is VoucherListing => Boolean(item));
  const [revealed, setRevealed] = useState<Set<string>>(new Set(Object.keys(initialResults)));
  const [results, setResults] = useState<Record<string, ValidationResult>>(initialResults);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setResults(initialResults);
    setRevealed(new Set(Object.keys(initialResults)));
  }, [initialResults]);
  const pendingIds = ownedIds.filter((id) => !results[id]);
  const validate = async (ids: string[]) => {
    const idsToCheck = ids.filter((id) => !results[id]);
    if (!idsToCheck.length) {
      setMessage('These Vouchers have already been checked.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const result = await apiRequest<{ results: ValidationResult[]; walletBalance: number }>('/api/validate-vouchers', { method: 'POST', body: JSON.stringify({ userId, voucherIds: idsToCheck }) });
      const nextResults = { ...results, ...Object.fromEntries(result.results.map((entry) => [entry.voucherId, entry])) };
      setResults(nextResults);
      setRevealed((current) => new Set([...current, ...result.results.map((entry) => entry.voucherId)]));
      onValidationResults(nextResults);
      onBalanceChange(result.walletBalance);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Voucher validation could not be completed.');
    } finally {
      setBusy(false);
    }
  };
  return <VoucherInventoryRows owned={owned} results={results} busy={busy} pendingIds={pendingIds} message={message} balance={balance} onCheck={validate} />;
  return <main className="mx-auto max-w-[1200px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4"><div><p className="eyebrow mb-3">gameloft / inventory</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">My Vouchers.</h1><p className="mt-3 text-sm text-muted-foreground">Voucher numbers, country prefixes, and card issuers remain visible. All other token details stay masked until checked.</p><p className="mt-2 text-xs font-bold text-primary">Current wallet balance: ${balance.toFixed(2)}</p></div><button onClick={() => validate(pendingIds)} disabled={busy || !pendingIds.length} className="flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-extrabold text-primary-foreground hover:brightness-105 disabled:opacity-50"><ShieldCheck size={15} /> {busy ? 'Checking…' : pendingIds.length ? 'Check All' : 'All Checked'}</button></div>
    {message && <p className="mb-5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{message}</p>}{/*
    {owned.length ? <div className="grid gap-4 md:grid-cols-2">{owned.map((item) => { const meta = voucherMeta[item.id]; const result = results[item.id]; const isRevealed = revealed.has(item.id); return <article key={item.id} className="overflow-hidden rounded-2xl border border-border bg-surface p-5"><div className="flex items-start justify-between gap-4"><div><p className="eyebrow text-[.58rem]">{meta.countryPrefix} · {meta.issuingInstitution}</p><h2 className="mt-2 text-xl md:text-2xl font-black tracking-wide text-amber-400">{meta.voucherNumber}</h2></div>{result && <span className={`rounded-full px-2.5 py-1 text-[.58rem] font-extrabold ${result.status === 'VALID' ? 'bg-primary/10 text-primary' : 'bg-destructive/10 text-destructive'}`}>{result.status}</span>}</div><div className="mt-5 grid gap-3 overflow-hidden rounded-xl border border-border bg-background/40 p-4"><InventoryLine label="Country prefix" value={meta.countryPrefix} visible /><InventoryLine label="Issuing institution" value={meta.issuingInstitution} visible /><div className={isRevealed ? '' : 'privacy-mask'}><InventoryLine label="Full token" value={isRevealed ? (result?.token ?? meta.token) : meta.token} /><InventoryLine label="City / region" value={`${meta.city} / ${meta.stateRegion}`} /><InventoryLine label="Postal code" value={meta.postalCode} /><InventoryLine label="Voucher type" value={meta.voucherType} /><InventoryLine label="Voucher level" value={meta.voucherLevel} /><InventoryLine label="Base batch" value={meta.baseBatchNumber} /><InventoryLine label="Refund eligible" value={meta.refundPolicy === 'REFUNDABLE' ? 'Yes' : 'No' /></div></div><div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">{result?.refunded ? 'Invalid Voucher refunded to your wallet.' : isRevealed ? 'Token details unmasked after validation.' : 'Token details are protected.'}</p><button onClick={() => validate([item.id])} disabled={busy || Boolean(result)} className="flex items-center gap-2 rounded-lg border border-primary/30 px-3 py-2 text-xs font-extrabold text-primary hover:bg-primary/10 disabled:opacity-50"><ShieldCheck size={14} /> {result ? 'Already checked' : 'Check Voucher'}</button></div></article>; })}</div> : <EmptyState title="No Vouchers in your inventory yet." body="Purchase a Voucher from the market and it will appear here." action={() => window.history.back()} actionLabel="Return to market" />}
    */}{owned.length ? <div className="grid gap-4 md:grid-cols-2">{owned.map((item) => <article key={item.id} className="rounded-2xl border border-border bg-surface p-5"><div className="flex items-start justify-between gap-4"><div><p className="eyebrow text-[.58rem]">{voucherMeta[item.id].countryPrefix} · {voucherNetworks[item.id]}</p><h2 className="mt-2 text-xl font-black tracking-wide text-amber-400">{voucherMeta[item.id].voucherNumber}</h2></div>{results[item.id] && <span className="rounded-full bg-primary/10 px-2.5 py-1 text-[.58rem] font-extrabold text-primary">{results[item.id].status}</span>}</div><div className="mt-5 rounded-xl border border-border bg-background/40 p-4"><InventoryLine label="Country prefix" value={voucherMeta[item.id].countryPrefix} visible /><InventoryLine label="Card issuer" value={voucherNetworks[item.id]} visible /><div className={revealed.has(item.id) ? '' : 'privacy-mask'}><InventoryLine label="Full token" value={revealed.has(item.id) ? (results[item.id]?.token ?? voucherMeta[item.id].token) : voucherMeta[item.id].token} /><InventoryLine label="City / region" value={`${voucherMeta[item.id].city} / ${voucherMeta[item.id].stateRegion}`} /><InventoryLine label="Postal code" value={voucherMeta[item.id].postalCode} /><InventoryLine label="Voucher type" value={voucherMeta[item.id].voucherType} /><InventoryLine label="Voucher level" value={voucherMeta[item.id].voucherLevel} /><InventoryLine label="Base batch" value={voucherMeta[item.id].baseBatchNumber} /></div></div><div className="mt-4 flex items-center justify-between gap-3"><p className="text-xs text-muted-foreground">{results[item.id] ? 'Token details unmasked after validation.' : 'Token details are protected.'}</p><button onClick={() => validate([item.id])} disabled={busy || Boolean(results[item.id])} className="flex items-center gap-2 rounded-lg border border-primary/30 px-3 py-2 text-xs font-extrabold text-primary disabled:opacity-50"><ShieldCheck size={14} /> {results[item.id] ? 'Already checked' : 'Check Voucher'}</button></div></article>)}</div> : <EmptyState title="No Vouchers in your inventory yet." body="Purchase a Voucher from the market and it will appear here." action={() => window.history.back()} actionLabel="Return to market" />}
  </main>;
}

function LegacyVoucherInventoryRows({ owned, results, busy, pendingIds, message, balance, onCheck }: { owned: VoucherListing[]; results: Record<string, ValidationResult>; busy: boolean; pendingIds: string[]; message: string; balance: number; onCheck: (ids: string[]) => void }) {
  return <main className="inventory-page mx-auto max-w-[1280px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4"><div><p className="eyebrow mb-3">gameloft / inventory</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">My Vouchers.</h1><p className="mt-3 text-sm text-muted-foreground">Checked Voucher details stay revealed and available whenever you return.</p><p className="mt-2 text-xs font-bold text-primary">Current wallet balance: ${balance.toFixed(2)}</p></div><button onClick={() => onCheck(pendingIds)} disabled={busy || !pendingIds.length} className="flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-extrabold text-primary-foreground hover:brightness-105 disabled:opacity-50"><ShieldCheck size={15} /> {busy ? 'Checking…' : pendingIds.length ? 'Check All' : 'All Checked'}</button></div>
    {message && <p className="mb-5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{message}</p>}
    {owned.length ? <div className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="hidden border-b border-border bg-secondary/55 px-4 py-3 text-[.58rem] font-bold uppercase tracking-[.13em] text-muted-foreground md:grid md:grid-cols-[minmax(220px,1.6fr)_110px_minmax(120px,1fr)_120px_auto] md:items-center md:gap-4"><span>Voucher</span><span>Type</span><span>Level</span><span>Status</span><span>Action</span></div>
      {owned.map((item) => {
        const meta = voucherMeta[item.id];
        const result = results[item.id];
         const network = voucherNetworks[item.id];
        return <article key={item.id} className="border-b border-border last:border-0">
          <div className="grid gap-3 px-4 py-4 md:grid-cols-[minmax(220px,1.6fr)_110px_minmax(120px,1fr)_120px_auto] md:items-center md:gap-4">
             <div className="flex min-w-0 items-center gap-3"><IssuerLogo network={network} /><div className="min-w-0"><p className="truncate text-sm font-extrabold">{meta.voucherNumber}</p><p className="mt-1 truncate text-[.64rem] text-muted-foreground">{network} · {meta.countryPrefix} · {meta.city} · {meta.issuingInstitution}</p></div></div>
            <span className="w-fit rounded-md border border-primary/20 bg-primary/[.06] px-2 py-1 text-[.58rem] font-black uppercase text-primary">{voucherTransactionTypes[item.id]}</span>
            <div><p className="text-[.64rem] text-muted-foreground md:hidden">Level</p><p className="text-xs font-bold">{meta.voucherLevel}</p></div>
            <div><p className="text-[.64rem] text-muted-foreground md:hidden">Status</p><span className={`inline-flex rounded-md px-2 py-1 text-[.58rem] font-extrabold ${result?.status === 'INVALID' ? 'bg-destructive/10 text-destructive' : result ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground'}`}>{result?.status ?? 'NOT CHECKED'}</span></div>
            <button onClick={() => onCheck([item.id])} disabled={busy || Boolean(result)} className="flex h-9 w-fit items-center gap-2 rounded-md border border-primary/30 px-3 text-[.6rem] font-extrabold text-primary hover:bg-primary/10 disabled:cursor-default disabled:opacity-60"><ShieldCheck size={13} /> {result ? 'Already checked' : 'Check Voucher'}</button>
          </div>
          <div className="grid gap-3 border-t border-border/70 bg-background/25 px-4 py-4 sm:grid-cols-2 lg:grid-cols-4">
            <InventoryLine label="Token" value={result?.token ?? 'Protected until checked'} visible={Boolean(result)} />
            <InventoryLine label="City / region" value={`${meta.city} / ${meta.stateRegion}`} visible={Boolean(result)} />
            <InventoryLine label="Postal code" value={meta.postalCode} visible={Boolean(result)} />
            <InventoryLine label="Refund eligible" value={meta.refundPolicy === 'REFUNDABLE' ? 'Yes' : 'No'} visible={Boolean(result)} />
          </div>
        </article>;
      })}
    </div> : <EmptyState title="No Vouchers in your inventory yet." body="Purchase a Voucher from the market and it will appear here." action={() => window.history.back()} actionLabel="Return to market" />}
  </main>;
}

function VoucherInventoryRows({ owned, results, busy, pendingIds, message, balance, onCheck }: { owned: VoucherListing[]; results: Record<string, ValidationResult>; busy: boolean; pendingIds: string[]; message: string; balance: number; onCheck: (ids: string[]) => void }) {
  return <main className="inventory-page mx-auto max-w-[1280px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
       <div><p className="eyebrow mb-3">gameloft / inventory</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">My Vouchers.</h1><p className="mt-3 text-sm text-muted-foreground">Only the BIN, date, city, and BIN-derived country are shown until you check a purchased Voucher.</p><p className="mt-2 text-xs font-bold text-primary">Current wallet balance: ${balance.toFixed(2)}</p></div>
      <button onClick={() => onCheck(pendingIds)} disabled={busy || !pendingIds.length} className="flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-extrabold text-primary-foreground hover:brightness-105 disabled:opacity-50"><ShieldCheck size={15} /> {busy ? 'Checking…' : pendingIds.length ? 'Check All' : 'All Checked'}</button>
    </div>
    {message && <p className="mb-5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{message}</p>}
    {owned.length ? <div className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="hidden border-b border-border bg-secondary/55 px-4 py-3 text-[.58rem] font-bold uppercase tracking-[.13em] text-muted-foreground md:grid md:grid-cols-[minmax(220px,1.5fr)_minmax(170px,1fr)_110px_120px_auto] md:items-center md:gap-4"><span>Voucher</span><span>Date · city · country</span><span>Price</span><span>Status</span><span>Action</span></div>
      {owned.map((item) => {
        const meta = voucherMeta[item.id];
        if (!meta) return null;
        const result = results[item.id];
        const details = result?.details;
        const binLabel = meta.binPrefix ? `BIN ${meta.binPrefix}` : meta.voucherNumber.startsWith('BIN ') ? meta.voucherNumber : 'Voucher';
        return <article key={item.id} className="border-b border-border last:border-0">
          <div className="grid gap-3 px-4 py-4 md:grid-cols-[minmax(220px,1.5fr)_minmax(170px,1fr)_110px_120px_auto] md:items-center md:gap-4">
             <div className="min-w-0"><p className="truncate text-sm font-extrabold">{binLabel}</p><p className="mt-1 truncate text-[.64rem] text-muted-foreground">{meta.city || '—'} · {voucherCountry(meta)}</p></div>
             <p className="text-xs text-muted-foreground">{formatDateOnly(meta.listedAt)} · {meta.city || '—'} · {voucherCountry(meta)}</p>
            <p className="text-xs font-bold">${item.price.toFixed(2)}</p>
            <span className={`inline-flex w-fit rounded-md px-2 py-1 text-[.58rem] font-extrabold ${result?.status === 'INVALID' ? 'bg-destructive/10 text-destructive' : result ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground'}`}>{result?.status ?? 'NOT CHECKED'}</span>
            <button onClick={() => onCheck([item.id])} disabled={busy || Boolean(result)} className="flex h-9 w-fit items-center gap-2 rounded-md border border-primary/30 px-3 text-[.6rem] font-extrabold text-primary hover:bg-primary/10 disabled:cursor-default disabled:opacity-60"><ShieldCheck size={13} /> {result ? 'Already checked' : 'Check Voucher'}</button>
          </div>
          {result && <div className="border-t border-border/70 bg-background/25 px-4 py-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <InventoryLine label="Full token" value={details?.token ?? result.token} visible />
              <InventoryLine label="Date" value={details?.voucherDate || '—'} visible />
              <InventoryLine label="PIN" value={details?.pin || '—'} visible />
              <InventoryLine label="Holder name" value={details?.holderName || '—'} visible />
              <InventoryLine label="Address" value={details?.address || '—'} visible />
              <InventoryLine label="City" value={details?.city || '—'} visible />
              <InventoryLine label="State / region" value={details?.stateRegion || '—'} visible />
              <InventoryLine label="Postal code" value={details?.postalCode || '—'} visible />
              <InventoryLine label="Country" value={details?.countryPrefix || '—'} visible />
              <InventoryLine label="Email" value={details?.email || '—'} visible />
              <InventoryLine label="Phone" value={details?.phone || '—'} visible />
              <InventoryLine label="IP" value={details?.ip || '—'} visible />
              <InventoryLine label="User agent" value={details?.userAgent || '—'} visible />
              <InventoryLine label="Brand" value={details?.brand || '—'} visible />
              <InventoryLine label="Refund eligible" value={details ? (details.refundAllowed ? 'Yes' : 'No') : '—'} visible />
            </div>
            {details?.rawLine && (
              <div className="mt-3 rounded-lg border border-primary/25 bg-primary/[.05] p-3">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <p className="text-[.62rem] font-bold uppercase tracking-[.12em] text-muted-foreground">Seller original line</p>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(details.rawLine || '');
                    }}
                    className="flex items-center gap-1.5 rounded-md border border-primary/30 px-2.5 py-1 text-[.62rem] font-extrabold text-primary hover:bg-primary/10"
                  >
                    Copy
                  </button>
                </div>
                <p className="mono break-all text-xs leading-5 text-foreground">{details.rawLine}</p>
              </div>
            )}
          </div>}
        </article>;
      })}
    </div> : <EmptyState title="No Vouchers in your inventory yet." body="Purchase a Voucher from the market and it will appear here." action={() => window.history.back()} actionLabel="Return to market" />}
  </main>;
}

function InventoryLine({ label, value, visible = false }: { label: string; value: string; visible?: boolean }) {
  return <div className={`flex items-center justify-between gap-4 border-b border-border/70 py-2 last:border-0 ${visible ? '' : 'min-w-0'}`}><span className="text-[.65rem] text-muted-foreground">{label}</span><span className={`max-w-[62%] truncate text-right text-xs font-bold ${visible ? 'text-foreground' : 'text-foreground/90'}`}>{value}</span></div>;
}

function SavedPage({ saved, unavailableSaved, cart, onToggleSaved, onAddToCart }: { saved: string[]; unavailableSaved: string[]; cart: CartLine[]; onToggleSaved: (id: string) => void; onAddToCart: (id: string) => void }) {
  const [, setLocation] = useLocation();
  const [availablePage, setAvailablePage] = useState(1);
  const [unavailablePage, setUnavailablePage] = useState(1);
  const pageSize = 10;
  const savedEntries = saved.map((id) => ({ id, item: catalogVouchers().find((voucher) => voucher.id === id), unavailable: unavailableSaved.includes(id) || !catalogVouchers().some((voucher) => voucher.id === id) }));
  const availableEntries = savedEntries.filter((entry) => entry.item && !entry.unavailable);
  const unavailableEntries = savedEntries.filter((entry) => entry.item && entry.unavailable);
  const visibleAvailableEntries = availableEntries.slice((availablePage - 1) * pageSize, availablePage * pageSize);
  const visibleUnavailableEntries = unavailableEntries.slice((unavailablePage - 1) * pageSize, unavailablePage * pageSize);
  const renderEntry = ({ id, item, unavailable }: (typeof savedEntries)[number], index: number) => item ? <VoucherRow key={id} item={item} saved selected={false} inCart={cart.some((line) => line.id === id)} unavailable={unavailable} onToggleSaved={onToggleSaved} onToggleSelected={() => undefined} onAddToCart={() => onAddToCart(id)} onOpen={() => setLocation(`/voucher/${id}`)} index={index} /> : <article key={id} className="flex min-h-[74px] items-center gap-3 rounded-lg border border-destructive/25 bg-secondary/70 px-3 py-2 text-sm opacity-65 grayscale"><span className="text-lg">🛑</span><div className="min-w-0 flex-1"><p className="font-extrabold">Saved Voucher</p><p className="truncate text-xs text-muted-foreground">This Voucher is no longer in the market.</p></div><SaveButton saved onClick={() => onToggleSaved(id)} id={id} /></article>;
  return <main className="mx-auto max-w-[1200px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11"><div className="mb-10"><p className="eyebrow mb-3">your private shelf</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">Saved for later.</h1><p className="mt-3 text-sm text-muted-foreground">{savedEntries.length ? `${savedEntries.length} Voucher${savedEntries.length === 1 ? '' : 's'} waiting in the wings.` : 'Keep an eye on Vouchers you are not ready to release.'}</p></div>{savedEntries.length ? <div className="space-y-8">{availableEntries.length > 0 && <section><div className="mb-3 flex items-center gap-2"><span className="text-base">✅</span><h2 className="text-sm font-extrabold">Available</h2></div><div className="space-y-2">{visibleAvailableEntries.map((entry, index) => renderEntry(entry, index))}</div><PageControls page={availablePage} pageSize={pageSize} total={availableEntries.length} onPageChange={setAvailablePage} label="Available saved Vouchers" /></section>}{unavailableEntries.length > 0 && <section><div className="mb-3 flex items-center gap-2"><span className="text-base">🛑</span><h2 className="text-sm font-extrabold text-muted-foreground">Unavailable</h2></div><div className="space-y-2">{visibleUnavailableEntries.map((entry, index) => renderEntry(entry, index))}</div><PageControls page={unavailablePage} pageSize={pageSize} total={unavailableEntries.length} onPageChange={setUnavailablePage} label="Unavailable saved Vouchers" /></section>}</div> : <EmptyState title="Your shelf is still empty." body="Use the bookmark on any Voucher to hold it here." action={() => setLocation('/market')} actionLabel="Browse the market" />}</main>;
}

function TicketsPage({ userId }: { userId: string }) {
  const queryClient = useQueryClient();
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [replyText, setReplyText] = useState('');
  const [formError, setFormError] = useState('');
  const listKey = [...getGetMyTicketsQueryKey(), userId];
  const ticketsQuery = useGetMyTickets({
    query: { queryKey: listKey, refetchInterval: 20_000 },
  });
  const detailKey = selectedTicketId
    ? [...getGetMySupportTicketQueryKey(selectedTicketId), userId]
    : [];
  const detailQuery = useGetMySupportTicket(selectedTicketId ?? '', {
    query: {
      enabled: Boolean(selectedTicketId),
      queryKey: detailKey,
      refetchInterval: 12_000,
    },
  });
  const createTicket = useCreateSupportTicket();
  const sendReply = useReplyToMySupportTicket();
  const tickets = ticketsQuery.data?.tickets ?? [];

  const submitTicket = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    try {
      const created = await createTicket.mutateAsync({
        data: { subject: subject.trim(), message: message.trim() },
      });
      setSubject('');
      setMessage('');
      setSelectedTicketId(created.id);
      await queryClient.invalidateQueries({ queryKey: listKey });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Your ticket could not be submitted.');
    }
  };

  const submitReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedTicketId || !replyText.trim()) return;
    setFormError('');
    try {
      await sendReply.mutateAsync({
        ticketId: selectedTicketId,
        data: { message: replyText.trim() },
      });
      setReplyText('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: detailKey }),
        queryClient.invalidateQueries({ queryKey: listKey }),
      ]);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Your reply could not be sent.');
    }
  };

  const ticketTime = (value: string | Date) =>
    new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(String(value)));

  return <main className="mx-auto max-w-[1150px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">
    <div className="mb-8">
      <p className="eyebrow mb-3">gameloft / support</p>
      <h1 className="text-3xl font-extrabold tracking-[-.045em]">Tickets.</h1>
      <p className="mt-3 text-sm leading-6 text-muted-foreground">Open a private request and follow the conversation with our support team here.</p>
    </div>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(260px,.72fr)_minmax(0,1.35fr)]">
      <section className="overflow-hidden rounded-2xl border border-border bg-surface">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div><h2 className="text-sm font-extrabold">Your tickets</h2><p className="mt-1 text-xs text-muted-foreground">{tickets.length} conversation{tickets.length === 1 ? '' : 's'}</p></div>
          <button type="button" onClick={() => { setSelectedTicketId(null); setFormError(''); }} className="rounded-lg border border-primary/30 px-3 py-2 text-xs font-bold text-primary hover:bg-primary/10">New ticket</button>
        </div>
        {ticketsQuery.isLoading ? <div className="space-y-3 p-4" aria-label="Loading tickets">{[0, 1, 2].map((item) => <div key={item} className="h-[78px] animate-pulse rounded-xl bg-secondary/70" />)}</div>
          : ticketsQuery.isError ? <div className="p-5 text-sm text-destructive"><p>Tickets could not be loaded.</p><button type="button" className="mt-2 font-bold underline" onClick={() => void ticketsQuery.refetch()}>Try again</button></div>
            : tickets.length ? <div className="max-h-[650px] overflow-y-auto p-2">{tickets.map((ticket) => <button type="button" key={ticket.id} onClick={() => { setSelectedTicketId(ticket.id); setFormError(''); }} className={`w-full rounded-xl p-3 text-left transition ${selectedTicketId === ticket.id ? 'bg-primary/10 ring-1 ring-primary/25' : 'hover:bg-secondary/60'}`}><div className="flex items-start justify-between gap-2"><span className="line-clamp-1 text-sm font-bold">{ticket.subject}</span><span className={`shrink-0 rounded-full px-2 py-1 text-[.62rem] font-bold ${ticket.status === 'OPEN' ? 'bg-primary/10 text-primary' : 'bg-accent/15 text-accent'}`}>{ticket.status === 'OPEN' ? 'Awaiting support' : 'Your turn'}</span></div><p className="mt-2 line-clamp-2 text-xs leading-5 text-muted-foreground">{ticket.lastMessagePreview}</p><span className="mt-2 block text-[.65rem] text-muted-foreground">{ticketTime(ticket.lastMessageAt)}</span></button>)}</div>
              : <div className="px-5 py-9 text-center"><Ticket size={21} className="mx-auto text-muted-foreground" /><p className="mt-3 text-sm font-bold">No tickets yet</p><p className="mt-1 text-xs text-muted-foreground">Start a conversation with support using the form.</p></div>}
      </section>

      <div className="space-y-5">
        {selectedTicketId ? <section className="overflow-hidden rounded-2xl border border-border bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
            <div className="min-w-0"><p className="eyebrow mb-1">support conversation</p><h2 className="truncate text-base font-extrabold">{detailQuery.data?.subject ?? 'Loading ticket…'}</h2></div>
            {detailQuery.data && <span className={`rounded-full px-2.5 py-1 text-[.65rem] font-bold ${detailQuery.data.status === 'OPEN' ? 'bg-primary/10 text-primary' : 'bg-accent/15 text-accent'}`}>{detailQuery.data.status === 'OPEN' ? 'Awaiting support' : 'Your turn'}</span>}
          </div>
          {detailQuery.isLoading ? <div className="space-y-4 p-5">{[0, 1].map((item) => <div key={item} className="h-20 animate-pulse rounded-xl bg-secondary/70" />)}</div>
            : detailQuery.isError ? <div className="p-5 text-sm text-destructive"><p>This ticket could not be opened.</p><button type="button" className="mt-2 font-bold underline" onClick={() => void detailQuery.refetch()}>Try again</button></div>
              : detailQuery.data ? <>
                <div className="max-h-[480px] space-y-4 overflow-y-auto p-5" aria-live="polite">{detailQuery.data.messages.map((entry) => <article key={entry.id} className={`max-w-[88%] rounded-2xl p-4 ${entry.senderRole === 'CUSTOMER' ? 'ml-auto bg-primary/10' : 'mr-auto border border-border bg-background'}`}><div className="mb-2 flex items-center justify-between gap-4"><span className="text-xs font-extrabold">{entry.senderRole === 'CUSTOMER' ? 'You' : 'Support'}</span><time className="shrink-0 text-[.65rem] text-muted-foreground">{ticketTime(entry.createdAt)}</time></div><p className="whitespace-pre-wrap break-words text-sm leading-6">{entry.body}</p></article>)}</div>
                <form onSubmit={(event) => void submitReply(event)} className="border-t border-border p-4 sm:p-5">
                  <label htmlFor="customer-ticket-reply" className="text-xs font-bold text-muted-foreground">Reply to support</label>
                  <textarea id="customer-ticket-reply" maxLength={5000} required value={replyText} onChange={(event) => setReplyText(event.target.value)} placeholder="Write a message…" className="mt-2 min-h-24 w-full resize-y rounded-xl border border-input bg-background p-3 text-sm outline-none placeholder:text-muted-foreground/50 focus:border-primary" />
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3"><span className="text-[.65rem] text-muted-foreground">{replyText.length}/5000</span><button type="submit" disabled={!replyText.trim() || sendReply.isPending} className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-xs font-extrabold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-45">{sendReply.isPending ? 'Sending…' : 'Send reply'}<ArrowRight size={14} /></button></div>
                </form>
              </> : null}
        </section> : <section className="rounded-2xl border border-dashed border-border bg-surface/60 px-6 py-10 text-center"><span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary"><Ticket size={19} /></span><h2 className="mt-4 text-sm font-extrabold">Choose a ticket or start a new one</h2><p className="mx-auto mt-2 max-w-sm text-xs leading-5 text-muted-foreground">Your replies and support responses will stay together in this private conversation.</p></section>}

        {!selectedTicketId && <section className="rounded-2xl border border-border bg-surface p-5 sm:p-7">
          <div className="mb-5 flex items-center gap-3"><Ticket size={18} className="text-primary" /><div><h2 className="text-base font-extrabold">Open a support ticket</h2><p className="mt-1 text-xs text-muted-foreground">A member of the team will reply in your ticket inbox.</p></div></div>
          <form onSubmit={(event) => void submitTicket(event)} className="space-y-4">
            <label className="block text-xs font-bold text-muted-foreground">Subject<input required maxLength={160} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="What do you need help with?" className="mt-2 h-11 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none focus:border-primary" /></label>
            <label className="block text-xs font-bold text-muted-foreground">Message<textarea required maxLength={5000} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Tell us what happened…" className="mt-2 min-h-32 w-full resize-y rounded-lg border border-input bg-background p-3 text-sm outline-none placeholder:text-muted-foreground/50 focus:border-primary" /><span className="mt-1 block text-right text-[.65rem] font-normal">{message.length}/5000</span></label>
            {formError && <p className="text-xs text-destructive" role="alert">{formError}</p>}
            <button type="submit" disabled={!subject.trim() || !message.trim() || createTicket.isPending} className="rounded-lg bg-primary px-5 py-3 text-xs font-extrabold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40">{createTicket.isPending ? 'Submitting…' : 'Submit ticket'}</button>
          </form>
        </section>}
        {formError && selectedTicketId && <p className="text-xs text-destructive" role="alert">{formError}</p>}
      </div>
    </div>
  </main>;
}

function AccountPage({ user, onUpdate, onSignOut }: { user: User; onUpdate: (user: User) => void; onSignOut: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(user);
  const [savedMessage, setSavedMessage] = useState(false);
  const update = (key: keyof User) => (event: ChangeEvent<HTMLInputElement>) => setDraft((current) => ({ ...current, [key]: event.target.value }));
  const submit = (event: FormEvent) => { event.preventDefault(); onUpdate(draft); setEditing(false); setSavedMessage(true); window.setTimeout(() => setSavedMessage(false), 2200); };
  return <main className="mx-auto max-w-[950px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11"><div className="mb-10 flex items-end justify-between gap-4"><div><p className="eyebrow mb-3">member dossier</p><h1 className="text-3xl font-extrabold tracking-[-.045em]">Your account.</h1></div><span className="mono hidden text-[.62rem] uppercase tracking-[.13em] text-primary sm:block">access / granted</span></div><section className="rounded-2xl border border-border bg-surface p-5 sm:p-8"><div className="flex flex-wrap items-start justify-between gap-5 border-b border-border pb-7"><div className="flex items-center gap-4"><span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-accent/35 bg-accent/10 text-xl font-extrabold text-accent">{user.username.slice(0, 2).toUpperCase()}</span><div><div className="flex items-center gap-2"><h2 className="text-lg font-extrabold">{user.username}</h2>{user.verified && <BadgeCheck size={16} className="text-primary" />}</div><p className="mt-1 text-sm text-muted-foreground">Member since {user.memberSince}</p></div></div><button onClick={() => { setEditing((value) => !value); setDraft(user); }} className="flex items-center gap-2 rounded-lg border border-input px-3 py-2 text-xs font-bold text-muted-foreground hover:border-primary hover:text-primary"><Pencil size={14} /> {editing ? 'Cancel' : 'Edit profile'}</button></div>{editing ? <form onSubmit={submit} className="grid gap-5 pt-7 sm:grid-cols-2"><AccountField label="Username" value={draft.username} onChange={update('username')} /><AccountField label="Email" value={draft.email} onChange={update('email')} type="email" /><AccountField label="Jabber" value={draft.jabber} onChange={update('jabber')} placeholder="Not provided" /><AccountField label="Telegram" value={draft.telegram} onChange={update('telegram')} placeholder="Not provided" /><div className="flex items-center gap-4 sm:col-span-2"><button type="submit" className="rounded-lg bg-primary px-5 py-3 text-xs font-extrabold text-primary-foreground">Save changes</button>{savedMessage && <span className="text-xs text-primary">Profile updated.</span>}</div></form> : <div className="grid gap-7 pt-7 sm:grid-cols-2"><ReadOnlyField label="Email" value={user.email} /><ReadOnlyField label="Jabber" value={user.jabber || 'Not provided'} /><ReadOnlyField label="Telegram" value={user.telegram || 'Not provided'} /><ReadOnlyField label="Status" value="Verified member" accent /></div>}</section><section className="mt-5 rounded-2xl border border-border bg-surface p-5 sm:p-8"><div className="flex items-center gap-3"><PackageCheck size={18} className="text-primary" /><div><h2 className="text-sm font-extrabold">Market protection</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">Your profile is in good standing. Voucher purchases and issuer conversations stay private.</p></div></div></section><button onClick={onSignOut} className="mt-8 flex items-center gap-2 text-xs font-bold text-muted-foreground hover:text-destructive"><LogOut size={15} /> Sign out of Vaultline</button></main>;
}

function AccountField({ label, value, onChange, type = 'text', placeholder = '' }: { label: string; value: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void; type?: string; placeholder?: string }) {
  return <label className="text-xs font-semibold text-muted-foreground">{label}<input type={type} value={value} placeholder={placeholder} onChange={onChange} className="mt-2 h-11 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none focus:border-primary" /></label>;
}

function ReadOnlyField({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return <div><p className="mono text-[.58rem] uppercase tracking-[.12em] text-muted-foreground">{label}</p><p className={`mt-2 text-sm font-bold ${accent ? 'text-primary' : ''}`}>{value}</p></div>;
}

function EmptyState({ title, body, action, actionLabel }: { title: string; body: string; action: () => void; actionLabel: string }) {
  return <div className="flex min-h-[300px] flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-surface/45 px-6 text-center"><span className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary"><Ticket size={20} /></span><h2 className="text-lg font-extrabold">{title}</h2><p className="mt-2 max-w-sm text-sm leading-6 text-muted-foreground">{body}</p><button onClick={action} className="mt-6 flex items-center gap-2 rounded-lg border border-primary/40 px-4 py-2.5 text-xs font-bold text-primary hover:bg-primary/10">{actionLabel}<ArrowRight size={14} /></button></div>;
}

function NotFoundState() {
  const [, setLocation] = useLocation();
  return <div className="flex min-h-[70dvh] flex-col items-center justify-center px-6 text-center"><p className="eyebrow">404 / missing Voucher</p><h1 className="mt-4 text-3xl font-extrabold">This Voucher moved on.</h1><button onClick={() => setLocation('/market')} className="mt-6 text-sm font-bold text-primary">Return to market <ArrowRight size={15} className="ml-1 inline" /></button></div>;
}

function RouterView({ auth, setAuth, user, setUser, ownedIds, setOwnedIds, saved, setSaved, unavailableSaved, setUnavailableSaved, validationResults, setValidationResults, cart, setCart, balance, setBalance, setSessionExpiresAt, setStateReady }: { auth: boolean; setAuth: (value: boolean) => void; user: User; setUser: (value: User) => void; ownedIds: string[]; setOwnedIds: (value: string[]) => void; saved: string[]; setSaved: (value: string[]) => void; unavailableSaved: string[]; setUnavailableSaved: (value: string[]) => void; validationResults: Record<string, ValidationResult>; setValidationResults: (value: Record<string, ValidationResult>) => void; cart: CartLine[]; setCart: (value: CartLine[] | ((current: CartLine[]) => CartLine[])) => void; balance: number; setBalance: (value: number | ((current: number) => number)) => void; setSessionExpiresAt: (value: number) => void; setStateReady: (value: boolean) => void }) {
  const [location, setLocation] = useLocation();
  const { register, signIn, signOut: accountSignOut, user: accountUser, isLoaded: accountLoaded } = useLocalAuth();
  const [checkoutError, setCheckoutError] = useState('');
  useEffect(() => {
    if (!accountLoaded) return;
    if (accountUser && (accountUser.isAdmin || accountUser.isSeller)) {
      setAuth(false);
      setSessionExpiresAt(0);
      return;
    }
    if (auth && accountUser && accountUser.id !== user.id) {
      setAuth(false);
      setSessionExpiresAt(0);
      return;
    }
    if (auth && !accountUser) {
      setAuth(false);
      setSessionExpiresAt(0);
    }
  }, [accountLoaded, accountUser, auth, user.id, setAuth, setSessionExpiresAt]);
  if (!accountLoaded) {
    return <main className="flex min-h-dvh items-center justify-center bg-background text-sm text-muted-foreground">Restoring account session…</main>;
  }
  const toggleSaved = (id: string) => setSaved(saved.includes(id) ? saved.filter((savedId) => savedId !== id) : [...saved, id]);
  const addToCart = (id: string) => setCart((current) => current.some((line) => line.id === id) ? current : [...current, { id, expiresAt: Date.now() + 30 * 60 * 1000 }]);
  const removeFromCart = (id: string) => setCart((current) => current.filter((line) => line.id !== id));
  const clearCart = () => setCart([]);
  const authenticate = async ({ mode, username, email, password }: { mode: 'login' | 'register'; username: string; email: string; password: string }) => {
    const result = mode === 'register'
      ? await register({ username, email, password, accountType: 'member' })
      : await signIn({ email, password, accountType: 'member' });
    setUser({ id: result.id, username: result.username, email: result.email, jabber: '', telegram: '', memberSince: new Date(result.createdAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }), verified: true });
    setOwnedIds([]);
    setSaved([]);
    setUnavailableSaved([]);
    setValidationResults({});
    setCart([]);
    setBalance(0);
    setSessionExpiresAt(Date.now() + SESSION_TTL_MS);
    setStateReady(false);
    setAuth(true);
  };
  const checkout = async (voucherIds: string[]) => {
    if (!voucherIds.length) return;
    setCheckoutError('');
    try {
       const result = await apiRequest<{ purchasedVoucherIds: string[]; walletBalance: number; cartPurged: boolean; orderId: string }>('/api/checkout', { method: 'POST', body: JSON.stringify({ userId: user.id, voucherIds }) });
      setBalance(result.walletBalance);
      setOwnedIds([...new Set([...ownedIds, ...result.purchasedVoucherIds])]);
      setUnavailableSaved([...new Set([...unavailableSaved, ...result.purchasedVoucherIds])]);
       const purchasedIds = new Set(result.purchasedVoucherIds);
       setCart((current) => current.filter((line) => !purchasedIds.has(line.id)));
       setLocation(`/orders/${result.orderId}`);
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : 'Checkout could not be completed.');
    }
  };
  const signOut = async () => {
    try {
      await accountSignOut();
    } catch (error) {
      console.error('Could not revoke the customer session cleanly.', error);
    } finally {
      setAuth(false);
      setSessionExpiresAt(0);
      setOwnedIds([]);
      setSaved([]);
      setUnavailableSaved([]);
      setValidationResults({});
      setCart([]);
      setBalance(0);
      setLocation('/login');
    }
  };
  if (!auth) return <Switch><Route path="/register"><AuthGate mode="register" onAuthenticate={authenticate} /></Route><Route path="/login"><AuthGate mode="login" onAuthenticate={authenticate} /></Route><Route><AuthGate mode="login" onAuthenticate={authenticate} /></Route></Switch>;
  return <AppShell user={user} savedCount={saved.length} cartCount={cart.length} balance={balance} onSignOut={signOut}><Switch><Route path="/dashboard"><DashboardPage user={user} balance={balance} cartCount={cart.length} savedCount={ownedIds.length} /></Route><Route path="/market"><MarketPage saved={saved} ownedIds={ownedIds} onToggleSaved={toggleSaved} cart={cart} onAddToCart={addToCart} /></Route><Route path="/saved"><SavedPage saved={saved} unavailableSaved={unavailableSaved} cart={cart} onToggleSaved={toggleSaved} onAddToCart={addToCart} /></Route><Route path="/orders/:orderId"><OrderVouchersPage userId={user.id} onBalanceChange={setBalance} /></Route><Route path="/orders"><OrdersPage userId={user.id} /></Route><Route path="/cart"><CartPage cart={cart} balance={balance} saved={saved} onToggleSaved={toggleSaved} onRemove={removeFromCart} onClear={clearCart} onCheckout={checkout} checkoutError={checkoutError} /></Route><Route path="/deposit"><DepositPage userId={user.id} balance={balance} onBalanceChange={setBalance} /></Route><Route path="/tickets"><TicketsPage userId={user.id} /></Route><Route path="/account"><AccountPage user={user} onUpdate={setUser} onSignOut={signOut} /></Route><Route path="/voucher/:id"><VoucherDetailPage saved={saved} onToggleSaved={toggleSaved} onAddToCart={addToCart} /></Route><Route><MarketPage saved={saved} ownedIds={ownedIds} onToggleSaved={toggleSaved} cart={cart} onAddToCart={addToCart} /></Route></Switch></AppShell>;
}

function App() {
  const storedSession = loadStoredSession();
  const [auth, setAuth] = useState(Boolean(storedSession));
  const [user, setUser] = useState<User>(storedSession?.user ?? { id: '', username: '', email: '', jabber: '', telegram: '', memberSince: '', verified: true });
  const [ownedIds, setOwnedIds] = useState<string[]>(storedSession?.ownedIds ?? []);
  const [saved, setSaved] = useState<string[]>(storedSession?.saved ?? []);
  const [unavailableSaved, setUnavailableSaved] = useState<string[]>([]);
  const [validationResults, setValidationResults] = useState<Record<string, ValidationResult>>(
    storedSession?.validationResults ?? {},
  );
  const [cart, setCart] = useState<CartLine[]>(storedSession?.cart ?? []);
  const [balance, setBalance] = useState(storedSession?.balance ?? 0);
  const [sessionExpiresAt, setSessionExpiresAt] = useState(storedSession?.expiresAt ?? 0);
  const [stateReady, setStateReady] = useState(!storedSession);
  const [, setCatalogTick] = useState(0);
  // Load seller-listed vouchers into the customer marketplace (no seller nav link)
  useEffect(() => {
    let active = true;
    void loadSellerListingsFromApi(() => {
      if (active) setCatalogTick((n) => n + 1);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!auth || !user.id) {
      setStateReady(true);
      return;
    }
    let active = true;
    setStateReady(false);
    loadMemberState(user.id).then((state) => {
      if (!active) return;
      setUser((current) => ({ ...current, id: state.user.id, username: state.user.username, email: state.user.email, memberSince: state.user.memberSince }));
      setOwnedIds(state.ownedVoucherIds);
      setSaved(state.savedVoucherIds);
      setUnavailableSaved(state.unavailableSavedVoucherIds);
      setValidationResults(Object.fromEntries(state.validationResults.map((entry) => [entry.voucherId, entry])));
      setCart(state.cartItems);
      setBalance(state.walletBalance);
      setStateReady(true);
    }).catch(() => {
      if (active) setStateReady(true);
    });
    return () => { active = false; };
  }, [auth, user.id]);
  useEffect(() => {
    if (!auth || !user.id || !stateReady) return;
    void apiRequest(`/api/users/${user.id}/state`, {
      method: 'PUT',
      body: JSON.stringify({ savedVoucherIds: saved, cartItems: cart }),
    });
  }, [auth, user.id, saved, cart, stateReady]);
  useEffect(() => {
    if (!auth || !user.id || !stateReady) return;
    void apiRequest(`/api/users/${user.id}/profile`, {
      method: 'PUT',
      body: JSON.stringify({ username: user.username, email: user.email }),
    });
  }, [auth, user.id, user.username, user.email, stateReady]);
  useEffect(() => {
    if (!auth || !user.id) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ user, ownedIds, saved, cart, validationResults, balance, expiresAt: sessionExpiresAt } satisfies StoredSession));
  }, [auth, user, ownedIds, saved, cart, validationResults, balance, sessionExpiresAt]);
  useEffect(() => {
    if (!auth || !sessionExpiresAt) return;
    const remaining = sessionExpiresAt - Date.now();
    if (remaining <= 0) {
      setAuth(false);
      return;
    }
    const timer = window.setTimeout(() => setAuth(false), remaining);
    return () => window.clearTimeout(timer);
  }, [auth, sessionExpiresAt]);
  return <LocalAuthProvider accountType="member"><QueryClientProvider client={queryClient}><TooltipProvider><WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}><ErrorBoundary resetKey={location.pathname}><RouterView auth={auth} setAuth={setAuth} user={user} setUser={setUser} ownedIds={ownedIds} setOwnedIds={setOwnedIds} saved={saved} setSaved={setSaved} unavailableSaved={unavailableSaved} setUnavailableSaved={setUnavailableSaved} validationResults={validationResults} setValidationResults={setValidationResults} cart={cart} setCart={setCart} balance={balance} setBalance={setBalance} setSessionExpiresAt={setSessionExpiresAt} setStateReady={setStateReady} /></ErrorBoundary></WouterRouter><Toaster /></TooltipProvider></QueryClientProvider></LocalAuthProvider>;
}

export default App;