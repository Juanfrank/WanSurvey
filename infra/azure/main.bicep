// WanSurvey on Azure App Service from a zip (docs/appservice-zip.md): one Linux Web App running
// the built app on App Service's own Node 24 (no containers, no Redis), one instance, next to
// Azure SQL, a storage account for export files and recordings, and a Key Vault for the secrets.
// See docs/azure.md for what each part is and the order of a first deployment.
//
//   az deployment group create -g <group> -f infra/azure/main.bicep \
//     -p name=wansurvey publicUrl=https://encuestas.example.org \
//        entraTenantId=<directory id> entraClientId=<client id> sqlAdminPassword=… …
//
// Then upload the zip (az webapp deploy --type zip, with your Entra sign-in) and run the
// migrations as a separate step (docs/azure.md, "Migrations"): the app's settings never hold the
// database owner's connection (DATABASE_ADMIN_URL).

@description('Base name of the plan, the app and the other resources.')
param name string = 'wansurvey'
param location string = resourceGroup().location

@description('Plan size. P0v3 (1 vCPU, 4 GB) by default; P1v3 (2 vCPU, 8 GB) for large waves. Always one instance: jobs and rate limits live in the one process.')
@allowed(['P0v3', 'P1v3', 'P1mv3', 'P2v3'])
param sku string = 'P0v3'

@description('Public address of the app (custom domain), e.g. https://encuestas.example.org.')
param publicUrl string

// ---- Microsoft sign-in (required in production: the API refuses to start without it) ----

@description('Microsoft Entra directory (tenant) id of the app registration.')
param entraTenantId string
@description('Application (client) id of the app registration.')
param entraClientId string
@description('E-mail domains of that directory, comma-separated, e.g. agency.org. Empty: those of each organisation.')
param entraAllowedDomains string = ''

// ---- Secrets: written to the Key Vault when given; the app reads them by reference ----
// Leave one empty on a later deployment to keep what the vault holds (or set it in the vault
// yourself: az keyvault secret set). The app's settings only ever hold Key Vault references.

@secure()
@description('Secret database-url: mssql://wansurvey_app:<password>@<server>.database.windows.net:1433/wansurvey (the restricted application user; the migrations create it with this password).')
param databaseUrl string = ''
@secure()
@description('Secret encryption-key: 32 random bytes, base64. Never change it once there is data.')
param encryptionKey string = ''
@secure()
@description('Secret entra-client-secret: the client secret of the app registration.')
param entraClientSecret string = ''
@secure()
@description('Secret smtp-url: smtps://user:password@smtp.example.org:465. Empty with mailer=console.')
param smtpUrl string = ''

@description('smtp sends e-mail through SMTP_URL (the secret smtp-url); console writes it to the log.')
@allowed(['smtp', 'console'])
param mailer string = 'smtp'
@description('Sender of the e-mails, e.g. WanSurvey <encuestas@example.org>.')
param mailFrom string = ''

@description('Schema of every database object (DATABASE_SCHEMA); chosen before the first migration and kept.')
param databaseSchema string = 'dbo'

@description('Key Vault name: 3-24 letters, digits and hyphens, unique in Azure.')
param keyVaultName string = take('${toLower(replace(name, '-', ''))}kv${uniqueString(resourceGroup().id)}', 24)

// ---- Azure SQL ----

@description('Create the Azure SQL server and its database wansurvey here. false: use an existing server (sqlServerName), where the DBA made the database (infra/sql/01-create-database.sql).')
param createSqlServer bool = true
@description('Name of the Azure SQL server: the one to create, or the existing one (only documented in the outputs then).')
param sqlServerName string = '${toLower(name)}-sql-${uniqueString(resourceGroup().id)}'
@description('SQL login of the server administrator (the database owner of the migrations). Only when creating the server.')
param sqlAdminLogin string = 'wansurvey_owner'
@secure()
@description('Password of that login. Only when creating the server; keep it out of the app (it goes only in the migration step).')
param sqlAdminPassword string = ''
@description('Database size (a DTU or vCore SKU name), e.g. S1 for testing, S3 or GP_S_Gen5_2 for fieldwork.')
param sqlDatabaseSku string = 'S1'
@description('Let every Azure service (of any customer) reach the server\'s sign-in, as the portal\'s "Allow Azure services" does. Off by default: prefer a private endpoint, or list the app\'s outbound addresses (output outboundIpAddresses) in sqlFirewallRules.')
param sqlAllowAzureServices bool = false
@description('Firewall rules of the new server: [{ name, start, end }] (IPv4 addresses).')
param sqlFirewallRules array = []

