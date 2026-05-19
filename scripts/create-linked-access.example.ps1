# Example: Create Access database with ODBC-linked tables to PostgreSQL
# Copy this file to create-linked-access.ps1 and fill in your values.
#
# Prerequisites:
#   - PostgreSQL ODBC driver installed (psqlodbc_x64.msi)
#   - AWS CLI configured (for Secrets Manager password retrieval)
#   - Microsoft Access installed (for DAO COM automation)
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File create-linked-access.ps1

param(
  [string]$SourceDb = 'D:\path\to\your\database.accdb',
  [string]$OutputDb = 'D:\path\to\your\database_linked.accdb',
  [string]$PgHost = 'your-cluster.cluster-xxxxx.region.rds.amazonaws.com',
  [string]$PgPort = '5432',
  [string]$PgDatabase = 'your_database',
  [string]$PgSchema = 'access_migration',
  [string]$PgUser = 'postgres',
  [string]$PgPassword = '',
  [string]$SecretArn = ''  # If set, retrieves password from Secrets Manager
)

# If no password provided, get from Secrets Manager
if (-not $PgPassword -and $SecretArn) {
  $secretJson = aws secretsmanager get-secret-value --secret-id $SecretArn --query SecretString --output text --region us-east-1
  $secret = $secretJson | ConvertFrom-Json
  $PgPassword = $secret.password
}

# Copy the database
if (Test-Path $OutputDb) { Remove-Item $OutputDb -Force }
Copy-Item $SourceDb $OutputDb

# Open and replace tables with linked tables
$connStr = "Provider=Microsoft.ACE.OLEDB.16.0;Data Source=$OutputDb;"
$conn = New-Object -ComObject ADODB.Connection
$conn.Open($connStr)

$odbcConnStr = "ODBC;DRIVER={PostgreSQL Unicode(x64)};SERVER=$PgHost;PORT=$PgPort;DATABASE=$PgDatabase;UID=$PgUser;PWD=$PgPassword;SSLMode=require;Schema=$PgSchema"

# Get local tables
$rs = $conn.OpenSchema(20)
$localTables = @()
while (-not $rs.EOF) {
  if ($rs.Fields.Item("TABLE_TYPE").Value -eq "TABLE") {
    $localTables += $rs.Fields.Item("TABLE_NAME").Value
  }
  $rs.MoveNext()
}
$rs.Close()
$conn.Close()

# Use Access DAO to create linked tables
$accessApp = New-Object -ComObject Access.Application
$accessApp.OpenCurrentDatabase($OutputDb)
$db = $accessApp.CurrentDb()

foreach ($tbl in $localTables) {
  $pgTableName = $tbl.ToLower()
  $db.TableDefs.Delete($tbl)
  $td = $db.CreateTableDef($tbl)
  $td.Connect = $odbcConnStr
  $td.SourceTableName = "$PgSchema.$pgTableName"
  $td.Attributes = 0x20000  # dbAttachSavePWD
  $db.TableDefs.Append($td)
}

$accessApp.CloseCurrentDatabase()
$accessApp.Quit()
Write-Output "Done! Linked $($localTables.Count) tables."
