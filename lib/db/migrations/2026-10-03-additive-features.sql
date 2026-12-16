-- Additive production-safe migrations (no drops, no truncates, no data loss)

-- Session metadata (nullable; existing rows keep NULL)
ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS user_agent text,
  ADD COLUMN IF NOT EXISTS ip_address text,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

-- Rejected vouchers correction queue
CREATE TABLE IF NOT EXISTS rejected_vouchers (
  id text PRIMARY KEY,
  seller_id text NOT NULL,
  raw_line text NOT NULL DEFAULT '',
  reason text NOT NULL,
  primary_id text,
  voucher_date text,
  pin text,
  holder_name text,
  address text,
  city text,
  state_region text,
  postal text,
  country text,
  email text,
  phone text,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rejected_vouchers_seller_id_idx ON rejected_vouchers (seller_id);

-- Note: seller_profiles.payout_network accepts expanded values in application code
-- (USDT-TRC20, USDT-ERC20, USDT-BEP20, TRX, LTC, SOL) with no schema change required.