// Backups of the new database. Azure takes them by itself (full weekly, differential every
// 12 hours, log every few minutes); these say how long they are kept and where.
@description('Days of point-in-time restore (short-term retention): 1-35. Basic databases keep at most 7.')
@minValue(1)
@maxValue(35)
param sqlBackupRetentionDays int = 30
@description('Long-term retention: weekly full backups kept this many weeks (0: none).')
@minValue(0)
@maxValue(520)
param sqlLtrWeeks int = 8
@description('Long-term retention: the first full backup of each month kept this many months (0: none).')
@minValue(0)
@maxValue(120)
param sqlLtrMonths int = 12
@description('Long-term retention: the first full backup of the year kept this many years (0: none). Off by default: with 12 monthly backups nothing is kept longer than a year, so erased personal data leaves the backups within a year.')
@minValue(0)
@maxValue(10)
param sqlLtrYears int = 0
@description('Where the backups are stored: Geo (paired region, restorable after a regional outage), GeoZone, Zone or Local. A change applies to backups taken afterwards.')
@allowed(['Geo', 'GeoZone', 'Zone', 'Local'])
param sqlBackupRedundancy string = 'Geo'

// Microsoft Entra on the new server (docs/azure.md, "Database sign-in with Microsoft Entra").
@description('Microsoft Entra administrator of the server: the display name of a group (best) or user. Empty: none.')
param sqlEntraAdminLogin string = ''
@description('Object id of that group or user.')
param sqlEntraAdminObjectId string = ''
@description('Only Microsoft Entra sign-in on the server (azureADOnlyAuthentication): SQL logins and passwords, the administrator\'s included, stop working. Needs the Entra administrator, and databaseAuth=managed-identity.')
param sqlEntraOnly bool = false
@description('How the app signs in to the database. password: the secret database-url (a SQL user and its password). managed-identity: the app\'s identity, with no password (the DBA makes its user first: infra/sql/08-entra-app-user.sql).')
@allowed(['password', 'managed-identity'])
param databaseAuth string = 'password'
@description('With databaseAuth=managed-identity: the database user of the identity (letters, digits and underscores), as made by infra/sql/08-entra-app-user.sql.')
param databaseEntraUser string = 'wansurvey_app'

// ---- Monitoring ----

@description('Existing Log Analytics workspace (resource id) for the app\'s logs. Empty: one is created.')
param logAnalyticsWorkspaceId string = ''
@minValue(30)
@maxValue(730)
param logRetentionDays int = 30
@description('Create Application Insights (on the workspace) and give the app its connection string: server failures and a sample of requests are reported there, without personal data.')
param enableAppInsights bool = false
@description('Share of successful requests reported to Application Insights, in percent (failures always are). 0: failures only.')
@minValue(0)
@maxValue(100)
param telemetrySamplePercent int = 10

@description('Alerts (5xx rate, slow sync and submit, health check, database CPU and storage, failed jobs, availability) in Azure Monitor.')
param enableAlerts bool = true
@description('E-mail addresses the alerts are sent to (an action group). Empty: the alerts fire in the portal only.')
param alertEmails array = []
@description('Days the SQL audit and the app\'s audit copy are kept in the workspace tables (the workspace\'s own retention applies to the rest). 0: the workspace\'s retention.')
@minValue(0)
@maxValue(4383)
param auditRetentionDays int = 365

// ---- Deployments ----

@description('A staging slot to deploy each release to, warm up and swap in without interrupting the service (docs/appservice-zip.md, "Releasing through the staging slot").')
param enableStagingSlot bool = true

// ---- Network ----

@description('Access restrictions of the app (siteConfig.ipSecurityRestrictions), e.g. [{ name: \'office\', ipAddress: \'203.0.113.0/24\', action: \'Allow\', priority: 100 }]. Empty: open to everyone (respondents answer surveys from anywhere).')
param ipSecurityRestrictions array = []
@description('Access restrictions of the deployment site (Kudu/SCM). Empty: Entra sign-in only (basic auth is off below).')
param scmIpSecurityRestrictions array = []

@description('Storage account for export files and recordings: 3-24 lowercase letters and digits, unique in Azure.')
param storageName string = take('${toLower(replace(name, '-', ''))}${uniqueString(resourceGroup().id)}', 24)
@description('Redundancy of that account. Standard_ZRS (three zones of the region) where the region has zones; an account made with LRS is converted with az storage account migration, not by changing this (docs/azure.md).')
@allowed(['Standard_LRS', 'Standard_ZRS', 'Standard_GRS', 'Standard_GZRS'])
param storageSku string = 'Standard_ZRS'
@description('Days a deleted or overwritten blob, or a deleted container, can be recovered (soft delete). 1-365; erasure of a recording is complete only after them.')
@minValue(1)
@maxValue(365)
param storageSoftDeleteDays int = 7

@secure()
@description('Extra app settings (name: value), e.g. ORG_NAME, PRIVACY_CONTACT, SINGLE_TENANT or retention settings. Secure: a secret in it is not written to the deployment history; prefer a Key Vault reference for one anyway.')
param extraSettings object = {}

// The identity the app uses for everything it reaches in Azure: Key Vault references and Blob
// Storage. No account keys, no passwords for Azure resources.
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' = {
  name: '${name}-id'
  location: location
}

// ---- Key Vault ----

// RBAC (not access policies): who may read secrets is a role assignment, visible and audited like
// every other one. Purge protection: a deleted vault or secret can be recovered for 90 days and
// cannot be destroyed before (the encryption key cannot be lost by accident).
resource vault 'Microsoft.KeyVault/vaults@2024-11-01' = {
  name: keyVaultName
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
  }
}

