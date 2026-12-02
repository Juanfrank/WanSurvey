-- The read-only analysis user (DATABASE_READONLY_URL) reads the model through these views only,
-- `bi_lector_*`, and nothing else (readerStatements in migrate.ts grants them and refuses every
-- other table and view). The model spans every organisation and has no row-level security, so what
-- these views leave out no analyst can read by default:
--   - the answers to questions marked personal (and their "other, specify" text);
--   - the case's sample (`dim_caso.muestra`: the plain fields of the imported file);
--   - the device's position, the text of notes and the raw payload of paradata;
--   - the `fuente_*` views, which read the application's own tables.
-- The tables themselves stay as they were: the application's refresh and the SQL export read them,
-- and the database owner may grant them to a user who is allowed to see personal data.
-- The views have the owner of the tables, so the reader needs no permission on the tables.

-- The flat table is made by the refresh (SELECT INTO); a view needs it to exist. Made empty here on
-- a database never refreshed, with the columns the refresh gives it (the migrations run in a
-- transaction, which the refresh's lock needs).
IF OBJECT_ID(N'bi.plano_respuestas', N'U') IS NULL
  EXEC bi.refrescar_vista N'plano_respuestas';
--> statement-breakpoint
CREATE VIEW bi.lector_dim_organizacion AS
SELECT organizacion_id, organizacion, slug FROM bi.dim_organizacion;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_proyecto AS
SELECT proyecto_id, organizacion_id, proyecto_codigo, proyecto, proyecto_estado, zona_horaria,
       creado_en
FROM bi.dim_proyecto;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_instrumento AS
SELECT instrumento_id, proyecto_id, instrumento_tipo, instrumento, instrumento_estado
FROM bi.dim_instrumento;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_version AS
SELECT version_id, instrumento_id, version_numero, publicada_en, retirada_en, idioma
FROM bi.dim_version;
--> statement-breakpoint
-- Every question, personal ones too: the questionnaire is not personal data, only the answers are.
CREATE VIEW bi.lector_dim_pregunta AS
SELECT pregunta_id, version_id, variable, tipo, clase, pregunta, pregunta_i18n, lista, cadena, orden,
       personal
FROM bi.dim_pregunta;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_opcion AS
SELECT opcion_id, pregunta_id, codigo, etiqueta, etiqueta_i18n, especial, orden FROM bi.dim_opcion;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_fila AS
SELECT fila_id, pregunta_id, fila_codigo, fila, fila_i18n, orden FROM bi.dim_fila;
--> statement-breakpoint
-- The case without its sample (`muestra`): code, status, result and the design of the sample.
CREATE VIEW bi.lector_dim_caso AS
SELECT caso_id, proyecto_id, instrumento_id, caso_codigo, caso_estado, caso_resultado,
       rol_seleccion, estrato, prob_inclusion, peso_base
FROM bi.dim_caso;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_persona AS
SELECT persona_id, persona, equipos, organizacion_id FROM bi.dim_persona;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_fecha AS
SELECT fecha, anio, trimestre, mes, anio_mes, anio_iso, semana_iso, dia, dia_semana, dia_nombre, habil
FROM bi.dim_fecha;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_canal AS
SELECT canal, canal_nombre, instrumento_tipo FROM bi.dim_canal;
--> statement-breakpoint
CREATE VIEW bi.lector_dim_evento AS
SELECT tipo, evento, grupo FROM bi.dim_evento;
--> statement-breakpoint
CREATE VIEW bi.lector_fact_envio AS
SELECT envio_id, version_id, proyecto_id, caso_id, persona_id, canal, fecha, iniciado_en, enviado_en,
       estado, resultado, idioma, digitacion, en_muestra_revision, segundos_activos, segundos_totales,
       cara, referencia, completa, retrocesos, notas, pausas, advertencias, alertas, motivo_salida
FROM bi.fact_envio;
--> statement-breakpoint
-- The answers, without those to a personal question or to its "other, specify" box (`X_OTHER`).
CREATE VIEW bi.lector_fact_respuesta AS
SELECT r.respuesta_id, r.envio_id, r.pregunta_id, r.version_id, r.variable, r.opcion_id, r.fila_id,
       r.ruta, r.miembro, r.fila_codigo, r.posicion, r.valor, r.especial, r.especial_clase,
       r.valor_numero
FROM bi.fact_respuesta r
WHERE NOT EXISTS (
  SELECT 1 FROM bi.dim_pregunta pg
  WHERE pg.version_id = r.version_id AND pg.personal = 1
    AND (pg.pregunta_id = r.pregunta_id OR r.variable = pg.variable + N'_OTHER'));
--> statement-breakpoint
-- The paradata without the device's position (where the respondent lives), the text of notes
-- (free text about the respondent) and the raw payload, which holds both.
CREATE VIEW bi.lector_fact_paradato AS
SELECT paradato_id, envio_id, version_id, tipo, en, fecha, dispositivo, secuencia, ms_monotono,
       clave_posicion, pregunta_id, variable, ruta, destino, segundos, momento
FROM bi.fact_paradato;
--> statement-breakpoint
CREATE VIEW bi.lector_plano_respuestas AS
SELECT p.organizacion, p.proyecto_codigo, p.proyecto, p.instrumento_tipo, p.instrumento,
       p.version_numero, p.envio_id, p.caso_codigo, p.entrevistador, p.equipos, p.canal,
       p.canal_nombre, p.estado, p.resultado, p.completa, p.fecha, p.anio, p.mes, p.anio_mes,
       p.semana_iso, p.dia_nombre, p.enviado_en, p.segundos_activos, p.cara, p.referencia,
       p.retrocesos, p.notas, p.pausas, p.advertencias, p.alertas, p.motivo_salida, p.variable,
       p.pregunta, p.pregunta_tipo, p.lista, p.ruta, p.miembro, p.fila, p.posicion, p.codigo,
       p.respuesta, p.respuesta_especial, p.valor_numero, p.pregunta_orden, p.opcion_orden
FROM bi.plano_respuestas p
WHERE ISNULL(p.personal, 0) = 0
  AND NOT EXISTS (
    SELECT 1 FROM bi.fact_envio e
    JOIN bi.dim_pregunta pg ON pg.version_id = e.version_id
    WHERE e.envio_id = p.envio_id AND pg.personal = 1 AND p.variable = pg.variable + N'_OTHER');
--> statement-breakpoint
-- Erasure (a data subject's request, or the end of the retention period) also removes where the
-- interview took place: the coordinates and accuracy of the `gps` paradata (written at the start
-- and the end of a face-to-face interview), the location of the respondent's home. When it was
-- taken (`when`) and an error the device gave stay. The analysis model reads them from here at its
-- next refresh, which the erasure asks for at once.
ALTER PROCEDURE dbo.erase_interview_history @interview uniqueidentifier, @variables nvarchar(max)
  WITH EXECUTE AS OWNER
AS
BEGIN
  SET NOCOUNT ON;
  DECLARE @tenant uniqueidentifier = TRY_CAST(SESSION_CONTEXT(N'tenant_id') AS uniqueidentifier);
  IF @tenant IS NULL THROW 50032, 'no organisation in context', 1;
  EXEC sp_set_session_context N'erasing', 1;
  UPDATE e SET old_value = NULL, new_value = NULL
  FROM dbo.interview_answer_events e
  WHERE e.interview_id = @interview AND e.tenant_id = @tenant
    AND (CASE WHEN CHARINDEX(N'.', REVERSE(e.variable)) > 0
              THEN RIGHT(e.variable, CHARINDEX(N'.', REVERSE(e.variable)) - 1)
              ELSE e.variable END)
        IN (SELECT j.[value] COLLATE DATABASE_DEFAULT FROM OPENJSON(@variables) j);
  UPDATE p SET payload = JSON_MODIFY(p.payload, N'$.text', NULL)
  FROM dbo.interview_paradata p
  WHERE p.interview_id = @interview AND p.tenant_id = @tenant AND p.type = N'note_added';
  UPDATE p SET payload = JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(p.payload,
      N'$.lat', NULL), N'$.lng', NULL), N'$.accuracy', NULL)
  FROM dbo.interview_paradata p
  WHERE p.interview_id = @interview AND p.tenant_id = @tenant AND p.type = N'gps'
    AND ISJSON(p.payload) = 1;
  EXEC sp_set_session_context N'erasing', NULL;
END;
