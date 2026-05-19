param(
  [Parameter(Mandatory=$true)]
  [string]$DbPath,
  [Parameter(Mandatory=$true)]
  [string]$OutputDir
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
trap {
  Write-Output "TRAPPED:$($_.Exception.Message)"
  continue
}

# Create output directories
$ddlDir = Join-Path $OutputDir 'ddl'
$dataDir = Join-Path $OutputDir 'data'
New-Item -ItemType Directory -Force -Path $ddlDir | Out-Null
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

# Open connection
$connStr = "Provider=Microsoft.ACE.OLEDB.16.0;Data Source=$DbPath;"
$conn = New-Object -ComObject ADODB.Connection
$conn.Open($connStr)

try {
  # Step 1: List tables
  $rs = $conn.OpenSchema(20) # adSchemaTables
  $tables = @()
  while (-not $rs.EOF) {
    $type = $rs.Fields.Item("TABLE_TYPE").Value
    if ($type -eq "TABLE") {
      $tables += $rs.Fields.Item("TABLE_NAME").Value
    }
    $rs.MoveNext()
  }
  $rs.Close()

  Write-Output "TABLES_COUNT:$($tables.Count)"

  # Step 2+3 combined: Get column metadata AND autoincrement in one pass per table
  $allColumns = @{}
  $autoIncrCols = @{}
  $schemaSuccess = 0
  $schemaFail = 0

  foreach ($tbl in $tables) {
    $safeTbl = $tbl -replace "'", "''"
    $safeTbl = $safeTbl -replace '"', '""'
    try {
      $rs2 = New-Object -ComObject ADODB.Recordset
      $rs2.Open("SELECT TOP 1 * FROM [$safeTbl]", $conn, 3, 1)
      $allColumns[$tbl] = @()
      for ($i = 0; $i -lt $rs2.Fields.Count; $i++) {
        $f = $rs2.Fields.Item($i)
        $allColumns[$tbl] += [PSCustomObject]@{
          Ordinal = $i + 1
          Name = $f.Name
          TypeNum = [int]$f.Type
          Size = $f.DefinedSize
          Nullable = (($f.Attributes -band 0x20) -ne 0)
          NumPrec = $f.Precision
          NumScale = $f.NumericScale
        }
        # Check autoincrement
        $props = $f.Properties
        for ($j = 0; $j -lt $props.Count; $j++) {
          if ($props.Item($j).Name -eq 'ISAUTOINCREMENT' -and $props.Item($j).Value -eq $true) {
            if (-not $autoIncrCols.ContainsKey($tbl)) {
              $autoIncrCols[$tbl] = @()
            }
            $autoIncrCols[$tbl] += $f.Name
          }
        }
      }
      $rs2.Close()
      $schemaSuccess++
    } catch {
      Write-Output "WARN:Schema failed for $tbl - $($_.Exception.Message)"
      $schemaFail++
    }
  }
  Write-Output "SCHEMA_COMPLETE:$schemaSuccess success, $schemaFail failed"

  # Type mapping
  $typeMap = @{
    2 = 'INTEGER'
    3 = 'LONG INTEGER'
    4 = 'SINGLE'
    5 = 'DOUBLE'
    6 = 'CURRENCY'
    7 = 'DATETIME'
    11 = 'YES/NO'
    17 = 'BYTE'
    72 = 'GUID'
    128 = 'BINARY'
    130 = 'TEXT'
    131 = 'NUMERIC'
    200 = 'TEXT'
    201 = 'MEMO'
    202 = 'TEXT'
    203 = 'MEMO'
    204 = 'BINARY'
    205 = 'OLE OBJECT'
  }

  # Step 4: Generate DDL files
  $ddlCount = 0
  foreach ($tbl in $tables) {
    if (-not $allColumns.ContainsKey($tbl)) { continue }
    $cols = $allColumns[$tbl] | Sort-Object Ordinal
    if (-not $cols -or $cols.Count -eq 0) { continue }
    $colDefs = @()
    foreach ($col in $cols) {
      $autoIncr = $autoIncrCols.ContainsKey($tbl) -and ($autoIncrCols[$tbl] -contains $col.Name)
      if ($autoIncr) {
        $typeName = 'COUNTER'
      } elseif (($col.TypeNum -eq 130 -or $col.TypeNum -eq 202) -and $col.Size -and [int]$col.Size -gt 0) {
        $typeName = "TEXT($($col.Size))"
      } elseif ($col.TypeNum -eq 131 -and $col.NumPrec -and $col.NumScale) {
        $typeName = "NUMERIC($($col.NumPrec),$($col.NumScale))"
      } else {
        $typeName = $typeMap[[int]$col.TypeNum]
        if (-not $typeName) { $typeName = 'TEXT' }
      }
      $nullStr = if ($col.Nullable) { '' } else { ' NOT NULL' }
      $colDefs += "`t`"$($col.Name)`"`t`t`t$typeName$nullStr"
    }
    $ddl = "CREATE TABLE `"$tbl`" (`n$($colDefs -join ",`n")`n);`n"
    $fileName = $tbl.ToLower() -replace '\s+', '_' -replace '[^a-z0-9_]', ''
    $filePath = Join-Path $ddlDir "$fileName.sql"
    [System.IO.File]::WriteAllText($filePath, $ddl, [System.Text.Encoding]::UTF8)
    $ddlCount++
  }
  Write-Output "DDL_COMPLETE:$ddlCount tables"

  # Step 5: Export data to CSV
  $dataSuccess = 0
  $dataFail = 0
  foreach ($tbl in $tables) {
    $safeTbl = $tbl -replace "'", "''"
    $safeTbl = $safeTbl -replace '"', '""'
    $fileName = $tbl.ToLower() -replace '\s+', '_' -replace '[^a-z0-9_]', ''
    $filePath = Join-Path $dataDir "$fileName.csv"
    try {
      $rs3 = New-Object -ComObject ADODB.Recordset
      $rs3.Open("SELECT * FROM [$safeTbl]", $conn, 3, 1)
      $sb = New-Object System.Text.StringBuilder
      # Header
      $headers = @()
      for ($i = 0; $i -lt $rs3.Fields.Count; $i++) {
        $headers += '"' + $rs3.Fields.Item($i).Name + '"'
      }
      [void]$sb.AppendLine($headers -join ',')
      # Data
      if (-not $rs3.EOF) {
        $rs3.MoveFirst()
        while (-not $rs3.EOF) {
          $vals = @()
          for ($i = 0; $i -lt $rs3.Fields.Count; $i++) {
            $v = $rs3.Fields.Item($i).Value
            if ($null -eq $v -or [System.DBNull]::Value.Equals($v)) {
              $vals += ''
            } elseif ($v -is [datetime]) {
              $vals += '"' + $v.ToString('yyyy-MM-dd HH:mm:ss') + '"'
            } elseif ($v -is [bool]) {
              if ($v) { $vals += '-1' } else { $vals += '0' }
            } elseif ($v -is [string]) {
              $escaped = $v -replace '"','""'
              $vals += '"' + $escaped + '"'
            } else {
              $vals += [string]$v
            }
          }
          [void]$sb.AppendLine($vals -join ',')
          $rs3.MoveNext()
        }
      }
      $rs3.Close()
      [System.IO.File]::WriteAllText($filePath, $sb.ToString(), [System.Text.Encoding]::UTF8)
      $dataSuccess++
    } catch {
      Write-Output "DATA_FAIL:$tbl|$($_.Exception.Message)"
      $dataFail++
    }
  }
  Write-Output "DATA_COMPLETE:$dataSuccess success, $dataFail failed"
  Write-Output "PIPELINE_DONE"
} catch {
  Write-Output "FATAL:$($_.Exception.Message)"
  Write-Output "STACK:$($_.ScriptStackTrace)"
} finally {
  $conn.Close()
}