// Key Vault Secrets User: read secret values, nothing else (no listing keys, no writing).
resource vaultSecretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, identity.id, 'kvsecretsuser')
  scope: vault
  properties: {
    roleDefinitionId: subscriptionResourceId(
      'Microsoft.Authorization/roleDefinitions',
      '4633458b-17de-408a-b874-0445c86b69e6'
    )
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource secretDatabaseUrl 'Microsoft.KeyVault/vaults/secrets@2024-11-01' = if (!empty(databaseUrl)) {
  parent: vault
  name: 'database-url'
  properties: { value: databaseUrl }
}

resource secretEncryptionKey 'Microsoft.KeyVault/vaults/secrets@2024-11-01' = if (!empty(encryptionKey)) {
  parent: vault
  name: 'encryption-key'
  properties: { value: encryptionKey }
}

resource secretEntra 'Microsoft.KeyVault/vaults/secrets@2024-11-01' = if (!empty(entraClientSecret)) {
  parent: vault
  name: 'entra-client-secret'
  properties: { value: entraClientSecret }
}

resource secretSmtp 'Microsoft.KeyVault/vaults/secrets@2024-11-01' = if (!empty(smtpUrl)) {
  parent: vault
  name: 'smtp-url'
  properties: { value: smtpUrl }
}

// App Service resolves these with the identity named in keyVaultReferenceIdentity (below).
func kvRef(vaultName string, secret string) string =>
  '@Microsoft.KeyVault(VaultName=${vaultName};SecretName=${secret})'

// ---- Azure SQL ----

// With sqlEntraOnly the server takes no SQL login at all: no administrator login is made.
resource sqlServer 'Microsoft.Sql/servers@2025-01-01' = if (createSqlServer) {
  name: sqlServerName
  location: location
  properties: {
    administratorLogin: sqlEntraOnly ? null : sqlAdminLogin
    administratorLoginPassword: sqlEntraOnly ? null : sqlAdminPassword
    minimalTlsVersion: '1.2'
    version: '12.0'
  }
}

resource sqlDatabase 'Microsoft.Sql/servers/databases@2025-01-01' = if (createSqlServer) {
  parent: sqlServer
  name: 'wansurvey'
  location: location
  sku: {
    name: sqlDatabaseSku
  }
  properties: {
    requestedBackupStorageRedundancy: sqlBackupRedundancy
  }
}

// Point-in-time restore for sqlBackupRetentionDays (Azure's default is 7), differential backups
// every 12 hours.
resource sqlShortTermRetention 'Microsoft.Sql/servers/databases/backupShortTermRetentionPolicies@2025-01-01' = if (createSqlServer) {
  parent: sqlDatabase
  name: 'default'
  properties: {
    retentionDays: sqlBackupRetentionDays
    diffBackupIntervalInHours: 12
  }
}

// Long-term retention: full backups kept for weeks, months and years, beyond point-in-time
// restore (an error found late, an audit). PT0S turns a period off.
resource sqlLongTermRetention 'Microsoft.Sql/servers/databases/backupLongTermRetentionPolicies@2025-01-01' = if (createSqlServer) {
  parent: sqlDatabase
  name: 'default'
  properties: {
    weeklyRetention: sqlLtrWeeks == 0 ? 'PT0S' : 'P${sqlLtrWeeks}W'
    monthlyRetention: sqlLtrMonths == 0 ? 'PT0S' : 'P${sqlLtrMonths}M'
    yearlyRetention: sqlLtrYears == 0 ? 'PT0S' : 'P${sqlLtrYears}Y'
    weekOfYear: 1
  }
  // Azure takes one change of a database's backup policies at a time.
  dependsOn: [sqlShortTermRetention]
}

// The Microsoft Entra administrator (a group, best): it runs the migrations when SQL logins are
// off, and makes the database user of the app's identity (infra/sql/08-entra-app-user.sql).
resource sqlEntraAdmin 'Microsoft.Sql/servers/administrators@2025-01-01' = if (createSqlServer && !empty(sqlEntraAdminObjectId)) {
  parent: sqlServer
  name: 'ActiveDirectory'
  properties: {
    administratorType: 'ActiveDirectory'
    login: sqlEntraAdminLogin
    sid: sqlEntraAdminObjectId
    tenantId: subscription().tenantId
  }
}

resource sqlEntraOnlyAuth 'Microsoft.Sql/servers/azureADOnlyAuthentications@2025-01-01' = if (createSqlServer && !empty(sqlEntraAdminObjectId)) {
  parent: sqlServer
  name: 'Default'
  properties: {
    azureADOnlyAuthentication: sqlEntraOnly
  }
  dependsOn: [sqlEntraAdmin]
}

// 0.0.0.0 to 0.0.0.0 is Azure's own marker for "Azure services".
resource sqlAzureServices 'Microsoft.Sql/servers/firewallRules@2025-01-01' = if (createSqlServer && sqlAllowAzureServices) {
  parent: sqlServer
  name: 'AllowAllWindowsAzureIps'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
}

resource sqlRules 'Microsoft.Sql/servers/firewallRules@2025-01-01' = [
  for r in sqlFirewallRules: if (createSqlServer) {
    parent: sqlServer
    name: r.name
    properties: {
      startIpAddress: r.start
      endIpAddress: r.end
    }
  }
]

// SQL auditing to the workspace: every sign-in (failed ones too) and every batch run, kept
// outside the database it audits (the app's own audit log lives inside it). Azure Monitor is the
// target; the events reach it through the master database's diagnostic setting, as Azure
// requires.
resource sqlAuditing 'Microsoft.Sql/servers/auditingSettings@2025-01-01' = if (createSqlServer) {
  parent: sqlServer
  name: 'default'
  properties: {
    state: 'Enabled'
    isAzureMonitorTargetEnabled: true
    auditActionsAndGroups: [
      'SUCCESSFUL_DATABASE_AUTHENTICATION_GROUP'
      'FAILED_DATABASE_AUTHENTICATION_GROUP'
      'BATCH_COMPLETED_GROUP'
    ]
  }
}

resource sqlMaster 'Microsoft.Sql/servers/databases@2025-01-01' existing = if (createSqlServer) {
  parent: sqlServer
  name: 'master'
}

#disable-next-line use-recent-api-versions
resource sqlAuditDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = if (createSqlServer) {
  name: 'audit'
  scope: sqlMaster
  properties: {
    workspaceId: workspaceId
    logs: [{ category: 'SQLSecurityAuditEvents', enabled: true }]
  }
  dependsOn: [sqlAuditing]
}

// What the database reports about itself: errors, timeouts, blocking, deadlocks, the slowest
// queries (Query Store) and its CPU, IO, sessions and storage.
#disable-next-line use-recent-api-versions
resource sqlDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = if (createSqlServer) {
  name: 'logs'
  scope: sqlDatabase
  properties: {
    workspaceId: workspaceId
    logs: [
      { category: 'Errors', enabled: true }
      { category: 'Timeouts', enabled: true }
      { category: 'Blocks', enabled: true }
      { category: 'Deadlocks', enabled: true }
      { category: 'QueryStoreRuntimeStatistics', enabled: true }
      { category: 'AutomaticTuning', enabled: true }
    ]
    metrics: [{ category: 'Basic', enabled: true }]
  }
}

// ---- Storage ----

// Export files, written as they are built and read back by the app; reached with the app's
// identity only (no account keys, no public blobs).
resource storage 'Microsoft.Storage/storageAccounts@2025-01-01' = {
  name: storageName
  location: location
  kind: 'StorageV2'
  sku: {
    name: storageSku
  }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
  }
}

