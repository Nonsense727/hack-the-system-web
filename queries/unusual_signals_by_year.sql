-- How many soums/districts show each signal strongly (z-score at or above min_z), per year.
-- @param min_z DOUBLE = 3
SELECT left(period, 4) AS year, signal_id, count(DISTINCT au2) AS districts, count(*) AS measurements
FROM signals
WHERE zscore >= $min_z AND regexp_full_match(period, '[0-9]{4}(-[0-9]{2})?')
GROUP BY year, signal_id
ORDER BY year, districts DESC
