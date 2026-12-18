CREATE TABLE customer_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_email_normalized CHECK (email = lower(btrim(email))),
  CONSTRAINT customer_name_valid CHECK (length(btrim(full_name)) BETWEEN 2 AND 100),
  CONSTRAINT customer_phone_valid CHECK (length(phone) <= 24)
);

CREATE TABLE customer_sessions (
  token_hash text PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX customer_sessions_customer_index ON customer_sessions(customer_id);
CREATE INDEX customer_sessions_expiry_index ON customer_sessions(expires_at);

CREATE TABLE guest_shopping_sessions (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX guest_shopping_sessions_expiry_index ON guest_shopping_sessions(expires_at);

CREATE TABLE customer_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  recipient_name text NOT NULL,
  phone text NOT NULL,
  address_line_1 text NOT NULL,
  address_line_2 text NOT NULL DEFAULT '',
  city text NOT NULL,
  state text NOT NULL,
  pin_code text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_address_text_valid CHECK (
    length(btrim(recipient_name)) BETWEEN 2 AND 100 AND
    length(btrim(phone)) BETWEEN 8 AND 24 AND
    length(btrim(address_line_1)) BETWEEN 3 AND 200 AND
    length(address_line_2) <= 200 AND
    length(btrim(city)) BETWEEN 2 AND 100 AND
    length(btrim(state)) BETWEEN 2 AND 100 AND
    pin_code ~ '^[1-9][0-9]{5}$'
  )
);
CREATE INDEX customer_addresses_owner_index ON customer_addresses(customer_id, created_at);
CREATE UNIQUE INDEX customer_one_default_address_index ON customer_addresses(customer_id) WHERE is_default;

CREATE TABLE shop_carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid UNIQUE REFERENCES customer_users(id) ON DELETE CASCADE,
  guest_token_hash text UNIQUE REFERENCES guest_shopping_sessions(token_hash) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shop_cart_one_owner CHECK ((customer_id IS NULL) <> (guest_token_hash IS NULL))
);

CREATE TABLE shop_cart_lines (
  cart_id uuid NOT NULL REFERENCES shop_carts(id) ON DELETE CASCADE,
  sku_id uuid NOT NULL REFERENCES skus(id) ON DELETE RESTRICT,
  quantity integer NOT NULL,
  price_paise_at_add integer NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cart_id, sku_id),
  CONSTRAINT shop_cart_quantity_valid CHECK (quantity BETWEEN 1 AND 99),
  CONSTRAINT shop_cart_price_valid CHECK (price_paise_at_add >= 0)
);
CREATE INDEX shop_cart_lines_sku_index ON shop_cart_lines(sku_id);

CREATE TABLE customer_wishlist (
  customer_id uuid NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, product_id)
);
CREATE TABLE guest_wishlist (
  guest_token_hash text NOT NULL REFERENCES guest_shopping_sessions(token_hash) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guest_token_hash, product_id)
);