// Soft delete: a recording or export deleted by mistake (a bad script, a wrong role) or a deleted
// container can be recovered for storageSoftDeleteDays. The other side: a recording the app
// erases stays recoverable that long, so an erasure is complete only after them (docs/security.md).
// No versioning: the app never overwrites a file (each segment and export has a new name), so
// versions would only keep erased recordings longer.
resource blobs 'Microsoft.Storage/storageAccounts/blobServices@2025-01-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: {
      enabled: true
      days: storageSoftDeleteDays
    }
    containerDeleteRetentionPolicy: {
      enabled: true
      days: storageSoftDeleteDays
    }
  }
}

resource exportsContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2025-01-01' = {
  parent: blobs
  name: 'exports'
  properties: {
    publicAccess: 'None'
  }
}

// Interview recordings (ADR 0001, decision 5): private, written and read through the API only.
resource audioContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2025-01-01' = {
  parent: blobs
  name: 'interview-audio'
  properties: {
    publicAccess: 'None'
  }
}

// The app deletes files after EXPORT_RETENTION_DAYS (7); this catches any it missed.
resource exportsLifecycle 'Microsoft.Storage/storageAccounts/managementPolicies@2025-01-01' = {
  parent: storage
  name: 'default'
  properties: {
    policy: {
      rules: [
        {
          // Backstop for the nightly job: a project keeps recordings for at most 3650 days.
          name: 'expire-interview-audio'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: {
              blobTypes: ['blockBlob']
              prefixMatch: ['interview-audio/']
            }
            actions: {
              baseBlob: {
                delete: {
                  daysAfterModificationGreaterThan: 3660
                }
              }
            }
          }
        }
        {
          name: 'expire-exports'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: {
              blobTypes: ['blockBlob']
              prefixMatch: ['exports/']
            }
            actions: {
              baseBlob: {
                delete: {
                  daysAfterModificationGreaterThan: 8
                }
              }
            }
          }
        }
      ]
    }
  }
}

// Storage Blob Data Contributor: read, write and delete the export files and recordings.
resource blobContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, identity.id, 'blobcontributor')
  scope: storage
  properties: {
    roleDefinitionId: subscriptionResourceId(
      'Microsoft.Authorization/roleDefinitions',
      'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
    )
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

// ---- Monitoring ----

resource workspace 'Microsoft.OperationalInsights/workspaces@2025-02-01' = if (empty(logAnalyticsWorkspaceId)) {
  name: '${name}-logs'
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: logRetentionDays
  }
}

