BEGIN;

CREATE TABLE IF NOT EXISTS coupon_listings (
  id           text PRIMARY KEY,
  title        text NOT NULL,
  issuer       text NOT NULL,
  category     text NOT NULL,
  face_value   numeric(10, 2) NOT NULL CHECK (face_value > 0),
  currency     char(3) NOT NULL DEFAULT 'USD',
  expires_on   date,
  terms        text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'available'
                 CHECK (status IN ('draft', 'available', 'redeemed', 'expired')),
  created_at   timestamptz NOT NULL DEFAULT now()
);

COMMIT;