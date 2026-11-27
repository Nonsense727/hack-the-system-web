-- Responsible officers ranked by the share of decisions made before the application was registered (S14), with workload and value.
-- @param min_decisions INTEGER = 10
-- @param limit INTEGER = 50
SELECT o.officer, o.au2, p.au1_name, p.au2_name, o.decisions, o.before_app, o.before_app_share,
       o.repeat_free, o.noncompetitive, o.noncompetitive_share, o.free_privatisations,
       round(o.value_mnt) AS value_mnt, o.first_decision, o.last_decision
FROM officers o
LEFT JOIN places p USING (au2)
WHERE o.decisions >= $min_decisions
ORDER BY o.before_app_share DESC, o.decisions DESC
LIMIT $limit