var workspaceId = empty(logAnalyticsWorkspaceId) ? workspace.id : logAnalyticsWorkspaceId

// The audit trails kept longer than the rest of the logs, at the cheaper long-term rate: the SQL
// audit (AzureDiagnostics, with the database's other diagnostics) and the app's output, where each
// entry of its activity log is copied (context Audit). Only in a workspace made here.
resource auditTables 'Microsoft.OperationalInsights/workspaces/tables@2025-02-01' = [
  for table in ['AzureDiagnostics', 'AppServiceConsoleLogs']: if (empty(logAnalyticsWorkspaceId) && auditRetentionDays > 0) {
    parent: workspace
    name: table
    properties: {
      retentionInDays: logRetentionDays
      totalRetentionInDays: max(auditRetentionDays, logRetentionDays)
    }
  }
]

resource appInsights 'Microsoft.Insights/components@2020-02-02' = if (enableAppInsights) {
  name: '${name}-insights'
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: workspaceId
  }
}

// ---- App Service ----

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: '${name}-plan'
  location: location
  kind: 'linux'
  sku: {
    name: sku
    capacity: 1
  }
  properties: {
    reserved: true
  }
}

// The production settings of appconfig/app-settings.production.template.json, with every secret
// as a Key Vault reference. DATABASE_ADMIN_URL is deliberately absent: the migrations run as a
// separate step (docs/azure.md), so the owner's password never sits in the app's settings.
var sqlFqdn = createSqlServer
  ? sqlServer!.properties.fullyQualifiedDomainName
  : '${sqlServerName}${environment().suffixes.sqlServerHostname}'

// With the managed identity the address holds no secret: the user of the identity (made by the
// DBA, so the migrations do not make users) and the identity's client id (AZURE_CLIENT_ID).
var databaseUrlSetting = databaseAuth == 'managed-identity'
  ? 'mssql://${databaseEntraUser}@${sqlFqdn}:1433/wansurvey?authentication=managed-identity'
  : kvRef(vault.name, 'database-url')

// Microsoft's sign-in address of this cloud (login.microsoftonline.com in the public one).
var entraAuthorityHost = 'https://${split(environment().authentication.loginEndpoint, '/')[2]}'

