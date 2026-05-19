/**
 * MCP Tool definitions and handlers for the Access-to-Aurora migration pipeline.
 *
 * Implements all 9 tools defined in the design spec (FR-7.2):
 * 1. list_tables
 * 2. export_schema
 * 3. export_data
 * 4. transform_ddl
 * 5. deploy_cluster
 * 6. load_schema
 * 7. load_data
 * 8. validate
 * 9. full_migration
 *
 * Each tool returns structured JSON responses (FR-7.3):
 * { success: boolean, data?: any, error?: string }
 *
 * NFR-3: Credentials are never exposed in tool responses.
 */

import { z } from 'zod/v3';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Extractor } from '../extractor/index.js';
import { Transformer } from '../transformer/index.js';
import { Loader } from '../loader/index.js';
import { DataLoader } from '../loader/data-loader.js';
import { Validator } from '../validator/index.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const execFileAsync = promisify(execFile);

/**
 * Create a structured success response.
 */
function successResponse(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ success: true, data }, null, 2),
      },
    ],
  };
}

/**
 * Create a structured error response.
 */
function errorResponse(error: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ success: false, error }, null, 2),
      },
    ],
    isError: true,
  };
}

/**
 * Register all 9 migration tools on the MCP server.
 */
export function registerTools(server: McpServer): void {
  const extractor = new Extractor();
  const transformer = new Transformer();

  // ─── Tool 1: list_tables ───────────────────────────────────────────────────
  server.tool(
    'list_tables',
    'List all tables in an Access database',
    {
      db_path: z.string().describe('Path to .mdb/.accdb file'),
    },
    async ({ db_path }) => {
      try {
        const tables = await extractor.listTables(db_path);
        return successResponse({ tables, count: tables.length });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(message);
      }
    }
  );

  // ─── Tool 2: export_schema ─────────────────────────────────────────────────
  server.tool(
    'export_schema',
    'Export DDL for tables in PostgreSQL dialect',
    {
      db_path: z.string().describe('Path to .mdb/.accdb file'),
      tables: z
        .array(z.string())
        .optional()
        .describe('Tables to export (empty = all)'),
      output_dir: z
        .string()
        .optional()
        .describe('Directory to write DDL files'),
    },
    async ({ db_path, tables, output_dir }) => {
      try {
        let targetTables = tables;
        if (!targetTables || targetTables.length === 0) {
          targetTables = await extractor.listTables(db_path);
        }

        const schemas = new Map<string, string>();
        for (const table of targetTables) {
          const ddl = await extractor.exportSchema(db_path, table);
          schemas.set(table, ddl);
        }

        // Write to output directory if specified
        if (output_dir) {
          const ddlDir = join(output_dir, 'ddl');
          await mkdir(ddlDir, { recursive: true });
          for (const [table, ddl] of schemas) {
            const fileName = `${table.toLowerCase().replace(/\s+/g, '_')}.sql`;
            await writeFile(join(ddlDir, fileName), ddl, 'utf-8');
          }
        }

        const result: Record<string, string> = {};
        for (const [table, ddl] of schemas) {
          result[table] = ddl;
        }

        return successResponse({
          tables_exported: targetTables.length,
          output_dir: output_dir ? join(output_dir, 'ddl') : undefined,
          schemas: result,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(message);
      }
    }
  );

  // ─── Tool 3: export_data ───────────────────────────────────────────────────
  server.tool(
    'export_data',
    'Export table data to CSV files',
    {
      db_path: z.string().describe('Path to .mdb/.accdb file'),
      tables: z
        .array(z.string())
        .optional()
        .describe('Tables to export (empty = all)'),
      output_dir: z.string().describe('Directory to write CSV files'),
    },
    async ({ db_path, tables, output_dir }) => {
      try {
        let targetTables = tables;
        if (!targetTables || targetTables.length === 0) {
          targetTables = await extractor.listTables(db_path);
        }

        const dataDir = join(output_dir, 'data');
        const exportedFiles: string[] = [];

        for (const table of targetTables) {
          const filePath = await extractor.exportData(db_path, table, dataDir);
          exportedFiles.push(filePath);
        }

        return successResponse({
          tables_exported: targetTables.length,
          output_dir: dataDir,
          files: exportedFiles,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(message);
      }
    }
  );

  // ─── Tool 4: transform_ddl ────────────────────────────────────────────────
  server.tool(
    'transform_ddl',
    'Transform raw mdbtools DDL to Aurora PG compatible SQL',
    {
      input_dir: z
        .string()
        .describe('Directory containing raw DDL files'),
      output_dir: z
        .string()
        .optional()
        .describe('Directory to write transformed DDL (defaults to input_dir/transformed)'),
    },
    async ({ input_dir, output_dir }) => {
      try {
        const resolvedInput = resolve(input_dir);
        const resolvedOutput = output_dir
          ? resolve(output_dir)
          : join(resolvedInput, 'transformed');

        await mkdir(resolvedOutput, { recursive: true });

        // Read all .sql files from input directory
        const files = await readdir(resolvedInput);
        const sqlFiles = files.filter((f) => f.endsWith('.sql'));

        if (sqlFiles.length === 0) {
          return errorResponse(`No .sql files found in ${resolvedInput}`);
        }

        const results: Array<{ file: string; success: boolean; error?: string }> = [];

        for (const file of sqlFiles) {
          try {
            const rawDDL = await readFile(join(resolvedInput, file), 'utf-8');
            const transformed = transformer.transformDDL(rawDDL);
            await writeFile(join(resolvedOutput, file), transformed, 'utf-8');
            results.push({ file, success: true });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ file, success: false, error: message });
          }
        }

        const successful = results.filter((r) => r.success).length;
        const failed = results.filter((r) => !r.success).length;

        return successResponse({
          total_files: sqlFiles.length,
          successful,
          failed,
          output_dir: resolvedOutput,
          results,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(message);
      }
    }
  );

  // ─── Tool 5: deploy_cluster ────────────────────────────────────────────────
  server.tool(
    'deploy_cluster',
    'Deploy Aurora PostgreSQL Serverless v2 cluster via CDK',
    {
      stack_name: z.string().describe('CloudFormation stack name'),
      database_name: z.string().describe('Database name to create'),
      vpc_id: z
        .string()
        .optional()
        .describe('Optional existing VPC ID'),
    },
    async ({ stack_name, database_name, vpc_id }) => {
      try {
        const infraDir = resolve(__dirname, '../../infra');
        const args = [
          'deploy',
          stack_name,
          '--require-approval',
          'never',
          '--outputs-file',
          '/tmp/cdk-outputs.json',
          '-c',
          `databaseName=${database_name}`,
        ];

        if (vpc_id) {
          args.push('-c', `vpcId=${vpc_id}`);
        }

        const { stdout, stderr } = await execFileAsync('npx', ['cdk', ...args], {
          cwd: infraDir,
          timeout: 600000, // 10 minute timeout for CDK deploy
          env: { ...process.env },
        });

        // Read CDK outputs (NFR-3: do not expose credentials)
        let outputs: Record<string, unknown> = {};
        try {
          const outputsContent = await readFile('/tmp/cdk-outputs.json', 'utf-8');
          const parsed = JSON.parse(outputsContent);
          outputs = parsed[stack_name] || {};
        } catch {
          // Outputs file may not exist if deploy had issues
        }

        // Filter out any credential-related outputs (NFR-3)
        const safeOutputs: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(outputs)) {
          if (
            !key.toLowerCase().includes('password') &&
            !key.toLowerCase().includes('credential')
          ) {
            safeOutputs[key] = value;
          }
        }

        return successResponse({
          stack_name,
          database_name,
          outputs: safeOutputs,
          message: 'Cluster deployed successfully',
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(`CDK deployment failed: ${message}`);
      }
    }
  );

  // ─── Tool 6: load_schema ───────────────────────────────────────────────────
  server.tool(
    'load_schema',
    'Execute DDL against Aurora PostgreSQL cluster',
    {
      ddl_dir: z.string().describe('Directory containing transformed DDL files'),
      secret_arn: z
        .string()
        .describe('Secrets Manager ARN for DB credentials'),
    },
    async ({ ddl_dir, secret_arn }) => {
      try {
        const resolvedDir = resolve(ddl_dir);
        const files = await readdir(resolvedDir);
        const sqlFiles = files.filter((f) => f.endsWith('.sql')).sort();

        if (sqlFiles.length === 0) {
          return errorResponse(`No .sql files found in ${resolvedDir}`);
        }

        // Read all DDL statements
        const ddlStatements: string[] = [];
        for (const file of sqlFiles) {
          const content = await readFile(join(resolvedDir, file), 'utf-8');
          ddlStatements.push(content);
        }

        const loader = new Loader();
        const result = await loader.executeSchema(ddlStatements, secret_arn);

        return successResponse({
          total_files: result.totalFiles,
          successful: result.successful,
          failed: result.failed,
          results: result.results,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(`Schema loading failed: ${message}`);
      }
    }
  );

  // ─── Tool 7: load_data ─────────────────────────────────────────────────────
  server.tool(
    'load_data',
    'Load CSV data into Aurora PostgreSQL tables',
    {
      csv_dir: z.string().describe('Directory containing CSV files'),
      secret_arn: z
        .string()
        .describe('Secrets Manager ARN for DB credentials'),
      batch_size: z
        .number()
        .optional()
        .default(10000)
        .describe('Batch size for data loading'),
    },
    async ({ csv_dir, secret_arn }) => {
      try {
        const dataLoader = new DataLoader();
        const report = await dataLoader.load(csv_dir, secret_arn);

        return successResponse({
          total_files: report.totalFiles,
          successful: report.successful,
          failed: report.failed,
          total_rows: report.totalRows,
          duration_ms: report.durationMs,
          tables: report.tables.map((t) => ({
            table: t.table,
            success: t.success,
            rows_loaded: t.rowsLoaded,
            error: t.error,
          })),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(`Data loading failed: ${message}`);
      }
    }
  );

  // ─── Tool 8: validate ──────────────────────────────────────────────────────
  server.tool(
    'validate',
    'Validate migration: compare source and target row counts',
    {
      db_path: z.string().describe('Path to source .mdb/.accdb file'),
      secret_arn: z
        .string()
        .describe('Secrets Manager ARN for DB credentials'),
    },
    async ({ db_path, secret_arn }) => {
      try {
        // Create a PG connection adapter using the Loader's credential retrieval
        const { getCredentialsFromSecret, createPool } = await import(
          '../loader/psql-runner.js'
        );
        const credentials = await getCredentialsFromSecret(secret_arn);
        const pool = createPool(credentials);

        const pgAdapter = {
          query: async (sql: string) => {
            const result = await pool.query(sql);
            return { rows: result.rows as Record<string, unknown>[] };
          },
        };

        const validator = new Validator(extractor);
        const report = await validator.compareRowCounts(db_path, pgAdapter);

        await pool.end();

        return successResponse({
          passed: report.errors.length === 0,
          total_tables: report.rowCountResults.length,
          matched: report.rowCountResults.filter((r) => r.match).length,
          mismatched: report.rowCountResults.filter((r) => !r.match).length,
          details: report.rowCountResults.map((r) => ({
            table: r.table,
            source_count: r.sourceCount,
            target_count: r.targetCount,
            match: r.match,
          })),
          errors: report.errors,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(`Validation failed: ${message}`);
      }
    }
  );

  // ─── Tool 9: full_migration ────────────────────────────────────────────────
  server.tool(
    'full_migration',
    'Run complete end-to-end migration pipeline',
    {
      db_path: z.string().describe('Path to source .mdb/.accdb file'),
      database_name: z.string().describe('Target database name'),
      stack_name: z
        .string()
        .optional()
        .default('access-migration')
        .describe('CloudFormation stack name'),
      output_dir: z
        .string()
        .optional()
        .default('./migrations')
        .describe('Output directory for intermediate files'),
    },
    async ({ db_path, database_name, stack_name, output_dir }) => {
      const steps: Array<{ step: string; success: boolean; data?: unknown; error?: string }> = [];
      const resolvedOutput = resolve(output_dir);

      try {
        // Step 1: List tables
        const tables = await extractor.listTables(db_path);
        steps.push({
          step: 'list_tables',
          success: true,
          data: { count: tables.length, tables },
        });

        // Step 2: Export schemas
        const ddlDir = join(resolvedOutput, 'ddl');
        await mkdir(ddlDir, { recursive: true });
        for (const table of tables) {
          const ddl = await extractor.exportSchema(db_path, table);
          const fileName = `${table.toLowerCase().replace(/\s+/g, '_')}.sql`;
          await writeFile(join(ddlDir, fileName), ddl, 'utf-8');
        }
        steps.push({
          step: 'export_schema',
          success: true,
          data: { tables_exported: tables.length, output_dir: ddlDir },
        });

        // Step 3: Export data
        const dataDir = join(resolvedOutput, 'data');
        for (const table of tables) {
          await extractor.exportData(db_path, table, dataDir);
        }
        steps.push({
          step: 'export_data',
          success: true,
          data: { tables_exported: tables.length, output_dir: dataDir },
        });

        // Step 4: Transform DDL
        const transformedDir = join(resolvedOutput, 'transformed');
        await mkdir(transformedDir, { recursive: true });
        const ddlFiles = await readdir(ddlDir);
        for (const file of ddlFiles.filter((f) => f.endsWith('.sql'))) {
          const rawDDL = await readFile(join(ddlDir, file), 'utf-8');
          const transformed = transformer.transformDDL(rawDDL);
          await writeFile(join(transformedDir, file), transformed, 'utf-8');
        }
        steps.push({
          step: 'transform_ddl',
          success: true,
          data: { files_transformed: ddlFiles.length, output_dir: transformedDir },
        });

        // Step 5: Deploy cluster
        const infraDir = resolve(__dirname, '../../infra');
        const cdkArgs = [
          'deploy',
          stack_name,
          '--require-approval',
          'never',
          '--outputs-file',
          '/tmp/cdk-outputs.json',
          '-c',
          `databaseName=${database_name}`,
        ];

        await execFileAsync('npx', ['cdk', ...cdkArgs], {
          cwd: infraDir,
          timeout: 600000,
          env: { ...process.env },
        });

        let secretArn = '';
        try {
          const outputsContent = await readFile('/tmp/cdk-outputs.json', 'utf-8');
          const parsed = JSON.parse(outputsContent);
          const stackOutputs = parsed[stack_name] || {};
          // Look for secret ARN in outputs
          for (const [key, value] of Object.entries(stackOutputs)) {
            if (key.toLowerCase().includes('secret') && typeof value === 'string') {
              secretArn = value;
              break;
            }
          }
        } catch {
          // Continue without outputs
        }

        steps.push({
          step: 'deploy_cluster',
          success: true,
          data: { stack_name, database_name },
        });

        if (!secretArn) {
          steps.push({
            step: 'load_schema',
            success: false,
            error: 'Could not determine secret ARN from CDK outputs',
          });
          return successResponse({ steps, completed: false });
        }

        // Step 6: Load schema
        const transformedFiles = await readdir(transformedDir);
        const ddlStatements: string[] = [];
        for (const file of transformedFiles.filter((f) => f.endsWith('.sql'))) {
          const content = await readFile(join(transformedDir, file), 'utf-8');
          ddlStatements.push(content);
        }

        const loader = new Loader();
        const schemaResult = await loader.executeSchema(ddlStatements, secretArn);
        steps.push({
          step: 'load_schema',
          success: schemaResult.failed === 0,
          data: {
            successful: schemaResult.successful,
            failed: schemaResult.failed,
          },
        });

        // Step 7: Load data
        const dataLoader = new DataLoader();
        const loadReport = await dataLoader.load(dataDir, secretArn);
        steps.push({
          step: 'load_data',
          success: loadReport.failed === 0,
          data: {
            successful: loadReport.successful,
            failed: loadReport.failed,
            total_rows: loadReport.totalRows,
          },
        });

        // Step 8: Validate
        const { getCredentialsFromSecret, createPool } = await import(
          '../loader/psql-runner.js'
        );
        const credentials = await getCredentialsFromSecret(secretArn);
        const pool = createPool(credentials);

        const pgAdapter = {
          query: async (sql: string) => {
            const result = await pool.query(sql);
            return { rows: result.rows as Record<string, unknown>[] };
          },
        };

        const validator = new Validator(extractor);
        const validationReport = await validator.compareRowCounts(db_path, pgAdapter);
        await pool.end();

        steps.push({
          step: 'validate',
          success: validationReport.errors.length === 0,
          data: {
            matched: validationReport.rowCountResults.filter((r) => r.match).length,
            mismatched: validationReport.rowCountResults.filter((r) => !r.match).length,
          },
        });

        const allSuccessful = steps.every((s) => s.success);
        return successResponse({
          completed: allSuccessful,
          steps,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        steps.push({
          step: 'pipeline_error',
          success: false,
          error: message,
        });
        return successResponse({ completed: false, steps });
      }
    }
  );
}
