-- Soums/districts ranked by risk for one period, with names and the explanation headline.
-- @param period VARCHAR = 2024
-- @param limit INTEGER = 20
SELECT r.au2, r.au1_name, r.au2_name, r.period, round(r.risk, 2) AS risk, r.n_signals, e.headline
FROM risk r
LEFT JOIN explanations e USING (au2, period)
WHERE r.period = $period AND isfinite(r.risk)
ORDER BY r.risk DESC, r.au2
LIMIT $limit
