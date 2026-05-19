/**
 * Windows-optimized full pipeline: runs a single PowerShell session for all
 * extraction (schema + data), then transforms DDL to PostgreSQL format.
 *
 * This avoids the per-table process spawning overhead of the standard pipeline.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transformer } from '../src/transformer/index';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));

const DB_PATH = process.env.ACCESS_DB_PATH || '';
if (!DB_PATH) {
  console.error('Error: Set ACCESS_DB_PATH environment variable to your .accdb file path');
  console.error('  Example: set ACCESS_DB_PATH=D:\\path\\to\\database.accdb');
  process.exit(1);
}
const OUTPUT_DIR = join(__dirname, '..', 'migrations');
const SCRIPT_PATH = join(__dirname, 'extract-all.ps1');

async function main() {
  console.log('=== Windows Full Pipeline (Batch Mode) ===\n');
  console.log(`Database: ${DB_PATH}`);
  console.log(`Output:   ${OUTPUT_DIR}\n`);

  // Step 1: Run batch extraction (single PowerShell session)
  console.log('--- Step 1: Batch Extraction (schema + data) ---');
  const startTime = Date.now();

  const { stdout, stderr } = await execFileAsync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-Command',
    `& { . '${SCRIPT_PATH}' -DbPath '${DB_PATH}' -OutputDir '${OUTPUT_DIR}' }`,
  ], { maxBuffer: 200 * 1024 * 1024, timeout: 600000 });

  if (stderr) {
    console.warn('PowerShell warnings:', stderr.substring(0, 500));
  }

  // Parse output
  const lines = stdout.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  for (const line of lines) {
    if (line.startsWith('TABLES_COUNT:')) {
      console.log(`  Tables found: ${line.split(':')[1]}`);
    } else if (line.startsWith('DDL_COMPLETE:')) {
      console.log(`  DDL export: ${line.split(':')[1]}`);
    } else if (line.startsWith('DATA_COMPLETE:')) {
      console.log(`  Data export: ${line.split(':')[1]}`);
    } else if (line.startsWith('DATA_FAIL:')) {
      console.log(`  ✗ ${line.substring(10)}`);
    } else if (line.startsWith('WARN:')) {
      console.log(`  ⚠ ${line.substring(5)}`);
    }
  }

  const extractionTime = Date.now() - startTime;
  console.log(`  Extraction time: ${(extractionTime / 1000).toFixed(1)}s\n`);

  // Step 2: Transform DDL to PostgreSQL
  console.log('--- Step 2: DDL Transformation ---');
  const transformer = new Transformer();
  const ddlDir = join(OUTPUT_DIR, 'ddl');
  const transformedDir = join(OUTPUT_DIR, 'transformed');
  await mkdir(transformedDir, { recursive: true });

  const ddlFiles = (await readdir(ddlDir)).filter(f => f.endsWith('.sql'));
  let transformSuccess = 0;
  let transformFail = 0;

  for (const file of ddlFiles) {
    try {
      const rawDDL = await readFile(join(ddlDir, file), 'utf-8');
      const transformed = transformer.transformDDL(rawDDL);
      await writeFile(join(transformedDir, file), transformed, 'utf-8');
      transformSuccess++;
    } catch (err) {
      console.log(`  ✗ ${file}: ${(err as Error).message}`);
      transformFail++;
    }
  }
  console.log(`  Transformed: ${transformSuccess} success, ${transformFail} failed\n`);

  // Step 3: Summary
  console.log('--- Summary ---');
  const dataDir = join(OUTPUT_DIR, 'data');
  let dataFiles: string[] = [];
  try {
    dataFiles = (await readdir(dataDir)).filter(f => f.endsWith('.csv'));
  } catch { /* dir may not exist if all failed */ }

  console.log(`  Raw DDL files:         ${ddlFiles.length}`);
  console.log(`  Transformed DDL files: ${transformSuccess}`);
  console.log(`  CSV data files:        ${dataFiles.length}`);
  console.log(`  Total time:            ${((Date.now() - startTime) / 1000).toFixed(1)}s`);
  console.log(`  Output directory:      ${OUTPUT_DIR}`);

  // Show sample
  console.log('\n--- Sample Transformed DDL ---');
  try {
    const sampleFiles = ddlFiles.filter(f => f.includes('tblfaultlog') || f.includes('tblactivity'));
    const sampleFile = sampleFiles[0] || ddlFiles[0];
    if (sampleFile) {
      const sample = await readFile(join(transformedDir, sampleFile), 'utf-8');
      console.log(`[${sampleFile}]`);
      console.log(sample.substring(0, 1000));
    }
  } catch {
    console.log('  (no sample available)');
  }

  console.log('\n=== Pipeline Complete ===');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
