-- Published base valuation (₮) of land handed out as one-time free privatisation, per soum/district and decision year.
-- @param min_parcels INTEGER = 5
SELECT d.au2, p.au1_name, p.au2_name, left(d.decision_date, 4) AS year, count(*) AS parcels,
       round(sum(d.auction_start_price)) AS value_mnt, count(*) FILTER (WHERE d.repeat_free) AS repeat_free
FROM parcel_details d
LEFT JOIN places p USING (au2)
WHERE d.app_type_code = 1 AND d.decision_date IS NOT NULL
GROUP BY d.au2, p.au1_name, p.au2_name, year
HAVING count(*) >= $min_parcels
ORDER BY value_mnt DESC
