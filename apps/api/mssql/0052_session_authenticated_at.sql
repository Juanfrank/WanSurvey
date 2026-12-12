-- When the person last proved who they are in this session: their password (and code, when
-- they have one) or Microsoft's sign-in (the ID token's `auth_time`). Sensitive actions (the
-- sign-in settings, API keys, webhooks, roles, exports with personal data) want it recent
-- (`RequireRecentAuth`); older, the person signs in again in a dialog and the action goes on.
-- NULL: not known (a session opened before this column, or a Microsoft token without
-- `auth_time`): the first sensitive action asks for it.
ALTER TABLE sessions ADD authenticated_at datetimeoffset(3) NULL;
