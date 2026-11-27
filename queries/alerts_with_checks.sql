-- Current alerts with the number of checks that are automatic, partial, or need a manual information request.
SELECT a.au2, a.au1_name, a.au2_name, a.period, a.signal_id, round(a.zscore, 2) AS zscore, a.sentence,
       count(c.check_id) FILTER (WHERE c.mode = 'auto') AS auto_checks,
       count(c.check_id) FILTER (WHERE c.mode = 'partial') AS partial_checks,
       count(c.check_id) FILTER (WHERE c.mode = 'manual') AS manual_requests
FROM alerts a
LEFT JOIN checks c ON c.au2 = a.au2 AND (c.period = a.period OR c.period = left(a.period, 4))
GROUP BY ALL
ORDER BY zscore DESC NULLS LAST, au2
