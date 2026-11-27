-- Aimag-level summary for one period: districts with a score, mean and maximum district risk.
-- @param period VARCHAR = 2024
SELECT au1, au1_name, count(*) AS districts, round(avg(risk), 2) AS mean_risk, round(max(risk), 2) AS max_risk
FROM risk
WHERE period = $period AND isfinite(risk)
GROUP BY au1, au1_name
ORDER BY max_risk DESC
