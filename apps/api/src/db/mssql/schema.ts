import type { ColumnType, Generated } from 'kysely';

/** When a column is read, and what it takes when written (datetimeoffset comes back as a Date). */
type Instant = ColumnType<Date, Date | string | undefined, Date | string>;
/** A nullable instant. */
type InstantOrNull = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;
/**
 * A datetimeoffset (or a date, read at midnight UTC) with no default: the writer gives it, as a
 * Date or an ISO string.
 */
type Given = ColumnType<Date, Date | string, Date | string>;
/** JSON kept as text (ISJSON-checked), as the driver returns it. */
type JsonText = ColumnType<string, string | undefined, string>;
/** JSON text with no default: the writer gives it. */
type JsonGiven = ColumnType<string, string, string>;

/**
 * The tables of the schema the code reads and writes through Kysely (migrations in `mssql/`).
 */
export interface MssqlSchema {
  tenants: {
    id: string;
    name: string;
    slug: string;
    plan: Generated<string>;
    settings: JsonText;
    branding: JsonText;
    role_permissions: JsonText;
    /** Regional format (BCP 47); null follows the language. */
    format_locale: string | null;
    /** The organisation logo's description (alt text); null without a logo. */
    logo_alt: string | null;
    logo_updated_at: InstantOrNull;
    created_at: Instant;
  };
  /** The organisation's logo image (one per organisation). */
  tenant_logos: {
    tenant_id: string;
    content_type: string;
    image: Buffer;
    updated_at: Instant;
  };
  users: {
    id: string;
    email: string;
    name: string;
    first_name: string | null;
    phone: string | null;
    languages: JsonText;
    status: Generated<string>;
    password_hash: string | null;
    totp_secret_enc: string | null;
    totp_enabled: Generated<boolean>;
    /** bigint: the driver returns it as a string. */
    totp_last_step: ColumnType<string | null, number | string | null, number | string | null>;
    /** The version of the terms of use this person accepted, and when. */
    terms_version: number | null;
    terms_accepted_at: Instant | null;
    failed_logins: Generated<number>;
    locked_until: InstantOrNull;
    last_tenant_id: string | null;
    created_at: Instant;
  };
  tenant_members: {
    id: string;
    tenant_id: string;
    user_id: string;
    status: Generated<string>;
    id_code: string | null;
    phone_extension: string | null;
    created_at: Instant;
    deactivated_at: InstantOrNull;
  };
  sessions: {
    id: string;
    tenant_id: string;
    user_id: string;
    token_hash: string;
    csrf_token: string;
    mfa_state: string;
    mfa_method: string | null;
    auth_method: Generated<string>;
    idp_tenant: string | null;
    ip: string | null;
    user_agent: string | null;
    created_at: Instant;
    last_seen_at: Instant;
    expires_at: Given;
    revoked_at: InstantOrNull;
    authenticated_at: InstantOrNull;
  };
  user_tokens: {
    id: string;
    tenant_id: string | null;
    user_id: string;
    purpose: string;
    token_hash: string;
    expires_at: Given;
    used_at: InstantOrNull;
    created_at: Instant;
  };
  tenant_sso: {
    tenant_id: string;
    provider: Generated<string>;
    entra_tenant_id: string;
    client_id: string;
    client_secret_enc: string | null;
    enabled: Generated<boolean>;
    enforce_sso: Generated<boolean>;
    auto_provision: Generated<boolean>;
    allowed_domains: JsonText;
    updated_at: Instant;
  };
  user_identities: {
    id: string;
    user_id: string;
    provider: string;
    issuer: string;
    subject: string;
    created_at: Instant;
  };
  project_logos: {
    project_id: string;
    tenant_id: string;
    content_type: string;
    image: Buffer;
    updated_at: Instant;
  };
  projects: {
    id: string;
    tenant_id: string;
    name: string;
    code: string;
    status: Generated<string>;
    modes_enabled: JsonText;
    timezone: Generated<string>;
    languages: JsonText;
    settings: JsonText;
    logo_updated_at: InstantOrNull;
    closed_at: InstantOrNull;
    created_at: Instant;
  };
  memberships: {
    id: string;
    tenant_id: string;
    user_id: string;
    role: string;
    project_id: string | null;
    scope_key: Generated<string>;
    created_at: Instant;
  };
  audit_log: {
    id: string;
    tenant_id: string;
    actor_user_id: string | null;
    action: string;
    target_type: string | null;
    target_id: string | null;
    ip: string | null;
    user_agent: string | null;
    details: JsonText;
    at: Generated<Date>;
    /** Computed by the database (0031), in lower case: what the project and case filters read. */
    target_ref: ColumnType<string | null, never, never>;
    project_ref: ColumnType<string | null, never, never>;
    case_ref: ColumnType<string | null, never, never>;
    case_external_ref: ColumnType<string | null, never, never>;
  };
  questionnaires: {
    id: string;
    tenant_id: string;
    project_id: string;
    name: string;
    draft: JsonGiven;
    draft_revision: Generated<number>;
    state: Generated<string>;
    state_changed_at: InstantOrNull;
    successor_id: string | null;
    updated_by: string | null;
    updated_at: Instant;
    created_at: Instant;
  };
  questionnaire_versions: {
    id: string;
    tenant_id: string;
    questionnaire_id: string;
    version: number;
    status: Generated<string>;
    definition: JsonGiven;
    compiled: JsonGiven;
    hash: string;
    mapping: string | null;
    published_by: string | null;
    published_at: Instant;
    retired_at: InstantOrNull;
  };
  questionnaire_scenarios: {
    id: string;
    tenant_id: string;
    questionnaire_id: string;
    name: string;
    scenario: JsonGiven;
    created_by: string | null;
    updated_at: Instant;
  };
  questionnaire_comments: {
    id: string;
    tenant_id: string;
    questionnaire_id: string;
    item_id: string | null;
    parent_id: string | null;
    author_id: string;
    body: string;
    resolved_at: InstantOrNull;
    resolved_by: string | null;
    created_at: Instant;
    updated_at: Instant;
  };
  questionnaire_presence: {
    tenant_id: string;
    questionnaire_id: string;
    user_id: string;
    item_id: string | null;
    last_seen: Instant;
  };
  library_items: {
    id: string;
    tenant_id: string;
    name: string;
    description: string | null;
    tags: JsonText;
    content: string;
    languages: string;
    created_by: string | null;
    created_at: Instant;
    updated_at: Instant;
  };
  sample_fields: {
    id: string;
    tenant_id: string;
    project_id: string;
    name: string;
    label: string | null;
    type: Generated<string>;
    pii: Generated<boolean>;
    position: Generated<number>;
  };
  cases: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string | null;
    external_id: string;
    sample: JsonText;
    sample_pii: string | null;
    sample_pii_index: string | null;
    anonymised_at: InstantOrNull;
    status: Generated<string>;
    disposition: string | null;
    priority: Generated<number>;
    mode_preference: string | null;
    assigned_to: string | null;
    assigned_at: InstantOrNull;
    import_id: string | null;
    attempts: Generated<number>;
    last_attempt_at: InstantOrNull;
    next_contact_at: InstantOrNull;
    callback_user_id: string | null;
    queue_pin_user_id: string | null;
    call_lock_user_id: string | null;
    call_lock_until: InstantOrNull;
    checked_out_device: string | null;
    checked_out_by: string | null;
    checked_out_at: InstantOrNull;
    device_version_id: string | null;
    frame_unit_id: string | null;
    selection_role: string | null;
    substitute_for: string | null;
    inclusion_prob: number | null;
    base_weight: number | null;
    due_at: InstantOrNull;
    due_anchor: InstantOrNull;
    due_rule: string | null;
    due_restart_at: InstantOrNull;
    /** How a case closed without a result of its own (0050): expired, fieldwork_closed, attempts_exhausted. */
    closure: string | null;
    created_at: Instant;
    updated_at: Instant;
  };
  contacts: {
    id: string;
    tenant_id: string;
    case_id: string;
    type: string;
    /** Sealed (`contactSeal`), or plain from before 0041 until the `pii.encrypt` job runs. */
    value: string;
    value_hash: Generated<string | null>;
    label: string | null;
    consent: JsonText;
    valid: Generated<boolean>;
    lat: number | null;
    lng: number | null;
    geocode_quality: string | null;
    geocoded_at: InstantOrNull;
    created_at: Instant;
  };
  case_events: {
    id: string;
    tenant_id: string;
    case_id: string;
    type: string;
    details: JsonText;
    actor_user_id: string | null;
    at: Instant;
  };
  assignments: {
    id: string;
    tenant_id: string;
    project_id: string;
    user_id: string;
    questionnaire_id: string | null;
    kind: string;
    name: string | null;
    filter: string | null;
    quota: number | null;
    active: Generated<boolean>;
    created_by: string | null;
    created_at: Instant;
  };
  sample_imports: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string | null;
    file_name: string;
    size: number;
    sha256: string;
    headers: JsonText;
    mapping: string | null;
    status: Generated<string>;
    report: string | null;
    rows: Generated<number>;
    target: Generated<string>;
    source_label: string | null;
    uploaded_by: string | null;
    created_at: Instant;
    committed_at: InstantOrNull;
  };
  sample_import_rows: {
    tenant_id: string;
    import_id: string;
    row_no: number;
    /** The imported row, sealed (`contactSeal`), or plain JSON from before 0041. */
    data: string;
  };
  sampling_plans: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string | null;
    source: JsonText;
    design: JsonText;
    size: JsonText;
    eligibility: string | null;
    exclusions: string | null;
    quotas: JsonText;
    substitution: JsonText;
    cross_checks: JsonText;
    seed: string;
    status: Generated<string>;
    result: string | null;
    selected_at: InstantOrNull;
    selected_by: string | null;
    updated_at: Instant;
    updated_by: string | null;
  };
  frame_units: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string | null;
    external_id: string;
    source_label: string | null;
    sample: JsonText;
    sample_pii: string | null;
    /** The JSON list, sealed (`contactSeal`); '[]' or plain JSON from before 0041 (no ISJSON since). */
    contacts: Generated<string>;
    import_id: string | null;
    eligible: Generated<boolean>;
    exclusion: string | null;
    role: string | null;
    release_order: number | null;
    released_at: InstantOrNull;
    inclusion_prob: number | null;
    base_weight: number | null;
    stratum: string | null;
    case_id: string | null;
    created_at: Instant;
  };
  interviewer_goals: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string | null;
    user_id: string | null;
    frequency: Generated<string>;
    /** Dates, written as 'YYYY-MM-DD' (the raw reads CONVERT them back to that text). */
    starts_on: Given;
    ends_on: Given;
    target: number;
    created_by: string | null;
    created_at: Instant;
  };
  interviews: {
    id: string;
    tenant_id: string;
    project_id: string;
    case_id: string | null;
    questionnaire_version_id: string;
    mode: string;
    interviewer_id: string | null;
    status: Generated<string>;
    disposition: string | null;
    language: string;
    context: JsonText;
    state: JsonText;
    answers: JsonText;
    state_version: Generated<number>;
    state_device: string | null;
    position: string | null;
    device_id: string;
    started_at: Instant;
    ended_at: InstantOrNull;
    exit_reason: string | null;
    exit_note: string | null;
    entry_pass: Generated<number>;
    active_ms: Generated<number>;
    total_ms: Generated<number>;
    flags: JsonText;
    sampled: Generated<boolean>;
    submitted_at: InstantOrNull;
    submissions: Generated<number>;
    reviewed_by: string | null;
    reviewed_at: InstantOrNull;
    updated_at: Instant;
  };
  interview_devices: {
    tenant_id: string;
    interview_id: string;
    device_id: string;
    last_seq: Generated<number>;
    updated_at: Instant;
  };
  device_syncs: {
    tenant_id: string;
    project_id: string;
    user_id: string;
    device_id: string;
    synced_at: Instant;
  };
  device_revocations: {
    tenant_id: string;
    device_id: string;
    user_id: string;
    revoked_by: string;
    revoked_at: Instant;
    wiped_at: Instant | null;
  };
  analysis_inputs: {
    tenant_id: string;
    project_id: string;
    changed_at: Instant;
  };
  job_schedule_runs: {
    name: string;
    last_run_at: Given;
  };
  geocode_jobs: {
    tenant_id: string;
    project_id: string;
    run_id: string;
    total: number;
    done: Generated<number>;
    found: Generated<number>;
    not_found: Generated<number>;
    failed: Generated<number>;
    error: string | null;
    started_at: Instant;
    heartbeat_at: Instant;
    finished_at: InstantOrNull;
  };
  idempotency_keys: {
    tenant_id: string;
    user_id: string;
    idempotency_key: string;
    fingerprint: string;
    response: string | null;
    created_at: Instant;
    expires_at: Given;
  };
  interview_answer_events: {
    id: string;
    tenant_id: string;
    interview_id: string;
    device_id: string;
    seq: number;
    variable: string;
    old_value: string | null;
    new_value: string | null;
    at: Given;
    by_user_id: string | null;
    received_at: InstantOrNull;
    source: string;
    reason: string | null;
  };
  interview_paradata: {
    id: string;
    tenant_id: string;
    interview_id: string;
    device_id: string;
    seq: number;
    type: string;
    at: Given;
    monotonic_ms: number | null;
    payload: string;
  };
  call_attempts: {
    id: string;
    tenant_id: string;
    project_id: string;
    case_id: string;
    interviewer_id: string;
    contact_id: string | null;
    number_masked: string | null;
    started_at: Instant;
    ended_at: InstantOrNull;
    connected_ms: number | null;
    wrap_up_ms: number | null;
    outcome: string | null;
    disposition: string | null;
    callback_at: InstantOrNull;
    note: string | null;
    interview_id: string | null;
    /** 'CATI': a call; 'CAPI': a visit without an interview, recorded on a device. */
    mode: Generated<string>;
  };
  review_comments: {
    id: string;
    tenant_id: string;
    interview_id: string;
    variable: string | null;
    body: string;
    author_id: string;
    created_at: Instant;
    resolved_at: InstantOrNull;
  };
  open_codes: {
    id: string;
    tenant_id: string;
    project_id: string;
    variable: string;
    code: number;
    label: string;
    created_at: Instant;
  };
  coded_texts: {
    id: string;
    tenant_id: string;
    project_id: string;
    variable: string;
    text: string;
    code: number;
    coded_by: string | null;
    coded_at: Instant;
  };
  email_templates: {
    id: string;
    tenant_id: string;
    project_id: string;
    kind: string;
    language: string;
    subject: string;
    body: string;
    updated_by: string | null;
    updated_at: Instant;
  };
  waves: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string;
    name: string;
    status: Generated<string>;
    channel: Generated<string>;
    filter: string | null;
    reminder_days: JsonText;
    send_at: InstantOrNull;
    bounces_to_cati: Generated<boolean>;
    created_by: string | null;
    created_at: Instant;
    sent_at: InstantOrNull;
    links_expire_at: InstantOrNull;
  };
  invitations: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string;
    wave_id: string | null;
    case_id: string | null;
    /** The case's external id, copied when the link is made (0046): the order of a wave's links. */
    case_external_id: string | null;
    contact_id: string | null;
    /** Sealed (`contactSeal`), or plain from before 0041. */
    email: string | null;
    email_hash: Generated<string | null>;
    token_hash: string;
    token_enc: string;
    language: string;
    status: Generated<string>;
    send_attempts: Generated<number>;
    queued_at: Instant;
    sent_at: InstantOrNull;
    delivered_at: InstantOrNull;
    bounced_at: InstantOrNull;
    bounce_type: string | null;
    opened_at: InstantOrNull;
    clicked_at: InstantOrNull;
    started_at: InstantOrNull;
    completed_at: InstantOrNull;
    reminders_sent: Generated<number>;
    last_reminder_at: InstantOrNull;
    lease_until: InstantOrNull;
    /** The dispatcher run holding the lease (0044). */
    lease_owner: string | null;
    /** When the message being sent was first tried (0044); null between messages. */
    send_started_at: InstantOrNull;
    last_error: string | null;
    interview_id: string | null;
    expires_at: InstantOrNull;
    revoked_at: InstantOrNull;
    revoked_by: string | null;
  };
  suppressions: {
    id: string;
    tenant_id: string;
    /** Sealed (`contactSeal`), or plain from before 0041. */
    email: string;
    email_hash: Generated<string | null>;
    reason: string;
    created_at: Instant;
  };
  open_links: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string;
    slug: string;
    active: Generated<boolean>;
    created_at: Instant;
  };
  webhook_endpoints: {
    id: string;
    tenant_id: string;
    project_id: string | null;
    url: string;
    events: string;
    secret_enc: string;
    previous_secret_enc: string | null;
    previous_secret_until: InstantOrNull;
    enabled: Generated<boolean>;
    failure_streak: Generated<number>;
    disabled_reason: string | null;
    created_by: string;
    created_at: Instant;
  };
  webhook_deliveries: {
    id: string;
    tenant_id: string;
    endpoint_id: string;
    event_id: string;
    event: string;
    payload: string;
    status: Generated<string>;
    attempt: Generated<number>;
    next_attempt_at: Instant;
    claimed_until: InstantOrNull;
    last_status_code: number | null;
    last_error: string | null;
    duration_ms: number | null;
    created_at: Instant;
    delivered_at: InstantOrNull;
  };
  interview_audio: {
    id: string;
    tenant_id: string;
    project_id: string;
    interview_id: string;
    segment: number;
    storage_key: string;
    content_type: string;
    bytes: number;
    duration_ms: number;
    sha256: string;
    uploaded_at: Instant;
  };
  push_subscriptions: {
    id: string;
    tenant_id: string;
    user_id: string;
    endpoint: string;
    endpoint_hash: string;
    p256dh: string;
    auth: string;
    categories: string;
    lang: Generated<string>;
    user_agent: string | null;
    created_at: Instant;
    last_ok_at: InstantOrNull;
  };
  push_outbox: {
    id: string;
    tenant_id: string;
    user_id: string;
    category: string;
    payload: string;
    dedupe_key: string | null;
    status: Generated<string>;
    attempt: Generated<number>;
    next_attempt_at: Instant;
    claimed_until: InstantOrNull;
    last_error: string | null;
    created_at: Instant;
  };
  api_keys: {
    id: string;
    tenant_id: string;
    key_id: string;
    secret_hash: string;
    name: string;
    scopes: string;
    project_id: string | null;
    allowed_ips: string | null;
    expires_at: Given;
    created_by: string;
    created_at: Instant;
    last_used_at: InstantOrNull;
    revoked_at: InstantOrNull;
    revoked_by: string | null;
  };
  teams: {
    id: string;
    tenant_id: string;
    name: string;
    leader_user_id: string | null;
    created_at: Instant;
  };
  team_members: {
    team_id: string;
    user_id: string;
    tenant_id: string;
  };
  feedback_points: {
    id: string;
    tenant_id: string;
    project_id: string;
    name: string;
    question: string;
    faces: Generated<number>;
    ask_comment: Generated<boolean>;
    slug: string;
    active: Generated<boolean>;
    version: Generated<number>;
    items: JsonText;
    created_at: Instant;
    updated_at: Instant;
  };
  feedback_responses: {
    id: string;
    tenant_id: string;
    point_id: string;
    score: number;
    channel: Generated<string>;
    ref: string | null;
    comment: string | null;
    edit_hash: string | null;
    answers: string | null;
    created_at: Instant;
  };
  entry_mismatches: {
    id: string;
    tenant_id: string;
    project_id: string;
    case_id: string;
    first_interview_id: string;
    second_interview_id: string;
    variable: string;
    first_value: string | null;
    second_value: string | null;
    status: Generated<string>;
    resolved_value: string | null;
    resolved_by: string | null;
    resolved_at: InstantOrNull;
    created_at: Instant;
  };
  papi_scan_batches: {
    id: string;
    tenant_id: string;
    project_id: string;
    uploaded_by: string | null;
    file_name: string;
    pdf: Buffer | null;
    status: Generated<string>;
    pages: Generated<number>;
    error: string | null;
    created_at: Instant;
    finished_at: InstantOrNull;
    started_at: InstantOrNull;
    attempts: Generated<number>;
    /** The current claim of a worker (a new GUID each time it is taken); see `jobs/claims.ts`. */
    claim_token: string | null;
    heartbeat_at: InstantOrNull;
  };
  papi_scan_forms: {
    id: string;
    tenant_id: string;
    project_id: string;
    batch_id: string;
    case_id: string;
    questionnaire_version_id: string;
    lang: string;
    interview_id: string | null;
    status: string;
    pages_expected: number;
    pages_found: JsonText;
    issues: JsonText;
    created_at: Instant;
    updated_at: Instant;
  };
  papi_scan_pages: {
    id: string;
    tenant_id: string;
    batch_id: string;
    form_id: string | null;
    page_no: number;
    form_page: number | null;
    problem: string | null;
    transform: string | null;
    width: number;
    height: number;
    image: Buffer;
  };
  stats_daily: {
    tenant_id: string;
    project_id: string;
    day: Given;
    mode: string;
    interviewer_id: string | null;
    submitted: Generated<number>;
    completes: Generated<number>;
    approved: Generated<number>;
    rejected: Generated<number>;
    /** bigint: the driver returns it as a string. */
    active_ms: ColumnType<string, number | string | undefined, number | string>;
    updated_at: Instant;
  };
  exports: {
    id: string;
    tenant_id: string;
    project_id: string;
    questionnaire_id: string;
    requested_by: string;
    options: string;
    status: Generated<string>;
    file_name: string | null;
    content_type: string | null;
    file: Buffer | null;
    storage_key: string | null;
    size: number | null;
    rows: number | null;
    error: string | null;
    created_at: Instant;
    finished_at: InstantOrNull;
    started_at: InstantOrNull;
    attempts: Generated<number>;
    /** The current claim of a worker (a new GUID each time it is taken); see `jobs/claims.ts`. */
    claim_token: string | null;
    heartbeat_at: InstantOrNull;
  };
  share_links: {
    id: string;
    tenant_id: string;
    project_id: string;
    token_hash: string;
    token_enc: string;
    created_by: string;
    created_at: Instant;
    expires_at: InstantOrNull;
    revoked_at: InstantOrNull;
    approved_only: Generated<boolean>;
  };
  /** Settings for the whole installation, read and written only through
   * the procedures `app_setting_get` and `app_setting_set` (mssql/0025). */
  app_settings: {
    key: string;
    value: string | null;
    updated_at: Instant;
    updated_by: string | null;
  };
  /** The organisation's no-contact list, by channel (mssql/0034; values sealed since 0041). */
  no_contact: {
    id: string;
    tenant_id: string;
    kind: string;
    /** Sealed: opened with `contactSeal` (contacts/seal.ts). */
    value: string;
    /** JSON array of channels (ISJSON-checked); null means every channel. */
    channels: string | null;
    reason: string;
    source: string;
    note: string | null;
    expires_at: InstantOrNull;
    created_by: string | null;
    created_at: Instant;
    lifted_at: InstantOrNull;
    lifted_by: string | null;
    value_hash: string | null;
  };
  /** Past participations of a contact value, from the history loads and the outcomes. */
  participations: {
    id: string;
    tenant_id: string;
    kind: string;
    value: string;
    channel: string;
    occurred_at: Given;
    result: string | null;
    project_name: string | null;
    source: string;
    case_id: string | null;
    created_at: Instant;
    value_hash: string | null;
  };
  /** A request to publish a questionnaire's draft, and its decision. */
  publish_requests: {
    id: string;
    tenant_id: string;
    questionnaire_id: string;
    draft_revision: number;
    status: Generated<string>;
    note: string | null;
    requested_by: string;
    requested_at: Instant;
    decided_by: string | null;
    decided_at: InstantOrNull;
    decision_note: string | null;
  };
}
