-- Face-to-face visits that end without an interview (nobody at home, a refusal at the door, an
-- appointment) are recorded as contact attempts, in the table of the telephone calls: the case's
-- final disposition, its attempts and the outcome rates then count both kinds the same way.
--   mode   'CATI': a call (every attempt made before this migration); 'CAPI': a visit, made on
--          the device that holds the case and sent when it syncs (its id is the device's).
ALTER TABLE dbo.call_attempts ADD mode nvarchar(8) NOT NULL
  CONSTRAINT cattempts_mode_df DEFAULT N'CATI'
  CONSTRAINT cattempts_mode_ck CHECK (mode IN (N'CATI', N'CAPI'));
--> statement-breakpoint
-- Three results that only a visit gives (AAPOR in-person codes): nobody at home (2.24), the
-- address not found (3.18) and an address that is not a home (4.50). The case dimension's list
-- of codes follows DISPOSITIONS in @wansurvey/schema (a test compares them).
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
  (N'NOBODY_HOME', '2.24', 'eligible_non_interview'),
  (N'NO_ANSWER', '3.13', 'unknown_eligibility'),
  (N'BUSY', '3.12', 'unknown_eligibility'),
  (N'ANSWERING_MACHINE', '3.14', 'unknown_eligibility'),
  (N'CALLBACK', '2.21', 'eligible_non_interview'),
  (N'NOT_STARTED', '3.10', 'unknown_eligibility'),
  (N'EMAIL_BOUNCED', '3.21', 'unknown_eligibility'),
  (N'ADDRESS_NOT_FOUND', '3.18', 'unknown_eligibility'),
  (N'WRONG_NUMBER', '4.41', 'not_eligible'),
  (N'DISCONNECTED', '4.31', 'not_eligible'),
  (N'NOT_A_DWELLING', '4.50', 'not_eligible'),
  (N'SCREENED_OUT', '4.70', 'not_eligible'),
  (N'QUOTA_FULL', '4.80', 'not_eligible'),
  (N'MISIDENTIFIED', '4.90', 'not_eligible'),
  (N'EXPIRED', '3.90', 'unknown_eligibility'),
  (N'FIELDWORK_CLOSED', '3.90', 'unknown_eligibility')
) r (resultado, codigo_aapor, grupo) ON r.resultado = c.disposition;
