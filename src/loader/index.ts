/**
 * Schema Loader - executes transformed DDL against Aurora PostgreSQL.
 *
 * Responsibilities:
 * - Retrieve credentials from AWS Secrets Manager
 * - Execute DDL files in dependency order
 * - Wrap each table's DDL in a transaction for atomicity (NFR-2)
 * - Report success/failure per table
 * - Handle existing objects gracefully (IF NOT EXISTS)
 * - Load CSV data into tables
 * - Manage constraints for bulk loading
 */

import pg from 'pg';
import {
  getCredentialsFromSecret,
  createPool,
  executeInTransaction,
  executeQuery,
  type DbCredentials,
} from './psql-runner.js';

export { getCredentialsFromSecret, createPool, type DbCredentials } from './psql-runner.js';

export interface TableResult {
  table: string;
  success: boolean;
  error?: string;
  rowsAffected?: number;
}

export interface LoadResult {
  totalFiles: number;
  successful: number;
  failed: number;
  results: TableResult[];
}

export interface LoaderInterface {
  executeSchema(ddlFiles: string[], connectionString: string): Promise<LoadResult>;
  loadData(csvFiles: string[], connectionString: string): Promise<LoadResult[]>;
  disableConstraints(tables: string[]): Promise<void>;
  enableConstraints(tables: string[]): Promise<void>;
  analyze(tables: string[]): Promise<void>;
}

/**
 * Extract a table name from a DDL string.
 * Looks for CREATE TABLE [IF NOT EXISTS] <name>
 */
export function extractTableName(ddl: string): string {
  const match = ddl.match(
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[^"(\s]+"?)/i
  );
  if (match) {
    return match[1].replace(/"/g, '');
  }
  return 'unknown';
}

/**
 * Extract the filename (without extension) from a file path.
 */
function fileBaseName(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/');
  const fileName = parts[parts.length - 1];
  return fileName.replace(/\.[^.]+$/, '');
}

export class Loader implements LoaderInterface {
  private pool: pg.Pool | null = null;

  /**
   * Execute DDL files against Aurora PostgreSQL.
   *
   * @param ddlStatements - Array of DDL SQL strings (already in dependency order)
   * @param secretArn - AWS Secrets Manager ARN for database credentials
   * @returns LoadResult with per-table success/failure reporting
   */
  async executeSchema(
    ddlStatements: string[],
    secretArn: string
  ): Promise<LoadResult> {
    const results: TableResult[] = [];
    let successful = 0;
    let failed = 0;

    const credentials = await getCredentialsFromSecret(secretArn);
    const pool = createPool(credentials);
    this.pool = pool;

    try {
      for (const ddl of ddlStatements) {
        const tableName = extractTableName(ddl);

        try {
          await executeInTransaction(pool, ddl);
          results.push({ table: tableName, success: true });
          successful++;
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          results.push({
            table: tableName,
            success: false,
            error: errorMessage,
          });
          failed++;
          // Continue on failure - don't stop the whole batch (NFR-2)
        }
      }
    } finally {
      await pool.end();
      this.pool = null;
    }

    return {
      totalFiles: ddlStatements.length,
      successful,
      failed,
      results,
    };
  }

  /**
   * Load CSV data into Aurora PostgreSQL tables using COPY command.
   *
   * @param csvStatements - Array of COPY SQL statements
   * @param secretArn - AWS Secrets Manager ARN for database credentials
   * @returns Array of LoadResult per file
   */
  async loadData(
    csvStatements: string[],
    secretArn: string
  ): Promise<LoadResult[]> {
    const credentials = await getCredentialsFromSecret(secretArn);
    const pool = createPool(credentials);
    this.pool = pool;

    const loadResults: LoadResult[] = [];

    try {
      for (const stmt of csvStatements) {
        const tableName = fileBaseName(stmt) || 'unknown';
        const results: TableResult[] = [];

        try {
          const result = await executeQuery(pool, stmt);
          results.push({
            table: tableName,
            success: true,
            rowsAffected: result.rowCount ?? 0,
          });
          loadResults.push({
            totalFiles: 1,
            successful: 1,
            failed: 0,
            results,
          });
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          results.push({
            table: tableName,
            success: false,
            error: errorMessage,
          });
          loadResults.push({
            totalFiles: 1,
            successful: 0,
            failed: 1,
            results,
          });
        }
      }
    } finally {
      await pool.end();
      this.pool = null;
    }

    return loadResults;
  }

  /**
   * Disable foreign key constraints on specified tables.
   * Uses ALTER TABLE ... DISABLE TRIGGER ALL for bulk loading performance.
   */
  async disableConstraints(tables: string[]): Promise<void> {
    if (!this.pool) {
      throw new Error('No active database connection. Call executeSchema or loadData first.');
    }

    for (const table of tables) {
      await executeQuery(this.pool, `ALTER TABLE ${table} DISABLE TRIGGER ALL`);
    }
  }

  /**
   * Re-enable foreign key constraints on specified tables.
   */
  async enableConstraints(tables: string[]): Promise<void> {
    if (!this.pool) {
      throw new Error('No active database connection. Call executeSchema or loadData first.');
    }

    for (const table of tables) {
      await executeQuery(this.pool, `ALTER TABLE ${table} ENABLE TRIGGER ALL`);
    }
  }

  /**
   * Run ANALYZE on specified tables to update statistics after bulk load.
   */
  async analyze(tables: string[]): Promise<void> {
    if (!this.pool) {
      throw new Error('No active database connection. Call executeSchema or loadData first.');
    }

    for (const table of tables) {
      await executeQuery(this.pool, `ANALYZE ${table}`);
    }
  }
}
