-- Ordinary queries, with made-up names, that Glint should find every condition in.

SELECT toStartOfMonth(created_at) AS month, sum(total) AS sales FROM orders WHERE created_at >= now() - INTERVAL 12 MONTH AND status = 'paid' GROUP BY month ORDER BY month;

SELECT toStartOfMonth(o.created_at, 'Asia/Kuwait') AS month, sum(o.total) FROM shop.orders AS o FINAL PREWHERE o.store_id = 3 WHERE (o.status) = 'paid' AND o.created_at BETWEEN '2026-01-01' AND '2026-06-30' GROUP BY month ORDER BY month NULLS LAST;

WITH paid AS (SELECT * FROM orders WHERE status IN ('paid', 'refunded') AND deleted_at IS NULL) SELECT date_trunc('week', created_at) AS week, countIf(status = 'refunded') / count() AS rate FROM paid WHERE created_at >= today() - 90 GROUP BY week HAVING count() > 10 ORDER BY week ASC;

SELECT country, uniqExact(customer_id) AS customers, quantile(0.95)(total) AS p95 FROM orders LEFT JOIN customers AS c ON orders.customer_id = c.id AND c.active WHERE c.country NOT IN ('US', 'CA') OR (c.country = 'KW' AND total > 100) GROUP BY country ORDER BY customers DESC LIMIT 10;

SELECT toDate(created_at) AS day, count() AS n FROM events WHERE day >= '2026-01-01' AND day < '2026-02-01' AND event = 'signup' GROUP BY day ORDER BY day WITH FILL FROM toDate('2026-01-01') TO toDate('2026-02-01') STEP 1;

SELECT product, sum(qty) AS q FROM items WHERE NOT (is_test OR is_deleted) AND price * qty >= 10.50 AND product ILIKE '%shoe%' GROUP BY product WITH TOTALS ORDER BY q DESC LIMIT 20 SETTINGS max_threads = 4, join_use_nulls = 1;

SELECT product, region, sum(qty) FROM items WHERE sold_at >= toStartOfYear(now()) GROUP BY ROLLUP(product, region);

SELECT product, region, sum(qty) FROM items WHERE sold_at >= toStartOfYear(now()) GROUP BY product, region WITH CUBE;

SELECT product, region, sum(qty) FROM items GROUP BY GROUPING SETS ((product), (region), ()) ORDER BY 1 NULLS FIRST;

SELECT day, revenue, sum(revenue) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW) AS week FROM (SELECT toDate(ts) AS day, sum(amount) AS revenue FROM payments WHERE ts >= subtractDays(now(), 60) AND currency = 'KWD' GROUP BY day) ORDER BY day;

SELECT *, row_number() OVER w AS rn FROM orders WHERE created_at > yesterday() WINDOW w AS (PARTITION BY customer_id ORDER BY created_at DESC) QUALIFY rn = 1 ORDER BY id;

SELECT customer_id, argMax(status, updated_at) AS status FROM orders GROUP BY customer_id HAVING status = 'active' AND max(updated_at) >= now() - toIntervalDay(30);

SELECT toHour(ts) AS h, avg(ms) FROM requests WHERE ts >= now() - INTERVAL 1 DAY AND path LIKE '/api/%' AND code >= 500 GROUP BY h ORDER BY h;

SELECT toStartOfInterval(ts, INTERVAL 15 MINUTE) AS t, count() FROM requests WHERE ts >= toDateTime('2026-01-01 00:00:00', 'UTC') AND ts < toDateTime('2026-01-02 00:00:00', 'UTC') GROUP BY t ORDER BY t;

SELECT tag, count() FROM posts ARRAY JOIN tags AS tag WHERE tag != '' AND published = true GROUP BY tag ORDER BY count() DESC LIMIT 5 BY tag LIMIT 50;

SELECT tag, count() FROM posts LEFT ARRAY JOIN tags AS tag WHERE has(tags, 'news') AND length(tags) > 1 GROUP BY tag;

