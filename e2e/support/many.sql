-- Stands in for a customer's large database: more tables than one picture can
-- show. All of it is made up. shop has as many as the diagram draws at once, and
-- each has as many columns as a busy business's tables do.
DO $$
BEGIN
  CREATE SCHEMA shop;
  CREATE SCHEMA archive;
  FOR i IN 1..150 LOOP
    EXECUTE format(
      'CREATE TABLE shop.part_%s (id integer PRIMARY KEY, parent_id integer%s, title text, weight numeric, added_at timestamptz%s)',
      lpad(i::text, 3, '0'),
      CASE WHEN i > 1 AND i % 10 > 0 THEN ' REFERENCES shop.part_' || lpad((i / 4 + 1)::text, 3, '0') || ' (id)' ELSE '' END,
      (SELECT string_agg(format(', detail_%s text', n), '') FROM generate_series(1, 15) n));
  END LOOP;
  FOR i IN 1..30 LOOP
    EXECUTE format('CREATE TABLE archive.old_%s (id integer PRIMARY KEY, part_id integer REFERENCES shop.part_%s (id))',
      lpad(i::text, 2, '0'), lpad((i % 3 + 1)::text, 3, '0'));
  END LOOP;
  -- One column in foreign keys to two tables.
  ALTER TABLE archive.old_30 ADD FOREIGN KEY (part_id) REFERENCES archive.old_29 (id);
END $$;
