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

// ---- Monitoring ----

@description('Existing Log Analytics workspace (resource id) for the app\'s logs. Empty: one is created.')
param logAnalyticsWorkspaceId string = ''
@minValue(30)
@maxValue(730)
param logRetentionDays int = 30
@description('Create Application Insights (on the workspace) and give the app its connection string: server failures are reported there, without personal data.')
param enableAppInsights bool = false

// ---- Network ----

@description('Access restrictions of the app (siteConfig.ipSecurityRestrictions), e.g. [{ name: \'office\', ipAddress: \'203.0.113.0/24\', action: \'Allow\', priority: 100 }]. Empty: open to everyone (respondents answer surveys from anywhere).')
param ipSecurityRestrictions array = []
@description('Access restrictions of the deployment site (Kudu/SCM). Empty: Entra sign-in only (basic auth is off below).')
param scmIpSecurityRestrictions array = []

@description('Storage account for export files and recordings: 3-24 lowercase letters and digits, unique in Azure.')
param storageName string = take('${toLower(replace(name, '-', ''))}${uniqueString(resourceGroup().id)}', 24)

@secure()
@description('Extra app settings (name: value), e.g. ORG_NAME, PRIVACY_CONTACT, SINGLE_TENANT or retention settings. Secure: a secret in it is not written to the deployment history; prefer a Key Vault reference for one anyway.')
param extraSettings object = {}

// The identity the app uses for everything it reaches in Azure: Key Vault references and Blob
// Storage. No account keys, no passwords for Azure resources.
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${name}-id'
  location: location
}

// ---- Key Vault ----

// RBAC (not access policies): who may read secrets is a role assignment, visible and audited like
// every other one. Purge protection: a deleted vault or secret can be recovered for 90 days and
// cannot be destroyed before (the encryption key cannot be lost by accident).
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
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

resource secretDatabaseUrl 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (!empty(databaseUrl)) {
  parent: vault
  name: 'database-url'
  properties: { value: databaseUrl }
}

resource secretEncryptionKey 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (!empty(encryptionKey)) {
  parent: vault
  name: 'encryption-key'
  properties: { value: encryptionKey }
}

resource secretEntra 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (!empty(entraClientSecret)) {
  parent: vault
  name: 'entra-client-secret'
  properties: { value: entraClientSecret }
}

resource secretSmtp 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = if (!empty(smtpUrl)) {
  parent: vault
  name: 'smtp-url'
  properties: { value: smtpUrl }
}

// App Service resolves these with the identity named in keyVaultReferenceIdentity (below).
func kvRef(vaultName string, secret string) string =>
  '@Microsoft.KeyVault(VaultName=${vaultName};SecretName=${secret})'

// ---- Azure SQL ----

resource sqlServer 'Microsoft.Sql/servers@2021-11-01' = if (createSqlServer) {
  name: sqlServerName
  location: location
  properties: {
    administratorLogin: sqlAdminLogin
    administratorLoginPassword: sqlAdminPassword
    minimalTlsVersion: '1.2'
    version: '12.0'
  }
}

resource sqlDatabase 'Microsoft.Sql/servers/databases@2021-11-01' = if (createSqlServer) {
  parent: sqlServer
  name: 'wansurvey'
  location: location
  sku: {
    name: sqlDatabaseSku
  }
}

// 0.0.0.0 to 0.0.0.0 is Azure's own marker for "Azure services".
resource sqlAzureServices 'Microsoft.Sql/servers/firewallRules@2021-11-01' = if (createSqlServer && sqlAllowAzureServices) {
  parent: sqlServer
  name: 'AllowAllWindowsAzureIps'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
}

resource sqlRules 'Microsoft.Sql/servers/firewallRules@2021-11-01' = [
  for r in sqlFirewallRules: if (createSqlServer) {
    parent: sqlServer
    name: r.name
    properties: {
      startIpAddress: r.start
      endIpAddress: r.end
    }
  }
]

// ---- Storage ----

// Export files, written as they are built and read back by the app; reached with the app's
// identity only (no account keys, no public blobs).
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageName
  location: location
  kind: 'StorageV2'
  sku: {
    name: 'Standard_LRS'
  }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
  }
}

resource blobs 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource exportsContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobs
  name: 'exports'
  properties: {
    publicAccess: 'None'
  }
}

// Interview recordings (ADR 0001, decision 5): private, written and read through the API only.
resource audioContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobs
  name: 'interview-audio'
  properties: {
    publicAccess: 'None'
  }
}

// The app deletes files after EXPORT_RETENTION_DAYS (7); this catches any it missed.
resource exportsLifecycle 'Microsoft.Storage/storageAccounts/managementPolicies@2023-05-01' = {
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

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = if (empty(logAnalyticsWorkspaceId)) {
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
var settings = union(
  {
    NODE_ENV: 'production'
    PORT: '8080'
    DATABASE_URL: kvRef(vault.name, 'database-url')
    ENCRYPTION_KEY: kvRef(vault.name, 'encryption-key')
    DATABASE_SCHEMA: databaseSchema
    DATABASE_MANAGE_USERS: 'true'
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
    ENTRA_AUTHORITY_HOST: 'https://login.microsoftonline.com'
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
  },
  // Settings only given when set (an empty setting is not a valid one).
  empty(entraAllowedDomains) ? {} : { ENTRA_ALLOWED_DOMAINS: entraAllowedDomains },
  empty(mailFrom) ? {} : { MAIL_FROM: mailFrom },
  mailer == 'smtp' ? { SMTP_URL: kvRef(vault.name, 'smtp-url') } : {},
  enableAppInsights ? { APPLICATIONINSIGHTS_CONNECTION_STRING: appInsights!.properties.ConnectionString } : {},
  extraSettings
)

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
    siteConfig: {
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
      appSettings: [for s in items(settings): { name: s.key, value: string(s.value) }]
    }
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

// The app's output (JSON log lines) and every HTTP request, kept in Log Analytics.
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
resource vaultDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'logs'
  scope: vault
  properties: {
    workspaceId: workspaceId
    logs: [{ categoryGroup: 'audit', enabled: true }]
  }
}

output url string = 'https://${site.properties.defaultHostName}'
output keyVaultName string = vault.name
output identityClientId string = identity.properties.clientId
output sqlServerFqdn string = createSqlServer ? sqlServer!.properties.fullyQualifiedDomainName : '${sqlServerName}${environment().suffixes.sqlServerHostname}'
@description('Addresses the app connects from: list them in sqlFirewallRules when not using a private endpoint.')
output outboundIpAddresses string = site.properties.possibleOutboundIpAddresses
