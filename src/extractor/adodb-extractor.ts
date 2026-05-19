/**
 * Windows-compatible Access database extractor using the ACE OLEDB driver
 * via PowerShell COM automation. Implements the same ExtractorInterface as
 * the mdbtools wrapper, producing compatible output for the transformer.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { access, constants } from 'node:fs/promises';
import type { ExtractorInterface } from './mdbtools-wrapper.js';
import { DatabaseAccessError } from './mdbtools-wrapper.js';

const execFileAsync = promisify(execFile);

/** Map Access field type numbers to type names */
const ACCESS_TYPE_MAP: Record<number, string> = {
  2: 'INTEGER',        // adSmallInt
  3: 'LONG INTEGER',   // adInteger
  4: 'SINGLE',         // adSingle
  5: 'DOUBLE',         // adDouble
  6: 'CURRENCY',       // adCurrency
  7: 'DATETIME',       // adDate
  11: 'YES/NO',        // adBoolean
  17: 'BYTE',          // adUnsignedTinyInt
  72: 'GUID',          // adGUID
  128: 'BINARY',       // adBinary
  130: 'TEXT',         // adWChar
  131: 'NUMERIC',      // adNumeric
  200: 'TEXT',         // adVarChar
  201: 'MEMO',         // adLongVarChar
  202: 'TEXT',         // adVarWChar
  203: 'MEMO',        // adLongVarWChar
  204: 'BINARY',       // adVarBinary
  205: 'OLE OBJECT',   // adLongVarBinary
};

async function validateDbPath(dbPath: string): Promise<void> {
  try {
    await access(dbPath, constants.R_OK);
  } catch (err: unknown) {
    const error = err as NodeJS.ErrnoException;
    if (error.code === 'ENOENT') {
      throw new DatabaseAccessError(dbPath, 'file does not exist');
    }
    if (error.code === 'EACCES') {
      throw new DatabaseAccessError(dbPath, 'permission denied');
    }
    throw new DatabaseAccessError(dbPath, error.message || 'unknown error');
  }
}

