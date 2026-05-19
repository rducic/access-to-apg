/**
 * Validator module - compares source Access DB against target Aurora PostgreSQL.
 *
 * Validates:
 * - FR-6.1: Row count comparison between source and target
 * - FR-6.2: Reports count mismatches as errors
 * - FR-6.3: Column count parity per table
 * - FR-6.4: Optional MD5 checksum validation
 */

import pg from 'pg';
import {
  type ValidationReport,
  type TableComparisonResult,
  type ColumnComparisonResult,
  type ChecksumResult,
  compareRowCount,
  compareColumnCount,
  compareChecksum,
  computeMd5,
  buildReport,
  formatReportAsText,
} from './comparisons.js';

export {
  type ValidationReport,
  type TableComparisonResult,
  type ColumnComparisonResult,
  type ChecksumResult,
  compareRowCount,
  compareColumnCount,
  compareChecksum,
  computeMd5,
  buildReport,
  formatReportAsText,
} from './comparisons.js';

export interface ExtractorAdapter {
  listTables(dbPath: string): Promise<string[]>;
  exportData(dbPath: string, table: string, outputDir: string): Promise<string>;
  exportSchema(dbPath: string, table: string): Promise<string>;
}

export interface PgQueryAdapter {
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface ValidatorInterface {
  compareRowCounts(
    accessDb: string,
    pgConnection: PgQueryAdapter
  ): Promise<ValidationReport>;
  compareColumnCounts(
    accessDb: string,
    pgConnection: PgQueryAdapter
  ): Promise<ValidationReport>;
  checksumTable(
    table: string,
    accessDb: string,
    pgConnection: PgQueryAdapter
  ): Promise<string>;
}

/**
 * Count rows in mdb-export output (lines minus header).
 */
function countCsvRows(csvContent: string): number {
  const lines = csvContent.split('\n').filter((line) => line.trim().length > 0);
  // Subtract 1 for the header row
  return Math.max(0, lines.length - 1);
}

/**
 * Count columns from mdb-schema DDL output.
 * Parses CREATE TABLE statement to count column definitions.
 */
function countSchemaColumns(ddl: string): number {
  // Match the content between the first ( and last ) in CREATE TABLE
  const match = ddl.match(/CREATE TABLE[^(]*\(([\s\S]*)\)\s*;/i);
  if (!match) return 0;

  const body = match[1];
  // Split by commas that are not inside parentheses
  let depth = 0;
  const parts: string[] = [];
  let current = '';

  for (const char of body) {
    if (char === '(') {
      depth++;
      current += char;
    } else if (char === ')') {
      depth--;
      current += char;
    } else if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current);

  // Filter out constraint definitions
  const columns = parts.filter((col) => {
    const trimmed = col.trim();
    return (
      trimmed.length > 0 &&
      !trimmed.toUpperCase().startsWith('CONSTRAINT') &&
      !trimmed.toUpperCase().startsWith('PRIMARY KEY') &&
      !trimmed.toUpperCase().startsWith('FOREIGN KEY') &&
      !trimmed.toUpperCase().startsWith('UNIQUE') &&
      !trimmed.toUpperCase().startsWith('CHECK')
    );
  });

  return columns.length;
}

/**
 * Sort CSV content by rows for deterministic checksum comparison.
 */
function sortCsvContent(csvContent: string): string {
  const lines = csvContent.split('\n').filter((line) => line.trim().length > 0);
  if (lines.length <= 1) return csvContent;

  const header = lines[0];
  const dataLines = lines.slice(1).sort();
  return [header, ...dataLines].join('\n');
}

export class Validator implements ValidatorInterface {
  private extractor: ExtractorAdapter;
  private tmpDir: string;

  constructor(extractor: ExtractorAdapter, tmpDir: string = '/tmp/validator') {
    this.extractor = extractor;
    this.tmpDir = tmpDir;
  }

  /**
   * Compare row counts between Access source and Aurora target for all tables.
   * FR-6.1: Compare row counts
   * FR-6.2: Report mismatches as errors
   */
  async compareRowCounts(
    accessDb: string,
    pgConnection: PgQueryAdapter
  ): Promise<ValidationReport> {
    const tables = await this.extractor.listTables(accessDb);
    const results: TableComparisonResult[] = [];
    const errors: string[] = [];

    for (const table of tables) {
      try {
        // Get source row count from mdb-export output
        const csvPath = await this.extractor.exportData(accessDb, table, this.tmpDir);
        const { readFile } = await import('node:fs/promises');
        const csvContent = await readFile(csvPath, 'utf-8');
        const sourceCount = countCsvRows(csvContent);

        // Get target row count from PostgreSQL
        const tableLower = table.toLowerCase().replace(/\s+/g, '_');
        const queryResult = await pgConnection.query(
          `SELECT COUNT(*) as count FROM ${tableLower}`
        );
        const targetCount = parseInt(String(queryResult.rows[0].count), 10);

        const comparison = compareRowCount(table, sourceCount, targetCount);
        results.push(comparison);

        if (!comparison.match) {
          errors.push(
            `Row count mismatch for table '${table}': source=${sourceCount}, target=${targetCount}`
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`Error comparing row counts for table '${table}': ${message}`);
      }
    }

    return buildReport(results, [], [], errors);
  }

  /**
   * Compare column counts between Access source and Aurora target for all tables.
   * FR-6.3: Verify column count parity per table
   */
  async compareColumnCounts(
    accessDb: string,
    pgConnection: PgQueryAdapter
  ): Promise<ValidationReport> {
    const tables = await this.extractor.listTables(accessDb);
    const results: ColumnComparisonResult[] = [];
    const errors: string[] = [];

    for (const table of tables) {
      try {
        // Get source column count from mdb-schema output
        const ddl = await this.extractor.exportSchema(accessDb, table);
        const sourceColumnCount = countSchemaColumns(ddl);

        // Get target column count from information_schema
        const tableLower = table.toLowerCase().replace(/\s+/g, '_');
        const queryResult = await pgConnection.query(
          `SELECT COUNT(*) as count FROM information_schema.columns WHERE table_name = '${tableLower}'`
        );
        const targetColumnCount = parseInt(String(queryResult.rows[0].count), 10);

        const comparison = compareColumnCount(table, sourceColumnCount, targetColumnCount);
        results.push(comparison);

        if (!comparison.match) {
          errors.push(
            `Column count mismatch for table '${table}': source=${sourceColumnCount}, target=${targetColumnCount}`
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`Error comparing column counts for table '${table}': ${message}`);
      }
    }

    return buildReport([], results, [], errors);
  }

  /**
   * Compute MD5 checksum of sorted CSV export from both source and target.
   * FR-6.4: Optional MD5 checksum validation
   * Returns the source checksum (use compareChecksums for full comparison).
   */
  async checksumTable(
    table: string,
    accessDb: string,
    pgConnection: PgQueryAdapter
  ): Promise<string> {
    // Get source data
    const csvPath = await this.extractor.exportData(accessDb, table, this.tmpDir);
    const { readFile } = await import('node:fs/promises');
    const csvContent = await readFile(csvPath, 'utf-8');
    const sortedSource = sortCsvContent(csvContent);
    return computeMd5(sortedSource);
  }

  /**
   * Full checksum comparison for a table between source and target.
   */
  async compareTableChecksum(
    table: string,
    accessDb: string,
    pgConnection: PgQueryAdapter
  ): Promise<ChecksumResult> {
    // Get source checksum
    const csvPath = await this.extractor.exportData(accessDb, table, this.tmpDir);
    const { readFile } = await import('node:fs/promises');
    const csvContent = await readFile(csvPath, 'utf-8');
    const sortedSource = sortCsvContent(csvContent);
    const sourceChecksum = computeMd5(sortedSource);

    // Get target data as CSV from PostgreSQL
    const tableLower = table.toLowerCase().replace(/\s+/g, '_');
    const queryResult = await pgConnection.query(
      `SELECT * FROM ${tableLower} ORDER BY 1`
    );

    // Convert rows to CSV-like string for checksum
    const targetCsv = rowsToCsv(queryResult.rows as Record<string, unknown>[]);
    const sortedTarget = sortCsvContent(targetCsv);
    const targetChecksum = computeMd5(sortedTarget);

    return compareChecksum(table, sourceChecksum, targetChecksum);
  }

  /**
   * Run full validation: row counts, column counts, and optional checksums.
   */
  async runFullValidation(
    accessDb: string,
    pgConnection: PgQueryAdapter,
    options: { includeChecksums?: boolean } = {}
  ): Promise<ValidationReport> {
    const tables = await this.extractor.listTables(accessDb);
    const rowResults: TableComparisonResult[] = [];
    const colResults: ColumnComparisonResult[] = [];
    const checksumResults: ChecksumResult[] = [];
    const errors: string[] = [];

    for (const table of tables) {
      try {
        // Row count comparison
        const csvPath = await this.extractor.exportData(accessDb, table, this.tmpDir);
        const { readFile } = await import('node:fs/promises');
        const csvContent = await readFile(csvPath, 'utf-8');
        const sourceRowCount = countCsvRows(csvContent);

        const tableLower = table.toLowerCase().replace(/\s+/g, '_');
        const rowQueryResult = await pgConnection.query(
          `SELECT COUNT(*) as count FROM ${tableLower}`
        );
        const targetRowCount = parseInt(String(rowQueryResult.rows[0].count), 10);

        const rowComparison = compareRowCount(table, sourceRowCount, targetRowCount);
        rowResults.push(rowComparison);

        if (!rowComparison.match) {
          errors.push(
            `Row count mismatch for table '${table}': source=${sourceRowCount}, target=${targetRowCount}`
          );
        }

        // Column count comparison
        const ddl = await this.extractor.exportSchema(accessDb, table);
        const sourceColCount = countSchemaColumns(ddl);

        const colQueryResult = await pgConnection.query(
          `SELECT COUNT(*) as count FROM information_schema.columns WHERE table_name = '${tableLower}'`
        );
        const targetColCount = parseInt(String(colQueryResult.rows[0].count), 10);

        const colComparison = compareColumnCount(table, sourceColCount, targetColCount);
        colResults.push(colComparison);

        if (!colComparison.match) {
          errors.push(
            `Column count mismatch for table '${table}': source=${sourceColCount}, target=${targetColCount}`
          );
        }

        // Optional checksum
        if (options.includeChecksums) {
          const checksumResult = await this.compareTableChecksum(table, accessDb, pgConnection);
          checksumResults.push(checksumResult);

          if (!checksumResult.match) {
            errors.push(`Checksum mismatch for table '${table}'`);
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`Error validating table '${table}': ${message}`);
      }
    }

    return buildReport(rowResults, colResults, checksumResults, errors);
  }
}

/**
 * Convert query result rows to a CSV string for checksum comparison.
 */
function rowsToCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';

  const headers = Object.keys(rows[0]);
  const headerLine = headers.join(',');
  const dataLines = rows.map((row) =>
    headers.map((h) => {
      const val = row[h];
      if (val === null || val === undefined) return '';
      const str = String(val);
      // Escape CSV values containing commas, quotes, or newlines
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    }).join(',')
  );

  return [headerLine, ...dataLines].join('\n');
}

// Export utility functions for testing
export { countCsvRows, countSchemaColumns, sortCsvContent, rowsToCsv };
