-- A small ClickHouse, with every kind of table the schema browser tells apart.
DROP DATABASE IF EXISTS glint_e2e SYNC;
DROP USER IF EXISTS glint_e2e_reader;
CREATE DATABASE glint_e2e;
CREATE TABLE glint_e2e.orders (id UInt64, status LowCardinality(String), total Decimal(18, 2), ordered_at DateTime)
  ENGINE = ReplacingMergeTree ORDER BY ordered_at;
INSERT INTO glint_e2e.orders
  SELECT number, ['paid', 'sent', 'returned'][number % 3 + 1], number * 1.5, toDateTime('2026-01-01 00:00:00') + number * 3600 FROM numbers(200);
CREATE VIEW glint_e2e.paid_orders AS SELECT * FROM glint_e2e.orders WHERE status = 'paid';
CREATE USER glint_e2e_reader IDENTIFIED BY 'test';
GRANT SELECT ON glint_e2e.* TO glint_e2e_reader;