function buildPsScript(dbPath: string, script: string): string {
  const connStr = `Provider=Microsoft.ACE.OLEDB.16.0;Data Source=${dbPath};`;
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$conn = New-Object -ComObject ADODB.Connection
$conn.Open("${connStr}")
try {
${script}
} finally {
  $conn.Close()
}
`;
}

async function runPs(script: string): Promise<string> {
  const { stdout, stderr } = await execFileAsync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command', script,
  ], { maxBuffer: 100 * 1024 * 1024 });
  if (stderr && !stdout) {
    throw new Error(`PowerShell error: ${stderr}`);
  }
  return stdout;
}

export class AdodbExtractor implements ExtractorInterface {
  async listTables(dbPath: string): Promise<string[]> {
    await validateDbPath(dbPath);
    const script = buildPsScript(dbPath, `
  $rs = $conn.OpenSchema(20) # adSchemaTables
  while (-not $rs.EOF) {
    $type = $rs.Fields.Item("TABLE_TYPE").Value
    if ($type -eq "TABLE") {
      Write-Output $rs.Fields.Item("TABLE_NAME").Value
    }
    $rs.MoveNext()
  }
  $rs.Close()
`);
    const output = await runPs(script);
    return output.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  }

  async exportSchema(dbPath: string, table: string): Promise<string> {
    await validateDbPath(dbPath);
    const safeTable = table.replace(/'/g, "''");
    const script = buildPsScript(dbPath, `
  $rs = $conn.OpenSchema(4) # adSchemaColumns
  $cols = @()
  while (-not $rs.EOF) {
    $tbl = $rs.Fields.Item("TABLE_NAME").Value
    if ($tbl -eq '${safeTable}') {
      $name = $rs.Fields.Item("COLUMN_NAME").Value
      $typeNum = $rs.Fields.Item("DATA_TYPE").Value
      $size = $rs.Fields.Item("CHARACTER_MAXIMUM_LENGTH").Value
      $nullable = $rs.Fields.Item("IS_NULLABLE").Value
      $numPrec = $rs.Fields.Item("NUMERIC_PRECISION").Value
      $numScale = $rs.Fields.Item("NUMERIC_SCALE").Value
      $ordinal = $rs.Fields.Item("ORDINAL_POSITION").Value
      Write-Output "$ordinal|$name|$typeNum|$size|$nullable|$numPrec|$numScale"
    }
    $rs.MoveNext()
  }
  $rs.Close()
`);
    const output = await runPs(script);
    const lines = output.split('\n').map(l => l.trim()).filter(l => l.length > 0);

    // Check for autoincrement (counter) columns
    const autoIncrCols = await this.getAutoIncrementColumns(dbPath, table);

    // Sort by ordinal position
    const columns = lines.map(line => {
      const [ordinal, name, typeNum, size, nullable, numPrec, numScale] = line.split('|');
      return { ordinal: parseInt(ordinal), name, typeNum: parseInt(typeNum), size, nullable: nullable === 'True', numPrec, numScale };
    }).sort((a, b) => a.ordinal - b.ordinal);

    // Build DDL in mdbtools-compatible format
    const colDefs = columns.map(col => {
      let typeName: string;
      if (autoIncrCols.has(col.name)) {
        typeName = 'COUNTER';
      } else {
        typeName = this.mapType(col.typeNum, col.size, col.numPrec, col.numScale);
      }
      const nullStr = col.nullable ? '' : ' NOT NULL';
      return `\t"${col.name}"\t\t\t${typeName}${nullStr}`;
    });

    return `CREATE TABLE "${table}" (\n${colDefs.join(',\n')}\n);\n`;
  }

  async exportAllSchemas(dbPath: string): Promise<Map<string, string>> {
    const tables = await this.listTables(dbPath);
    const schemas = new Map<string, string>();
    for (const table of tables) {
      schemas.set(table, await this.exportSchema(dbPath, table));
    }
    return schemas;
  }

  async exportData(dbPath: string, table: string, outputDir: string): Promise<string> {
    await validateDbPath(dbPath);
    await mkdir(outputDir, { recursive: true });

    const safeTable = table.replace(/'/g, "''").replace(/"/g, '""');
    // Use a temp file approach for large data to avoid PowerShell output buffer issues
    const fileName = `${table.toLowerCase().replace(/\s+/g, '_')}.csv`;
    const filePath = join(outputDir, fileName);
    const escapedPath = filePath.replace(/\\/g, '\\\\');

    const script = buildPsScript(dbPath, `
  $rs = New-Object -ComObject ADODB.Recordset
  $rs.Open("SELECT * FROM [${safeTable}]", $conn, 3, 1)
  $sb = New-Object System.Text.StringBuilder
  # Header
  $headers = @()
  for ($i = 0; $i -lt $rs.Fields.Count; $i++) {
    $headers += '"' + $rs.Fields.Item($i).Name + '"'
  }
  [void]$sb.AppendLine($headers -join ',')
  # Data rows
  if (-not $rs.EOF) {
    $rs.MoveFirst()
    while (-not $rs.EOF) {
      $vals = @()
      for ($i = 0; $i -lt $rs.Fields.Count; $i++) {
        $v = $rs.Fields.Item($i).Value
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
      $rs.MoveNext()
    }
  }
  $rs.Close()
  [System.IO.File]::WriteAllText("${escapedPath}", $sb.ToString(), [System.Text.Encoding]::UTF8)
`);
    await runPs(script);
    return filePath;
  }

  async exportAllData(dbPath: string, outputDir: string): Promise<string[]> {
    const tables = await this.listTables(dbPath);
    const paths: string[] = [];
    for (const table of tables) {
      paths.push(await this.exportData(dbPath, table, outputDir));
    }
    return paths;
  }

  private async getAutoIncrementColumns(dbPath: string, table: string): Promise<Set<string>> {
    const safeTable = table.replace(/'/g, "''").replace(/"/g, '""');
    const script = buildPsScript(dbPath, `
  $rs = New-Object -ComObject ADODB.Recordset
  $rs.Open("SELECT TOP 1 * FROM [${safeTable}]", $conn, 3, 1)
  for ($i = 0; $i -lt $rs.Fields.Count; $i++) {
    $f = $rs.Fields.Item($i)
    $props = $f.Properties
    for ($j = 0; $j -lt $props.Count; $j++) {
      if ($props.Item($j).Name -eq 'ISAUTOINCREMENT' -and $props.Item($j).Value -eq $true) {
        Write-Output $f.Name
      }
    }
  }
  $rs.Close()
`);
    try {
      const output = await runPs(script);
      return new Set(output.split('\n').map(l => l.trim()).filter(l => l.length > 0));
    } catch {
      return new Set();
    }
  }

  private mapType(typeNum: number, size: string, numPrec: string, numScale: string): string {
    // Handle TEXT with size
    if ((typeNum === 130 || typeNum === 202) && size && size !== '' && parseInt(size) > 0) {
      return `TEXT(${size})`;
    }
    if (typeNum === 131 && numPrec && numScale) {
      return `NUMERIC(${numPrec},${numScale})`;
    }
    return ACCESS_TYPE_MAP[typeNum] || 'TEXT';
  }
}