SELECT if(total > 100, 'big', 'small') AS size, count() FROM orders WHERE created_at >= toMonday(now()) GROUP BY size;

SELECT CASE WHEN total > 100 THEN 'big' WHEN total > 10 THEN 'mid' ELSE 'small' END AS size, count() FROM orders WHERE CASE WHEN region = 'x' THEN 1 ELSE 0 END = 1 AND paid GROUP BY size;

SELECT toYYYYMM(created_at) AS ym, sumIf(total, status = 'paid') FROM orders WHERE toYYYYMM(created_at) = 202612 GROUP BY ym;

SELECT u.name, sum(o.total) AS spend FROM orders o ANY LEFT JOIN users u USING (user_id) WHERE o.created_at >= '2026-01-01'::Date AND u.plan IN (SELECT plan FROM plans WHERE paid = 1) GROUP BY u.name ORDER BY spend DESC;

SELECT count() FROM orders AS o ASOF JOIN rates AS r ON o.currency = r.currency AND o.created_at >= r.ts WHERE r.rate > 0;

SELECT count() FROM a GLOBAL ANY LEFT JOIN b ON a.id = b.id WHERE a.x GLOBAL IN (SELECT x FROM c);

SELECT JSONExtractString(props, 'utm_source') AS source, count() FROM events WHERE JSONExtractString(props, 'utm_source') = 'google' AND ts > now() - INTERVAL '7 days' GROUP BY source;

SELECT props['utm_source'] AS source, count() FROM events WHERE props['utm_source'] = 'google' AND props['utm_medium'] IN ('cpc', 'email') GROUP BY source;

SELECT event.name, count() FROM events WHERE event.name = 'x' AND point.1 > 3 GROUP BY event.name;

SELECT data.user.id, count() FROM logs WHERE data.user.plan::String = 'pro' AND data.n.:Int64 > 3 GROUP BY data.user.id;

SELECT windowFunnel(86400)(ts, event = 'view', event = 'cart', event = 'buy') AS level, count() FROM events WHERE ts >= '2026-01-01' AND ts < '2026-02-01' GROUP BY level ORDER BY level;

SELECT retention(event = 'signup', event = 'login') AS r FROM events WHERE date IN ('2026-01-01', '2026-01-02') GROUP BY user_id;

SELECT date, groupArray((product, n)) FROM (SELECT date, product, count() AS n FROM s WHERE date > today() - 7 GROUP BY date, product ORDER BY n DESC LIMIT 3 BY date) GROUP BY date;

SELECT 'a' AS k, count() FROM a WHERE x = 1 UNION ALL SELECT 'b', count() FROM b WHERE x = 2 AND y = 3 ORDER BY k;

SELECT id FROM a WHERE x = 1 UNION DISTINCT SELECT id FROM b WHERE y = 2;

SELECT id FROM a WHERE x = 1 EXCEPT SELECT id FROM b WHERE y = 2;

FROM orders SELECT status, count() WHERE created_at >= today() - 7 GROUP BY status;

SELECT status, count() FROM orders WHERE created_at >= today() - INTERVAL 1 WEEK GROUP BY ALL ORDER BY ALL;

WITH toDate('2026-01-01') AS since, 0.05 AS vat SELECT sum(total * (1 + vat)) FROM orders WHERE created_at >= since AND status = 'paid';

WITH (SELECT max(day) FROM sales) AS last_day SELECT sum(total) FROM sales WHERE day = last_day;

WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t WHERE n < 10) SELECT sum(n) FROM t WHERE n > 2;

SELECT number AS n FROM numbers(10) WHERE n % 2 = 0 AND n BETWEEN 2 AND 8;

SELECT d.name, count() FROM orders o INNER JOIN dictionary('stores') d ON o.store_id = d.id WHERE dictGet('stores', 'region', o.store_id) = 'north' GROUP BY d.name;

SELECT `order id`, "Total" FROM `my db`.`orders 2026` WHERE `order id` = 5 AND "Total" >= 1.5e3 AND `a``b` = 'it''s';

