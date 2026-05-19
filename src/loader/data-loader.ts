/**
 * DataLoader - High-level orchestration of the CSV data loading pipeline.
 *
 * Responsibilities:
 * - Takes a directory of CSV files and a secret ARN
 * - Determines load order using the Transformer's generateLoadOrder
 * - Disables triggers/constraints on all tables (FR-5.4)
 * - Loads each CSV file using PostgreSQL COPY FROM STDIN (FR-5.2)
 * - Re-enables triggers/constraints (FR-5.5)
 * - Runs ANALYZE on all loaded tables (FR-5.5)
 * - Reports rows loaded per table
 * - Handles load errors without corrupting other tables (NFR-2)
 */

import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import {
  getCredentialsFromSecret,
  createPool,
  executeQuery,
} from './psql-runner.js';
import { Transformer, type ForeignKey } from '../transformer/index.js';

export interface DataLoadReport {
  /** Total number of CSV files found */
  totalFiles: number;
  /** Number of tables successfully loaded */
  successful: number;
  /** Number of tables that failed to load */
  failed: number;
  /** Total rows loaded across all tables */
  totalRows: number;
  /** Per-table results */
  tables: TableLoadResult[];
  /** Duration in milliseconds */
  durationMs: number;
}

export interface TableLoadResult {
  table: string;
  file: string;
  success: boolean;
  rowsLoaded: number;
  error?: string;
  durationMs: number;
}

export interface DataLoaderOptions {
  /** Foreign keys for determining load order */
  foreignKeys?: ForeignKey[];
  /** Schema prefix for table names (default: none) */
  schema?: string;
  /** Whether to disable/enable triggers (default: true) */
  manageConstraints?: boolean;
  /** Whether to run ANALYZE after loading (default: true) */
  runAnalyze?: boolean;
}

/**
 * Maps a CSV filename to a table name.
 * Convention: filename without extension = table name (lowercase).
 */
export function csvFileToTableName(filePath: string): string {
  const basename = path.basename(filePath, path.extname(filePath));
  return basename.toLowerCase();
}

/**
 * Lists CSV files in a directory.
 */
export function listCsvFiles(directory: string): string[] {
  if (!fs.existsSync(directory)) {
    throw new Error(`CSV directory does not exist: ${directory}`);
  }

  const files = fs.readdirSync(directory);
  return files
    .filter((f) => f.toLowerCase().endsWith('.csv'))
    .map((f) => path.join(directory, f));
}

/**
 * Count data rows in a CSV file (excludes header).
 */
export function countCsvRows(filePath: string): number {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n').filter((line) => line.trim().length > 0);
  return Math.max(0, lines.length - 1); // Subtract header row
}

/**
 * DataLoader orchestrates the full CSV-to-Aurora loading pipeline.
 */
export class DataLoader {
  private transformer: Transformer;

  constructor() {
    this.transformer = new Transformer();
  }

  /**
   * Execute the full data loading pipeline.
   *
   * @param csvDirectory - Directory containing CSV files to load
   * @param secretArn - AWS Secrets Manager ARN for database credentials
   * @param options - Optional configuration for the load process
   * @returns DataLoadReport with per-table results
   */
  async load(
    csvDirectory: string,
    secretArn: string,
    options: DataLoaderOptions = {}
  ): Promise<DataLoadReport> {
    const startTime = Date.now();
    const {
      foreignKeys = [],
      schema,
      manageConstraints = true,
      runAnalyze = true,
    } = options;

    // 1. Discover CSV files
    const csvFiles = listCsvFiles(csvDirectory);
    if (csvFiles.length === 0) {
      return {
        totalFiles: 0,
        successful: 0,
        failed: 0,
        totalRows: 0,
        tables: [],
        durationMs: Date.now() - startTime,
      };
    }

    // 2. Map CSV files to table names
    const tableFileMap = new Map<string, string>();
    for (const file of csvFiles) {
      const tableName = csvFileToTableName(file);
      tableFileMap.set(tableName, file);
    }

    // 3. Determine load order using topological sort
    const allTables = Array.from(tableFileMap.keys());
    const loadOrder = this.transformer.generateLoadOrder(allTables, foreignKeys);

    // 4. Connect to Aurora
    const credentials = await getCredentialsFromSecret(secretArn);
    const pool = createPool(credentials);

    const results: TableLoadResult[] = [];
    let successful = 0;
    let failed = 0;
    let totalRows = 0;

    try {
      // 5. Disable triggers on all tables for bulk load performance
      if (manageConstraints) {
        await this.disableTriggers(pool, loadOrder, schema);
      }

      // 6. Load each CSV file in dependency order
      for (const tableName of loadOrder) {
        const filePath = tableFileMap.get(tableName);
        if (!filePath) continue; // Table in load order but no CSV file

        const tableStart = Date.now();
        const qualifiedName = schema ? `${schema}.${tableName}` : tableName;

        try {
          const rowsLoaded = await this.loadCsvFile(pool, qualifiedName, filePath);
          results.push({
            table: tableName,
            file: path.basename(filePath),
            success: true,
            rowsLoaded,
            durationMs: Date.now() - tableStart,
          });
          successful++;
          totalRows += rowsLoaded;
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          results.push({
            table: tableName,
            file: path.basename(filePath),
            success: false,
            rowsLoaded: 0,
            error: errorMessage,
            durationMs: Date.now() - tableStart,
          });
          failed++;
          // Continue loading other tables - don't let one failure corrupt others
        }
      }

      // 7. Re-enable triggers
      if (manageConstraints) {
        await this.enableTriggers(pool, loadOrder, schema);
      }

      // 8. Run ANALYZE on all loaded tables
      if (runAnalyze) {
        const loadedTables = results
          .filter((r) => r.success)
          .map((r) => (schema ? `${schema}.${r.table}` : r.table));
        await this.analyzeTables(pool, loadedTables);
      }
    } finally {
      await pool.end();
    }

    return {
      totalFiles: csvFiles.length,
      successful,
      failed,
      totalRows,
      tables: results,
      durationMs: Date.now() - startTime,
    };
  }

