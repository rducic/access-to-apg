/**
 * Full pipeline test: Extract, Transform, Export from real Access DB.
 */
import { createExtractor } from '../src/extractor/index';
import { Transformer } from '../src/transformer/index';
import { DataExporter } from '../src/exporter/index';
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.ACCESS_DB_PATH || '';
if (!DB_PATH) {
  console.error('Error: Set ACCESS_DB_PATH environment variable to your .accdb file path');
  console.error('  Example: set ACCESS_DB_PATH=D:\\path\\to\\database.accdb');
  process.exit(1);
}
const OUTPUT_DIR = join(__dirname, '..', 'migrations');

async function main() {
  const extractor = createExtractor();
  const transformer = new Transformer();
  const exporter = new DataExporter(extractor);

  console.log('=== Full Pipeline Test ===\n');

  // Step 1: List tables
  const tables = await extractor.listTables(DB_PATH);
  console.log(`Found ${tables.length} tables\n`);

  // Step 2: Export and transform ALL schemas
  console.log('--- Schema Extraction & Transformation ---');
  const ddlDir = join(OUTPUT_DIR, 'ddl');
  const transformedDir = join(OUTPUT_DIR, 'transformed');
  await mkdir(ddlDir, { recursive: true });
  await mkdir(transformedDir, { recursive: true });

  let schemaSuccess = 0;
  let schemaFail = 0;

  for (const table of tables) {
    try {
      const rawDDL = await extractor.exportSchema(DB_PATH, table);
      const fileName = `${table.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')}.sql`;
      await writeFile(join(ddlDir, fileName), rawDDL, 'utf-8');

      const transformed = transformer.transformDDL(rawDDL);
      await writeFile(join(transformedDir, fileName), transformed, 'utf-8');
      schemaSuccess++;
    } catch (err) {
      console.log(`  ✗ ${table}: ${(err as Error).message}`);
      schemaFail++;
    }
  }
  console.log(`  Schemas: ${schemaSuccess} success, ${schemaFail} failed`);

  // Step 3: Export ALL data
  console.log('\n--- Data Export ---');
  const dataDir = join(OUTPUT_DIR, 'data');
  const manifest = await exporter.exportAll(DB_PATH, dataDir, {
    onProgress: (table, index, total) => {
      process.stdout.write(`\r  Progress: ${index + 1}/${total} (${table})          `);
    },
  });
  console.log(`\n  Tables: ${manifest.successCount}/${manifest.totalTables} success`);
  console.log(`  Total rows: ${manifest.totalRows.toLocaleString()}`);
  console.log(`  Duration: ${new Date(manifest.endTime).getTime() - new Date(manifest.startTime).getTime()}ms`);

  if (manifest.failureCount > 0) {
    console.log(`\n  Failed (${manifest.failureCount}):`);
    manifest.results.filter(r => !r.success).forEach(r => {
      console.log(`    ✗ ${r.table}: ${r.error}`);
    });
  }

  // Step 4: Summary
  console.log('\n--- Output Summary ---');
  const ddlFiles = await readdir(ddlDir);
  const transformedFiles = await readdir(transformedDir);
  const dataFiles = await readdir(dataDir);
  console.log(`  Raw DDL files: ${ddlFiles.filter(f => f.endsWith('.sql')).length}`);
  console.log(`  Transformed DDL files: ${transformedFiles.filter(f => f.endsWith('.sql')).length}`);
  console.log(`  CSV data files: ${dataFiles.filter(f => f.endsWith('.csv')).length}`);
  console.log(`  Output directory: ${OUTPUT_DIR}`);

  // Step 5: Show sample transformed DDL
  console.log('\n--- Sample Transformed DDL (tblFaultLog) ---');
  const { readFile } = await import('node:fs/promises');
  try {
    const sample = await readFile(join(transformedDir, 'tblfaultlog.sql'), 'utf-8');
    console.log(sample);
  } catch {
    console.log('  (file not found)');
  }

  console.log('\n=== Pipeline Complete ===');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
