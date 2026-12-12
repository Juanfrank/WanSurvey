-- Final dispositions after the AAPOR hierarchy (`finalDisposition` in @wansurvey/schema). A case
-- closed by its deadline, by its questionnaire being completed or by running out of call attempts
-- now keeps the most informative result of its history (a refusal stays a refusal, a partial
-- interview a partial) instead of EXPIRED, FIELDWORK_CLOSED or NON_CONTACT, so how it was closed
-- is kept apart, for reopening it:
--   closure   'expired', 'fieldwork_closed' or 'attempts_exhausted'; NULL: closed by its result
--             (an interview, a final call outcome) or still open.
ALTER TABLE dbo.cases ADD closure nvarchar(32) NULL;
--> statement-breakpoint
-- Until now the result said how: those three results were only ever written by these closings.
UPDATE dbo.cases SET closure = CASE disposition
    WHEN N'EXPIRED' THEN N'expired'
    WHEN N'FIELDWORK_CLOSED' THEN N'fieldwork_closed'
    ELSE N'attempts_exhausted' END
WHERE status = N'finalised' AND disposition IN (N'EXPIRED', N'FIELDWORK_CLOSED', N'NON_CONTACT');
--> statement-breakpoint
-- The case dimension of the analysis model gets the AAPOR code and group of its result, whether
-- that result is final, and how the case was closed. The codes are those of DISPOSITIONS in
-- @wansurvey/schema (a test compares them). New columns go last, after `muestra`: the refresh
-- copies the source view into the table column by column (SELECT *).
CREATE OR ALTER VIEW bi.fuente_dim_caso AS
SELECT c.id AS caso_id, c.project_id AS proyecto_id, c.questionnaire_id AS instrumento_id,
       c.external_id AS caso_codigo, c.status AS caso_estado, c.disposition AS caso_resultado,
       c.selection_role AS rol_seleccion, fu.stratum AS estrato,
       c.inclusion_prob AS prob_inclusion, c.base_weight AS peso_base, c.[sample] AS muestra,
       CAST(r.codigo_aapor AS varchar(8)) AS resultado_aapor,
       CAST(r.grupo AS varchar(32)) AS resultado_grupo,
       CAST(CASE WHEN c.status = N'finalised' THEN 1 ELSE 0 END AS bit) AS resultado_final,
       CAST(c.closure AS nvarchar(32)) AS cierre
FROM dbo.cases c
LEFT JOIN dbo.frame_units fu ON fu.id = c.frame_unit_id
LEFT JOIN (VALUES
  (N'COMPLETE', '1.1', 'interview'),
  (N'PARTIAL', '1.2', 'interview'),
  (N'REFUSAL', '2.11', 'eligible_non_interview'),
  (N'BREAK_OFF', '2.12', 'eligible_non_interview'),
  (N'NON_CONTACT', '2.20', 'eligible_non_interview'),
  (N'RESPONDENT_UNAVAILABLE', '2.21', 'eligible_non_interview'),
  (N'LANGUAGE_BARRIER', '2.33', 'eligible_non_interview'),
  (N'NO_ANSWER', '3.13', 'unknown_eligibility'),
  (N'BUSY', '3.12', 'unknown_eligibility'),
  (N'ANSWERING_MACHINE', '3.14', 'unknown_eligibility'),
  (N'CALLBACK', '2.21', 'eligible_non_interview'),
  (N'NOT_STARTED', '3.10', 'unknown_eligibility'),
  (N'EMAIL_BOUNCED', '3.21', 'unknown_eligibility'),
  (N'WRONG_NUMBER', '4.41', 'not_eligible'),
  (N'DISCONNECTED', '4.31', 'not_eligible'),
  (N'SCREENED_OUT', '4.70', 'not_eligible'),
  (N'QUOTA_FULL', '4.80', 'not_eligible'),
  (N'MISIDENTIFIED', '4.90', 'not_eligible'),
  (N'EXPIRED', '3.90', 'unknown_eligibility'),
  (N'FIELDWORK_CLOSED', '3.90', 'unknown_eligibility')
) r (resultado, codigo_aapor, grupo) ON r.resultado = c.disposition;
--> statement-breakpoint
ALTER TABLE bi.dim_caso ADD
  resultado_aapor varchar(8) NULL,
  resultado_grupo varchar(32) NULL,
  resultado_final bit NULL,
  cierre nvarchar(32) NULL;
--> statement-breakpoint
CREATE OR ALTER VIEW bi.lector_dim_caso AS
SELECT caso_id, proyecto_id, instrumento_id, caso_codigo, caso_estado, caso_resultado,
       rol_seleccion, estrato, prob_inclusion, peso_base, resultado_aapor, resultado_grupo,
       resultado_final, cierre
FROM bi.dim_caso;
