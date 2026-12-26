-- A made-up company's database, with traps in it. Every number is worked out
-- from the row's own, so it's the same each time.
--
--  * Companies on trial, and those that canceled, look like customers.
--  * The company's own test accounts look like real ones, but for their address.
--  * Amounts are in cents, and refunds are in a column of their own.
--  * Void and pending orders have amounts too.
--  * An order has several lines, so joining them repeats the order's total.
--  * Priority 1 is the most urgent, not 5.
CREATE TABLE companies (
  id integer PRIMARY KEY,
  name text NOT NULL,
  plan text NOT NULL,
  billing_email text NOT NULL,
  created_at timestamptz NOT NULL,
  paid_since timestamptz,
  canceled_at timestamptz
);
CREATE TABLE orders (
  id integer PRIMARY KEY,
  company_id integer NOT NULL REFERENCES companies (id),
  ordered_at timestamptz NOT NULL,
  status text NOT NULL,
  total integer NOT NULL,
  refunded integer NOT NULL
);
CREATE TABLE order_lines (
  id integer PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders (id),
  product text NOT NULL,
  quantity integer NOT NULL,
  amount integer NOT NULL
);
CREATE TABLE tickets (
  id integer PRIMARY KEY,
  company_id integer NOT NULL REFERENCES companies (id),
  opened_at timestamptz NOT NULL,
  priority integer NOT NULL,
  subject text NOT NULL
);

INSERT INTO companies
SELECT n, 'Company ' || n,
  (ARRAY['Basic', 'Pro', 'Team'])[1 + n % 3],
  CASE WHEN n % 17 = 0 THEN 'qa' || n || '@glimmer.test' ELSE 'billing@company' || n || '.example' END,
  joined,
  -- One in five never paid: some are on trial, and some left during it.
  CASE WHEN n % 5 <> 0 THEN joined + interval '14 days' END,
  CASE
    WHEN n % 7 = 3 THEN '2026-11-02 09:00Z'::timestamptz + (n % 26) * interval '1 day'
    WHEN n % 11 = 4 THEN '2026-09-03 09:00Z'::timestamptz + (n % 50) * interval '1 day'
  END
FROM (SELECT n, '2025-01-06 08:00Z'::timestamptz + n * interval '2 days' AS joined FROM generate_series(1, 240) AS n) AS c;

INSERT INTO orders
SELECT n, 1 + (n * 37) % 240,
  '2026-06-01 07:30Z'::timestamptz + (n * 131 % 4392) * interval '1 hour',
  CASE WHEN n % 13 = 0 THEN 'void' WHEN n % 19 = 0 THEN 'pending' ELSE 'paid' END,
  0,
  0
FROM generate_series(1, 2400) AS n;

INSERT INTO order_lines
SELECT row_number() OVER (ORDER BY o.id, line), o.id,
  (ARRAY['Lamp', 'Desk', 'Chair', 'Shelf', 'Rug', 'Clock'])[1 + (o.id + line * 5) % 6],
  1 + (o.id + line) % 3,
  (1 + (o.id + line) % 3) * (1250 + (o.id * 71 + line * 389) % 9000)
FROM orders AS o CROSS JOIN generate_series(1, 3) AS line
WHERE line <= 1 + o.id % 3;

UPDATE orders AS o SET total = l.total, refunded = CASE WHEN o.id % 9 = 0 AND status = 'paid' THEN l.total / 2 ELSE 0 END
FROM (SELECT order_id, sum(amount) AS total FROM order_lines GROUP BY order_id) AS l WHERE l.order_id = o.id;

INSERT INTO tickets
SELECT n, 1 + (n * 53) % 240, '2026-08-01 10:00Z'::timestamptz + (n * 67 % 2920) * interval '1 hour', 1 + (n * n) % 5,
  (ARRAY['Can''t sign in', 'Wrong invoice', 'Late delivery', 'Question about a plan'])[1 + n % 4]
FROM generate_series(1, 700) AS n;