SELECT count() FROM orders WHERE name = 'O\'Brien' AND note != 'a AND b' /* status = 'x' AND */ AND city = 'Zürich' -- AND total > 1
 AND total > 5 ORDER BY 1;

SELECT count() FROM orders WHERE ((created_at >= '2026-01-01') AND (created_at < '2026-02-01')) AND ((status = 'paid'));

SELECT count() FROM orders WHERE a = 1 AND b = 2 OR c = 3;

SELECT count() FROM orders WHERE a = 1 OR b = 2 AND c = 3;

SELECT count() FROM orders WHERE NOT a = 1 AND b = 2;

SELECT count() FROM orders WHERE a = 1 AND NOT b = 2 AND c IS NOT NULL;

SELECT count() FROM orders WHERE a BETWEEN 1 AND 2 AND b NOT BETWEEN 3 AND 4;

SELECT count() FROM orders WHERE a = 1 AND b = 2 ? 1 : 0;

SELECT count() FROM orders WHERE x -> 1 AND a = 1;

SELECT count() FROM orders WHERE a IN (1, 2, 3) AND (b, c) IN ((1, 2), (3, 4)) AND d IN [1, 2];

SELECT count() FROM orders WHERE lower(trim(BOTH ' ' FROM email)) = 'a@b.c' AND extract(YEAR FROM created_at) = 2026;

SELECT count() FROM orders WHERE created_at >= DATE '2026-01-01' AND created_at < TIMESTAMP '2026-02-01 00:00:00';

SELECT count() FROM orders WHERE created_at >= date_sub(DAY, 30, now()) AND created_at < addMonths(toStartOfMonth(now()), 1);

SELECT count() FROM orders WHERE created_at >= dateSub(MONTH, 1, toStartOfMonth(now())) AND created_at < toStartOfMonth(now());

SELECT count() FROM orders WHERE dateDiff('day', created_at, now()) <= 30 AND total == 5;

SELECT DISTINCT ON (customer_id) customer_id, total FROM orders WHERE total > 0 ORDER BY customer_id, created_at DESC;

SELECT DISTINCT status FROM orders WHERE status <> '' LIMIT 10 OFFSET 5;

SELECT TOP 5 name FROM t WHERE x = 1;

SELECT * EXCEPT (secret) FROM users WHERE created_at > now() - INTERVAL 1 YEAR LIMIT 100;

SELECT * REPLACE (upper(name) AS name) FROM users WHERE active = 1;

SELECT COLUMNS('^m_') FROM metrics WHERE day = today();

SELECT * EXCEPT secret FROM users WHERE id = 1;

SELECT name FROM t ORDER BY name COLLATE 'en' DESC NULLS LAST LIMIT 10;

SELECT count() FROM t SAMPLE 0.1 WHERE x = 1;

SELECT count() FROM t SAMPLE 1/10 OFFSET 1/2 WHERE x = 1;

SELECT count() FROM s3('https://x/y.parquet') WHERE a = 1;

SELECT a, b FROM (SELECT 1, 2) AS t(a, b) WHERE a = 1;

SELECT x FROM (SELECT 1 AS x) AS t WHERE t.x = 1 ORDER BY x LIMIT 1 WITH TIES;

SELECT count() FROM a JOIN b ON a.id = b.id JOIN c ON b.id = c.id AND c.kind = 'x' WHERE a.t >= now() - INTERVAL 5 MINUTE AND b.s = 'q';

SELECT count() FROM a, b WHERE a.id = b.id AND a.day = '2026-01-01';

SELECT count() FROM a CROSS JOIN b WHERE a.x > b.y AND b.z IN ('q');

SELECT count() FROM a SEMI LEFT JOIN b ON a.id = b.id WHERE a.x = 1;

SELECT count() FROM a WHERE EXISTS (SELECT 1 FROM b WHERE b.id = a.id AND b.k = 2) AND a.z = 3;

SELECT count() FROM a WHERE x IS NOT DISTINCT FROM 3 AND y = 1;

SELECT count() FROM a WHERE x <=> NULL AND y = 1;

