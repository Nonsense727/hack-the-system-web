-- Flagged parcels of one soum/district as points (lon/lat) for custom maps; signal_id accepts SQL LIKE patterns.
-- @param au2 VARCHAR
-- @param period VARCHAR = 2024
-- @param signal_id VARCHAR = %
SELECT parcel_id, licence_code, signal_id, period, description, lon, lat
FROM flags
WHERE au2 = $au2 AND (period = $period OR starts_with(period, $period || '-'))
  AND signal_id LIKE $signal_id AND lon IS NOT NULL
ORDER BY signal_id, period, parcel_id
LIMIT 2000
