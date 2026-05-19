/**
 * Data Export Pipeline
 *
 * Wraps the Extractor's CSV export functionality with post-processing:
 * - Boolean normalization (Access -1/0 → true/false)
 * - UTF-8 encoding validation
 * - Date format verification
 * - Export manifest generation
 * - Progress reporting
 */

import { readFile, writeFile } from 'node:fs/promises';
import { Extractor, type ExtractorInterface } from '../extractor/index.js';
import {
  normalizeBooleans,
  validateUTF8,
  validateDateFormat,
  detectBooleanColumns,
} from './csv-processor.js';

export interface ExportResult {
  table: string;
  filePath: string;
  rowCount: number;
  warnings: string[];
  success: boolean;
  error?: string;
}

export interface ExportManifest {
  dbPath: string;
  outputDir: string;
  startTime: string;
  endTime: string;
  totalTables: number;
  successCount: number;
  failureCount: number;
  totalRows: number;
  results: ExportResult[];
}

export type ProgressCallback = (
  table: string,
  index: number,
  total: number
) => void;

export interface DataExporterOptions {
  /** Whether to auto-detect and normalize boolean columns. Default: true */
  normalizeBooleans?: boolean;
  /** Whether to validate UTF-8 encoding. Default: true */
  validateEncoding?: boolean;
  /** Whether to validate date formats. Default: true */
  validateDates?: boolean;
  /** Column indices known to be boolean, per table. Overrides auto-detection. */
  booleanColumns?: Map<string, number[]>;
  /** Column indices known to be dates, per table. */
  dateColumns?: Map<string, number[]>;
  /** Progress callback */
  onProgress?: ProgressCallback;
}

export interface DataExporterInterface {
  exportAll(
    dbPath: string,
    outputDir: string,
    options?: DataExporterOptions
  ): Promise<ExportManifest>;

  exportTable(
    dbPath: string,
    table: string,
    outputDir: string,
    options?: DataExporterOptions
  ): Promise<ExportResult>;
}

export class DataExporter implements DataExporterInterface {
  private extractor: ExtractorInterface;

  constructor(extractor?: ExtractorInterface) {
    this.extractor = extractor ?? new Extractor();
  }

  /**
   * Export all tables from an Access database to CSV with post-processing.
   * Generates an export manifest with results for each table.
   */
  async exportAll(
    dbPath: string,
    outputDir: string,
    options: DataExporterOptions = {}
  ): Promise<ExportManifest> {
    const startTime = new Date().toISOString();
    const tables = await this.extractor.listTables(dbPath);
    const results: ExportResult[] = [];

    for (let i = 0; i < tables.length; i++) {
      const table = tables[i];

      if (options.onProgress) {
        options.onProgress(table, i, tables.length);
      }

      const result = await this.exportTable(dbPath, table, outputDir, options);
      results.push(result);
    }

    const endTime = new Date().toISOString();
    const successCount = results.filter((r) => r.success).length;
    const totalRows = results.reduce((sum, r) => sum + r.rowCount, 0);

    return {
      dbPath,
      outputDir,
      startTime,
      endTime,
      totalTables: tables.length,
      successCount,
      failureCount: tables.length - successCount,
      totalRows,
      results,
    };
  }

  /**
   * Export a single table to CSV with post-processing.
   */
  async exportTable(
    dbPath: string,
    table: string,
    outputDir: string,
    options: DataExporterOptions = {}
  ): Promise<ExportResult> {
    const warnings: string[] = [];

    try {
      // Step 1: Export raw CSV via mdbtools
      const filePath = await this.extractor.exportData(dbPath, table, outputDir);

      // Step 2: Read the exported CSV for post-processing
      let csvContent = await readFile(filePath, 'utf-8');

      // Step 3: Validate UTF-8 encoding
      if (options.validateEncoding !== false) {
        if (!validateUTF8(csvContent)) {
          warnings.push(
            `Table '${table}': CSV contains invalid UTF-8 characters (replacement characters detected)`
          );
        }
      }

      // Step 4: Detect and normalize boolean columns
      if (options.normalizeBooleans !== false) {
        const boolCols =
          options.booleanColumns?.get(table) ?? detectBooleanColumns(csvContent);

        if (boolCols.length > 0) {
          csvContent = normalizeBooleans(csvContent, boolCols);
        }
      }

      // Step 5: Validate date formats
      if (options.validateDates !== false) {
        const dateCols = options.dateColumns?.get(table) ?? [];
        if (dateCols.length > 0) {
          const dateWarnings = validateDateFormat(csvContent, dateCols);
          warnings.push(...dateWarnings);
        }
      }

      // Step 6: Write back the post-processed CSV
      await writeFile(filePath, csvContent, 'utf-8');

      // Step 7: Count rows (subtract 1 for header, ignore trailing empty line)
      const rowCount = countDataRows(csvContent);

      return {
        table,
        filePath,
        rowCount,
        warnings,
        success: true,
      };
    } catch (err: unknown) {
      const error = err as Error;
      return {
        table,
        filePath: '',
        rowCount: 0,
        warnings,
        success: false,
        error: error.message,
      };
    }
  }
}

/**
 * Count data rows in CSV content (excludes header and trailing empty lines).
 */
export function countDataRows(csvContent: string): number {
  const lines = csvContent.split('\n');
  // Filter out header (first line) and empty trailing lines
  let count = 0;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() !== '') {
      count++;
    }
  }
  return count;
}

export {
  normalizeBooleans,
  validateUTF8,
  validateDateFormat,
  detectBooleanColumns,
  parseCSVLine,
  serializeCSVLine,
  convertBooleanValue,
} from './csv-processor.js';