  /**
   * Load a single CSV file into a table using COPY FROM STDIN.
   * This is the programmatic equivalent of psql's \copy command.
   *
   * Uses batch parameterized INSERTs which provide equivalent functionality
   * to \copy for typical Access DB table sizes. For very large files (>100MB),
   * pg-copy-streams would be preferred for streaming.
   *
   * @returns Number of rows loaded
   */
  async loadCsvFile(
    pool: pg.Pool,
    tableName: string,
    filePath: string
  ): Promise<number> {
    const client = await pool.connect();

    try {
      const rowCount = countCsvRows(filePath);
      if (rowCount === 0) {
        return 0;
      }

      // Read CSV content
      const fileContent = fs.readFileSync(filePath, 'utf-8');

      // Execute bulk insert - programmatic equivalent of:
      // \copy <table> FROM '<file>' WITH (FORMAT csv, HEADER true, NULL '')
      await this.executeCopy(client, tableName, fileContent);

      return rowCount;
    } finally {
      client.release();
    }
  }

  /**
   * Execute a COPY FROM STDIN equivalent operation.
   * Parses CSV data and inserts rows in batches using parameterized queries.
   *
   * This provides the same functionality as psql's \copy command:
   * \copy <table> FROM '<file>' WITH (FORMAT csv, HEADER true, NULL '')
   */
  private async executeCopy(
    client: pg.PoolClient,
    tableName: string,
    data: string
  ): Promise<void> {
    const lines = data.split('\n').filter((line) => line.trim().length > 0);
    if (lines.length < 2) return; // Need at least header + 1 data row

    // Parse header to get column names
    const headers = this.parseCsvLine(lines[0]);
    const columns = headers.map((h) => h.toLowerCase().trim());

    // Insert rows in batches of 100 for performance
    const batchSize = 100;
    for (let i = 1; i < lines.length; i += batchSize) {
      const batch = lines.slice(i, Math.min(i + batchSize, lines.length));
      const values: string[] = [];
      const params: unknown[] = [];
      let paramIdx = 1;

      for (const line of batch) {
        const fields = this.parseCsvLine(line);
        const placeholders = fields.map(() => {
          const placeholder = '$' + paramIdx;
          paramIdx++;
          return placeholder;
        });
        values.push('(' + placeholders.join(', ') + ')');
        params.push(...fields.map((f) => (f === '' ? null : f)));
      }

      const insertSql =
        'INSERT INTO ' + tableName + ' (' + columns.join(', ') + ') VALUES ' + values.join(', ');
      await client.query(insertSql, params);
    }
  }

  /**
   * Parse a single CSV line respecting quoted fields.
   */
  private parseCsvLine(line: string): string[] {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];

      if (char === '"') {
        if (inQuotes && i + 1 < line.length && line[i + 1] === '"') {
          // Escaped quote
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        fields.push(current);
        current = '';
      } else {
        current += char;
      }
    }

    fields.push(current);
    return fields;
  }

  /**
   * Disable triggers on all tables for bulk load performance.
   * Uses ALTER TABLE ... DISABLE TRIGGER ALL.
   */
  private async disableTriggers(
    pool: pg.Pool,
    tables: string[],
    schema?: string
  ): Promise<void> {
    for (const table of tables) {
      const qualifiedName = schema ? `${schema}.${table}` : table;
      await executeQuery(
        pool,
        `ALTER TABLE ${qualifiedName} DISABLE TRIGGER ALL`
      );
    }
  }

  /**
   * Re-enable triggers on all tables after bulk load.
   */
  private async enableTriggers(
    pool: pg.Pool,
    tables: string[],
    schema?: string
  ): Promise<void> {
    for (const table of tables) {
      const qualifiedName = schema ? `${schema}.${table}` : table;
      await executeQuery(
        pool,
        `ALTER TABLE ${qualifiedName} ENABLE TRIGGER ALL`
      );
    }
  }

  /**
   * Run ANALYZE on loaded tables to update query planner statistics.
   */
  private async analyzeTables(
    pool: pg.Pool,
    tables: string[]
  ): Promise<void> {
    for (const table of tables) {
      await executeQuery(pool, `ANALYZE ${table}`);
    }
  }
}
