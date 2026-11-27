-- Parcels whose decision is dated before the application was registered; au2 accepts LIKE patterns (e.g. 062% for one aimag).
-- @param au2 VARCHAR = %
-- @param limit INTEGER = 500
SELECT d.parcel_id, d.au2, p.au2_name, d.app_type, d.app_registered, d.decision_date, d.days_decision_after_app,
       d.decision_no, d.officer, d.auction_start_price
FROM parcel_details d
LEFT JOIN places p USING (au2)
WHERE d.days_decision_after_app < 0 AND d.au2 LIKE $au2
ORDER BY d.days_decision_after_app, d.decision_date DESC
LIMIT $limit