SELECT arrayMap(x -> x + 1, xs) AS ys, arrayFilter((x, y) -> x > y, a, b) FROM t WHERE arrayExists(x -> x = 1, xs) AND k = 2;

SELECT sum(x) FILTER (WHERE y = 1) AS s FROM t WHERE z = 1;

SELECT count(*) AS cnt, count(DISTINCT user_id) FROM t WHERE toDate(ts) = toDate(now()) AND user_id != 0;

SELECT formatDateTime(ts, '%Y-%m') AS m, count() FROM t WHERE ts >= parseDateTimeBestEffort('2026-01-01T00:00:00Z') GROUP BY m ORDER BY m;

SELECT toStartOfWeek(ts, 1) AS w, count() FROM t WHERE ts >= toStartOfWeek(now(), 1) GROUP BY w;

SELECT toString(id) AS id, round(avg(x), 2) FROM t WHERE id = toUUID('61f0c404-5cb3-11e7-907b-a6006ad3dba0') GROUP BY id;

SELECT a FROM t WHERE a > 0 ORDER BY a LIMIT 5, 10;

SELECT a FROM t WHERE a > 0 ORDER BY a OFFSET 5 ROWS FETCH FIRST 10 ROWS ONLY;

SELECT neighbor(x, -1) AS prev, -x AS neg FROM t WHERE x > -5 AND y = -1.5;

SELECT lagInFrame(x) OVER (PARTITION BY k ORDER BY t ASC ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) FROM t WHERE k = 1;

SELECT total, total / sum(total) OVER () AS share FROM t WHERE day = today() AND type = 'sale';

SELECT status, count() FROM orders WHERE date = '2026-01-01' AND `format` = 'x' AND key = 'k' AND value > 1 AND type = 't' AND name = 'n' AND year = 2026 AND id = 1 AND index = 1 AND user = 'x' GROUP BY status;

SELECT day AS date, view, source, comment FROM t WHERE view = 1 AND source = 'x' AND comment = '' AND timestamp >= '2026-01-01' AND first = 1 AND last = 2 AND order_type = 'x';

SELECT anyLast(price) AS close, max(price) AS high FROM trades WHERE symbol = 'A' AND ts >= now() - INTERVAL 1 HOUR GROUP BY toStartOfMinute(ts) HAVING high > 0;

SELECT a, sum(b) FROM t WHERE c = 1 GROUP BY a WITH ROLLUP WITH TOTALS HAVING sum(b) > 1 AND a != '' ORDER BY a ASC NULLS LAST;

SELECT multiIf(x > 1, 'a', x > 0, 'b', 'c') AS k, count() FROM t WHERE k = 'a' AND toStartOfDay(ts) >= toStartOfDay(now()) - INTERVAL 1 QUARTER GROUP BY k;

SELECT t.*, u.name FROM t LEFT JOIN u ON u.id = t.uid WHERE u.name IS NOT NULL AND t.flag = false;

SELECT sum(a) FROM t WHERE (a, b) = (1, 2) AND c = [1, 2] AND m = map('a', 1);

SELECT ts AT TIME ZONE 'Asia/Kuwait' FROM t WHERE ts > now() - INTERVAL 3 DAY;

SELECT cast(x AS Int32), CAST(y, 'String'), z::Decimal(10, 2) FROM t WHERE cast(x AS Int32) = 3 AND z::Decimal(10, 2) > 1.10;

WITH a AS (SELECT day, sum(x) AS x FROM t WHERE day >= today() - 30 GROUP BY day), b AS (SELECT day, sum(y) AS y FROM u WHERE day >= today() - 30 GROUP BY day) SELECT a.day, x / nullIf(y, 0) AS r FROM a FULL OUTER JOIN b ON a.day = b.day WHERE a.day != '1970-01-01' ORDER BY a.day;

WITH a AS MATERIALIZED (SELECT 1 AS x) SELECT * FROM a WHERE x = 1;

SELECT x FROM t WHERE x = 1 SETTINGS max_execution_time = 10, additional_table_filters = {'t': 'x > 0'};
