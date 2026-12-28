-- Stands in for a customer's database whose tables refer to each other. All of
-- it is made up. It's apart from sample.sql, which other tests count on.
CREATE TABLE customers (
  id integer PRIMARY KEY,
  email text NOT NULL,
  name text,
  referred_by integer REFERENCES customers (id)
);
COMMENT ON TABLE customers IS 'Everyone who ever bought something';
COMMENT ON COLUMN customers.referred_by IS 'The customer who told them about us';

CREATE TABLE products (
  id integer PRIMARY KEY,
  title text NOT NULL,
  price numeric NOT NULL
);

CREATE TABLE orders (
  id integer PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers (id),
  billed_to integer REFERENCES customers (id),
  ordered_at timestamptz NOT NULL
);

CREATE TABLE order_items (
  order_id integer NOT NULL REFERENCES orders (id),
  line integer NOT NULL,
  product_id integer NOT NULL REFERENCES products (id),
  quantity integer NOT NULL,
  PRIMARY KEY (order_id, line)
);

-- Its foreign key has two columns.
CREATE TABLE refunds (
  id integer PRIMARY KEY,
  order_id integer NOT NULL,
  line integer NOT NULL,
  reason text,
  FOREIGN KEY (order_id, line) REFERENCES order_items (order_id, line)
);

CREATE VIEW best_sellers AS SELECT product_id, sum(quantity) AS sold FROM order_items GROUP BY product_id;

CREATE SCHEMA support;
CREATE TABLE support.tickets (
  id integer PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers (id),
  subject text NOT NULL
);
CREATE TABLE support.canned_replies (id integer PRIMARY KEY, body text NOT NULL);
