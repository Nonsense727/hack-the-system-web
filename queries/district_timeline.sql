-- Yearly risk history of one soum/district (use the au2 code from places).
-- @param au2 VARCHAR
SELECT period, round(risk, 2) AS risk, n_signals
FROM risk
WHERE au2 = $au2 AND length(period) = 4
ORDER BY period