var settings = union(
  {
    NODE_ENV: 'production'
    PORT: '8080'
    DATABASE_URL: databaseUrlSetting
    ENCRYPTION_KEY: kvRef(vault.name, 'encryption-key')
    DATABASE_SCHEMA: databaseSchema
    DATABASE_MANAGE_USERS: databaseAuth == 'managed-identity' ? 'false' : 'true'
    DB_POOL_MAX: '12'
    DB_WORKER_POOL_MAX: '5'
    DB_STATEMENT_TIMEOUT_MS: '30000'
    DB_WORKER_STATEMENT_TIMEOUT_MS: '600000'
    DB_LOCK_TIMEOUT_MS: '5000'
    MAX_CONCURRENT_REQUESTS: '60'
    // Above the idle time of App Service's front end (about 240 s) before it drops a connection
    // to the app: the front end never reuses one the API has just closed (sporadic 502s).
    HTTP_KEEPALIVE_MS: '245000'
    // A whole request within 200 s (Node checks every 30 s): the API lets go before the front
    // end's 230 s.
    HTTP_REQUEST_TIMEOUT_MS: '200000'
    SHUTDOWN_TIMEOUT_MS: '25000'
    // How long App Service waits after SIGTERM before it kills the process (s): longer than
    // SHUTDOWN_TIMEOUT_MS, so the graceful shutdown finishes (docs/azure.md).
    WEBSITES_CONTAINER_STOP_TIME_LIMIT: '60'
    PUBLIC_URL: publicUrl
    // Microsoft sign-in only: production has no local accounts.
    LOCAL_LOGIN_ENABLED: 'false'
    PASSWORD_2FA_REQUIRED: 'true'
    ENTRA_AUTHORITY_HOST: entraAuthorityHost
    ENTRA_TENANT_ID: entraTenantId
    ENTRA_CLIENT_ID: entraClientId
    ENTRA_CLIENT_SECRET: kvRef(vault.name, 'entra-client-secret')
    ENTRA_REDIRECT_URI: '${publicUrl}/api/auth/entra/callback'
    ENTRA_AUTO_PROVISION: 'true'
    ENTRA_REQUIRE_MFA: 'admins'
    SINGLE_TENANT: 'false'
    SESSION_IDLE_MINUTES: '60'
    SESSION_ABSOLUTE_HOURS: '12'
    REAUTH_MAX_AGE_MINUTES: '10'
    LOGIN_RATE_LIMIT: '10'
    LOGIN_LOCK_AFTER: '10'
    LOGIN_LOCK_MINUTES: '15'
    RATE_LIMIT_PER_IP: '5000'
    IMPORT_MAX_MB: '20'
    IMPORT_MAX_ROWS: '200000'
    GEOCODER: 'none'
    MAILER: mailer
    DISPATCH_INTERVAL_MS: '15000'
    // Export files and recordings in Blob Storage, reached with the identity (AZURE_CLIENT_ID).
    EXPORT_STORAGE: 'blob'
    AZURE_STORAGE_ACCOUNT_NAME: storage.name
    AZURE_STORAGE_CONTAINER: exportsContainer.name
    AZURE_STORAGE_AUDIO_CONTAINER: audioContainer.name
    AZURE_CLIENT_ID: identity.properties.clientId
    EXPORT_MAX_BYTES: '2000000000'
    EXPORT_RETENTION_DAYS: '7'
    BI_REFRESH_CRON: '40 */6 * * *'
    JOB_CONCURRENCY: '4'
    HEAVY_JOB_CONCURRENCY: '1'
    JOB_RETRY_MS: '2000'
    // App Service's front end is the one proxy in front of the app.
    TRUST_PROXY_HOPS: '1'
    WEBHOOK_ALLOW_PRIVATE_URLS: 'false'
    SMS_PROVIDER: 'console'
    SMS_PRICE_PER_SEGMENT: '0'
    SMS_CONFIRM_ABOVE: '500'
    // /health only for the platform's check (docs/appservice-zip.md).
    HEALTH_ALLOWED_IPS: '169.254.0.0/16'
    WEB_DIST: '/home/site/wwwroot/public'
    LOG_LEVEL: 'info'
    NODE_OPTIONS: '--max-old-space-size=2048'
    // The zip is mounted read-only as wwwroot and never rebuilt by Oryx: what runs is what CI built.
    WEBSITE_RUN_FROM_PACKAGE: '1'
    SCM_DO_BUILD_DURING_DEPLOYMENT: 'false'
    // Health check: an instance is taken out of rotation after 5 failed pings (one a minute).
    WEBSITE_HEALTHCHECK_MAXPINGFAILURES: '5'
    // A slot swap waits until the new code answers /health with 200 (the database reached), not
    // just any answer at /: a release that cannot start is never swapped in.
    WEBSITE_SWAP_WARMUP_PING_PATH: '/health'
    WEBSITE_SWAP_WARMUP_PING_STATUSES: '200'
  },
  // Settings only given when set (an empty setting is not a valid one).
  empty(entraAllowedDomains) ? {} : { ENTRA_ALLOWED_DOMAINS: entraAllowedDomains },
  empty(mailFrom) ? {} : { MAIL_FROM: mailFrom },
  mailer == 'smtp' ? { SMTP_URL: kvRef(vault.name, 'smtp-url') } : {},
  enableAppInsights
    ? {
        APPLICATIONINSIGHTS_CONNECTION_STRING: appInsights!.properties.ConnectionString
        APPLICATIONINSIGHTS_SAMPLE_PERCENT: string(telemetrySamplePercent)
      }
    : {},
  extraSettings
)

// The same configuration for the app and its staging slot: a swap moves the code, never a setting
// (no setting is sticky to a slot; both run as production on the same database).
var siteConfig = {
  linuxFxVersion: 'NODE|24-lts'
  appCommandLine: 'npm start'
  alwaysOn: true
  healthCheckPath: '/health'
  http20Enabled: true
  minTlsVersion: '1.2'
  scmMinTlsVersion: '1.2'
  ftpsState: 'Disabled'
  numberOfWorkers: 1
  ipSecurityRestrictions: ipSecurityRestrictions
  ipSecurityRestrictionsDefaultAction: empty(ipSecurityRestrictions) ? 'Allow' : 'Deny'
  scmIpSecurityRestrictions: scmIpSecurityRestrictions
  scmIpSecurityRestrictionsDefaultAction: empty(scmIpSecurityRestrictions) ? 'Allow' : 'Deny'
  scmIpSecurityRestrictionsUseMain: false
  // map(), not a for-expression: the settings hold values known only during the deployment (the
  // identity's client id), which a for-expression in a resource body cannot loop over.
  appSettings: map(items(settings), s => { name: s.key, value: string(s.value) })
}

resource site 'Microsoft.Web/sites@2024-11-01' = {
  name: name
  location: location
  kind: 'app,linux'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${identity.id}': {}
    }
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    // Key Vault references are resolved with the user-assigned identity, not a system one.
    keyVaultReferenceIdentity: identity.id
    siteConfig: siteConfig
  }
  // The app starts reading its Key Vault references and storage: the roles must be there first.
  dependsOn: [vaultSecretsUser, blobContributor]
}

// No basic-auth publishing: a leaked publish profile (a fixed user and password) could otherwise
// push code to the app without Entra or MFA. Deploys go through Entra (az, the portal, Kudu).
resource scmBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-11-01' = {
  parent: site
  name: 'scm'
  properties: { allow: false }
}

resource ftpBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-11-01' = {
  parent: site
  name: 'ftp'
  properties: { allow: false }
}

