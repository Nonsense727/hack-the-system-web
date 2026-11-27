-- Responsible officers ranked by how many of their parcels are already flagged by other signals, with workload, value, land use, licences and company links.
-- @param min_parcels INTEGER = 10
-- @param limit INTEGER = 50
SELECT o.officer, o.au2, p.au1_name, p.au2_name, o.parcels, o.decisions, o.max_parcels_day, o.busiest_day,
       round(o.value_mnt) AS value_mnt, o.high_value_share, o.high_use_share, o.in_licence_share,
       o.noncompetitive_share, o.before_app_share, o.flagged_share, o.repeat_free,
       o.licence_holder_parcels, o.contractor_parcels, o.risky_company_parcels, o.companies, o.licences
FROM officers o
LEFT JOIN places p USING (au2)
WHERE o.parcels >= $min_parcels
ORDER BY o.flagged_share DESC, o.parcels DESC
LIMIT $limit
