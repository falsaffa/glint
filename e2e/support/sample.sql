-- Stands in for a customer's database. All of it is made up, and never changes.
CREATE TABLE orders (
  id integer PRIMARY KEY,
  region text NOT NULL,
  ordered_at timestamptz NOT NULL,
  amount numeric NOT NULL
);

INSERT INTO orders VALUES
  (1, 'North', '2026-01-05 10:00Z', 120),
  (2, 'North', '2026-02-10 10:00Z', 180),
  (3, 'South', '2026-01-20 10:00Z', 90),
  (4, 'South', '2026-03-02 10:00Z', 150),
  (5, 'East',  '2026-02-14 10:00Z', 210),
  (6, 'West',  '2026-03-21 10:00Z', 75);