// The staging slot: each release is deployed here, warmed up (/health answers 200) and swapped
// in, so the address never stops answering (docs/appservice-zip.md). It runs on the same plan,
// with the same identity and settings. After a swap it holds the previous release: stop it
// (az webapp stop --slot staging) until the next one, so old code does not keep running jobs.
resource stagingSlot 'Microsoft.Web/sites/slots@2024-11-01' = if (enableStagingSlot) {
  parent: site
  name: 'staging'
  location: location
  kind: 'app,linux'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${identity.id}': {}
    }
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    keyVaultReferenceIdentity: identity.id
    siteConfig: siteConfig
  }
}

resource stagingScmBasicAuth 'Microsoft.Web/sites/slots/basicPublishingCredentialsPolicies@2024-11-01' = if (enableStagingSlot) {
  parent: stagingSlot
  name: 'scm'
  properties: { allow: false }
}

resource stagingFtpBasicAuth 'Microsoft.Web/sites/slots/basicPublishingCredentialsPolicies@2024-11-01' = if (enableStagingSlot) {
  parent: stagingSlot
  name: 'ftp'
  properties: { allow: false }
}

// The app's output (JSON log lines) and every HTTP request, kept in Log Analytics.
// 2021-05-01-preview, the version with categoryGroup, is still the newest that has it.
#disable-next-line use-recent-api-versions
resource siteDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'logs'
  scope: site
  properties: {
    workspaceId: workspaceId
    logs: [
      { category: 'AppServiceConsoleLogs', enabled: true }
      { category: 'AppServiceHTTPLogs', enabled: true }
    ]
    metrics: [{ category: 'AllMetrics', enabled: true }]
  }
}

// Who read or changed which secret.
#disable-next-line use-recent-api-versions
resource vaultDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'logs'
  scope: vault
  properties: {
    workspaceId: workspaceId
    logs: [{ categoryGroup: 'audit', enabled: true }]
  }
}

// ---- Alerts (docs/azure.md, "Alerts") ----

// Symptoms people notice, not causes: requests failing, slow interview sync and survey
// submission (the SLOs of docs/operations.md), the app down, the database near its limits, work
// failing in the background.

resource actionGroup 'Microsoft.Insights/actionGroups@2023-01-01' = if (enableAlerts && !empty(alertEmails)) {
  name: '${name}-alerts'
  location: 'Global'
  properties: {
    groupShortName: take(replace(name, '-', ''), 12)
    enabled: true
    emailReceivers: [
      for (email, i) in alertEmails: {
        name: 'email-${i}'
        emailAddress: email
        useCommonAlertSchema: true
      }
    ]
  }
}

var alertActions = enableAlerts && !empty(alertEmails) ? [{ actionGroupId: actionGroup.id }] : []

// The platform's health check (/health, the database included) failing on the instance.
resource healthAlert 'Microsoft.Insights/metricAlerts@2026-01-01' = if (enableAlerts) {
  name: '${name}-health-check'
  location: 'global'
  properties: {
    description: 'The health check (/health, database included) is failing.'
    severity: 1
    enabled: true
    scopes: [site.id]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [
        {
          criterionType: 'StaticThresholdCriterion'
          name: 'health'
          metricName: 'HealthCheckStatus'
          metricNamespace: 'Microsoft.Web/sites'
          operator: 'LessThan'
          threshold: 100
          timeAggregation: 'Average'
        }
      ]
    }
    actions: alertActions
  }
}

var sqlIsDtu = !contains(sqlDatabaseSku, '_')

// CPU and storage of the database, and its DTU on the DTU tiers (vCore tiers have no DTU metric).
var sqlMetricAlerts = concat(
  [
    { key: 'cpu', metric: 'cpu_percent', threshold: 80, aggregation: 'Average', window: 'PT15M', text: 'Database CPU above 80% for 15 minutes.' }
    { key: 'storage', metric: 'storage_percent', threshold: 85, aggregation: 'Maximum', window: 'PT1H', text: 'Database storage above 85% of its maximum size.' }
  ],
  sqlIsDtu
    ? [{ key: 'dtu', metric: 'dtu_consumption_percent', threshold: 80, aggregation: 'Average', window: 'PT15M', text: 'Database DTU above 80% for 15 minutes.' }]
    : []
)

resource sqlAlerts 'Microsoft.Insights/metricAlerts@2026-01-01' = [
  for a in sqlMetricAlerts: if (enableAlerts && createSqlServer) {
    name: '${name}-sql-${a.key}'
    location: 'global'
    properties: {
      description: a.text
      severity: 2
      enabled: true
      scopes: [sqlDatabase.id]
      evaluationFrequency: 'PT5M'
      windowSize: a.window
      criteria: {
        'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
        allOf: [
          {
            criterionType: 'StaticThresholdCriterion'
            name: a.metric
            metricName: a.metric
            metricNamespace: 'Microsoft.Sql/servers/databases'
            operator: 'GreaterThan'
            threshold: a.threshold
            timeAggregation: a.aggregation
          }
        ]
      }
      actions: alertActions
    }
  }
]

