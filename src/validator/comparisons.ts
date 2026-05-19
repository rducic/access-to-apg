/**
 * Comparison logic utilities for validating migration results.
 * Compares source Access DB data against target Aurora PostgreSQL.
 */

import { createHash } from 'node:crypto';

export interface TableComparisonResult {
  table: string;
  sourceCount: number;
  targetCount: number;
  match: boolean;
  difference?: number;
}

export interface ColumnComparisonResult {
  table: string;
  sourceColumnCount: number;
  targetColumnCount: number;
  match: boolean;
  difference?: number;
}

export interface ChecksumResult {
  table: string;
  sourceChecksum: string;
  targetChecksum: string;
  match: boolean;
}

export interface ValidationReport {
  timestamp: string;
  overallPass: boolean;
  summary: {
    totalTables: number;
    tablesChecked: number;
    tablesPassed: number;
    tablesFailed: number;
  };
  rowCountResults: TableComparisonResult[];
  columnCountResults: ColumnComparisonResult[];
  checksumResults: ChecksumResult[];
  errors: string[];
}

/**
 * Compare row counts between source and target for a single table.
 */
export function compareRowCount(
  table: string,
  sourceCount: number,
  targetCount: number
): TableComparisonResult {
  const match = sourceCount === targetCount;
  return {
    table,
    sourceCount,
    targetCount,
    match,
    ...(match ? {} : { difference: Math.abs(sourceCount - targetCount) }),
  };
}

/**
 * Compare column counts between source and target for a single table.
 */
export function compareColumnCount(
  table: string,
  sourceColumnCount: number,
  targetColumnCount: number
): ColumnComparisonResult {
  const match = sourceColumnCount === targetColumnCount;
  return {
    table,
    sourceColumnCount,
    targetColumnCount,
    match,
    ...(match ? {} : { difference: Math.abs(sourceColumnCount - targetColumnCount) }),
  };
}

/**
 * Compute MD5 checksum of a string (typically sorted CSV content).
 */
export function computeMd5(content: string): string {
  return createHash('md5').update(content, 'utf-8').digest('hex');
}

/**
 * Compare checksums between source and target data for a table.
 */
export function compareChecksum(
  table: string,
  sourceChecksum: string,
  targetChecksum: string
): ChecksumResult {
  return {
    table,
    sourceChecksum,
    targetChecksum,
    match: sourceChecksum === targetChecksum,
  };
}

/**
 * Build a ValidationReport from collected results.
 */
export function buildReport(
  rowCountResults: TableComparisonResult[],
  columnCountResults: ColumnComparisonResult[],
  checksumResults: ChecksumResult[],
  errors: string[]
): ValidationReport {
  const allRowsPass = rowCountResults.every((r) => r.match);
  const allColumnsPass = columnCountResults.every((r) => r.match);
  const allChecksumsPass = checksumResults.every((r) => r.match);
  const overallPass = allRowsPass && allColumnsPass && allChecksumsPass && errors.length === 0;

  const allTables = new Set([
    ...rowCountResults.map((r) => r.table),
    ...columnCountResults.map((r) => r.table),
  ]);

  const failedTables = new Set([
    ...rowCountResults.filter((r) => !r.match).map((r) => r.table),
    ...columnCountResults.filter((r) => !r.match).map((r) => r.table),
    ...checksumResults.filter((r) => !r.match).map((r) => r.table),
  ]);

  return {
    timestamp: new Date().toISOString(),
    overallPass,
    summary: {
      totalTables: allTables.size,
      tablesChecked: allTables.size,
      tablesPassed: allTables.size - failedTables.size,
      tablesFailed: failedTables.size,
    },
    rowCountResults,
    columnCountResults,
    checksumResults,
    errors,
  };
}

/**
 * Format a ValidationReport as human-readable text.
 */
export function formatReportAsText(report: ValidationReport): string {
  const lines: string[] = [];

  lines.push('=== Migration Validation Report ===');
  lines.push(`Timestamp: ${report.timestamp}`);
  lines.push(`Overall Status: ${report.overallPass ? 'PASS' : 'FAIL'}`);
  lines.push('');
  lines.push('--- Summary ---');
  lines.push(`Total Tables: ${report.summary.totalTables}`);
  lines.push(`Tables Checked: ${report.summary.tablesChecked}`);
  lines.push(`Tables Passed: ${report.summary.tablesPassed}`);
  lines.push(`Tables Failed: ${report.summary.tablesFailed}`);
  lines.push('');

  if (report.rowCountResults.length > 0) {
    lines.push('--- Row Count Comparison ---');
    for (const r of report.rowCountResults) {
      const status = r.match ? 'OK' : 'MISMATCH';
      lines.push(
        `  ${r.table}: source=${r.sourceCount}, target=${r.targetCount} [${status}]${
          r.difference ? ` (diff: ${r.difference})` : ''
        }`
      );
    }
    lines.push('');
  }

  if (report.columnCountResults.length > 0) {
    lines.push('--- Column Count Comparison ---');
    for (const r of report.columnCountResults) {
      const status = r.match ? 'OK' : 'MISMATCH';
      lines.push(
        `  ${r.table}: source=${r.sourceColumnCount}, target=${r.targetColumnCount} [${status}]${
          r.difference ? ` (diff: ${r.difference})` : ''
        }`
      );
    }
    lines.push('');
  }

  if (report.checksumResults.length > 0) {
    lines.push('--- Checksum Comparison ---');
    for (const r of report.checksumResults) {
      const status = r.match ? 'OK' : 'MISMATCH';
      lines.push(`  ${r.table}: [${status}]`);
      if (!r.match) {
        lines.push(`    source: ${r.sourceChecksum}`);
        lines.push(`    target: ${r.targetChecksum}`);
      }
    }
    lines.push('');
  }

  if (report.errors.length > 0) {
    lines.push('--- Errors ---');
    for (const err of report.errors) {
      lines.push(`  ERROR: ${err}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