// From the workspace: each query returns a row only when its condition holds, and the alert
// fires on any row. AppServiceHTTPLogs has every request (TimeTaken in ms); the app's own log
// lines are in AppServiceConsoleLogs. /health is left out of the request figures.
var logAlerts = [
  {
    key: 'http-5xx'
    severity: 1
    text: 'More than 5% of requests answered 5xx over 15 minutes (at least 20 requests).'
    query: 'AppServiceHTTPLogs | where _ResourceId =~ "${toLower(site.id)}" and CsUriStem !startswith "/health" | summarize total = count(), failed = countif(ScStatus >= 500) | where total >= 20 and failed * 100.0 / total > 5'
  }
  {
    key: 'sync-latency'
    severity: 2
    text: 'Interview sync p95 above 2 s over 15 minutes (SLO, docs/operations.md).'
    query: 'AppServiceHTTPLogs | where _ResourceId =~ "${toLower(site.id)}" and CsMethod == "POST" and CsUriStem == "/api/v1/interviews/sync" | summarize n = count(), p95 = percentile(TimeTaken, 95) | where n >= 10 and p95 > 2000'
  }
  {
    key: 'submit-latency'
    severity: 2
    text: 'Web survey submission p95 above 1 s over 15 minutes (SLO, docs/operations.md).'
    query: 'AppServiceHTTPLogs | where _ResourceId =~ "${toLower(site.id)}" and CsMethod == "POST" and CsUriStem matches regex @"^/api/v1/public/s/[^/]+/submit$" | summarize n = count(), p95 = percentile(TimeTaken, 95) | where n >= 10 and p95 > 1000'
  }
  {
    key: 'failed-jobs'
    severity: 2
    text: 'A background job failed for good (after its retries).'
    query: 'AppServiceConsoleLogs | where _ResourceId =~ "${toLower(site.id)}" and ResultDescription has "failed for good"'
  }
]

resource logQueryAlerts 'Microsoft.Insights/scheduledQueryRules@2026-03-01' = [
  for a in logAlerts: if (enableAlerts) {
    name: '${name}-${a.key}'
    location: location
    properties: {
      description: a.text
      severity: a.severity
      enabled: true
      scopes: [workspaceId]
      evaluationFrequency: 'PT5M'
      windowSize: 'PT15M'
      criteria: {
        allOf: [
          {
            query: a.query
            timeAggregation: 'Count'
            operator: 'GreaterThan'
            threshold: 0
            failingPeriods: {
              numberOfEvaluationPeriods: 1
              minFailingPeriodsToAlert: 1
            }
          }
        ]
      }
      autoMitigate: true
      actions: {
        actionGroups: enableAlerts && !empty(alertEmails) ? [actionGroup.id] : []
      }
    }
  }
]

// An availability test from three regions, every 5 minutes, on a public address of the API
// (the About facts: the process answers, without the database). Not /health, which answers only
// the platform (HEALTH_ALLOWED_IPS): the health check alert above covers the database.
var availabilityUrl = '${publicUrl}/api/v1/public/about'

resource availabilityTest 'Microsoft.Insights/webtests@2022-06-15' = if (enableAlerts && enableAppInsights) {
  name: '${name}-availability'
  location: location
  kind: 'standard'
  tags: {
    'hidden-link:${appInsights.id}': 'Resource'
  }
  properties: {
    SyntheticMonitorId: '${name}-availability'
    Name: '${name} availability'
    Kind: 'standard'
    Enabled: true
    Frequency: 300
    Timeout: 30
    RetryEnabled: true
    Locations: [
      { Id: 'us-va-ash-azr' }
      { Id: 'emea-nl-ams-azr' }
      { Id: 'apac-sg-sin-azr' }
    ]
    Request: {
      RequestUrl: availabilityUrl
      HttpVerb: 'GET'
      ParseDependentRequests: false
    }
    ValidationRules: {
      ExpectedHttpStatusCode: 200
      SSLCheck: true
      SSLCertRemainingLifetimeCheck: 14
    }
  }
}

resource availabilityAlert 'Microsoft.Insights/metricAlerts@2026-01-01' = if (enableAlerts && enableAppInsights) {
  name: '${name}-availability'
  location: 'global'
  properties: {
    description: 'The app does not answer from two or more of the test locations.'
    severity: 1
    enabled: true
    scopes: [availabilityTest.id, appInsights.id]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.WebtestLocationAvailabilityCriteria'
      webTestId: availabilityTest.id
      componentId: appInsights.id
      failedLocationCount: 2
    }
    actions: alertActions
  }
}

output url string = 'https://${site.properties.defaultHostName}'
output stagingUrl string = enableStagingSlot ? 'https://${stagingSlot!.properties.defaultHostName}' : ''
output keyVaultName string = vault.name
output identityClientId string = identity.properties.clientId
output sqlServerFqdn string = sqlFqdn
@description('Addresses the app connects from: list them in sqlFirewallRules when not using a private endpoint.')
output outboundIpAddresses string = site.properties.possibleOutboundIpAddresses
