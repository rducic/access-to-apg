import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { access, constants } from 'node:fs/promises';

const execFileAsync = promisify(execFile);

export interface ExtractorInterface {
  listTables(dbPath: string): Promise<string[]>;
  exportSchema(dbPath: string, table: string): Promise<string>;
  exportAllSchemas(dbPath: string): Promise<Map<string, string>>;
  exportData(dbPath: string, table: string, outputDir: string): Promise<string>;
  exportAllData(dbPath: string, outputDir: string): Promise<string[]>;
}

export class MdbtoolsNotFoundError extends Error {
  constructor(command: string) {
    super(
      `mdbtools command '${command}' not found. ` +
      `Please install mdbtools: sudo apt-get install mdbtools (Debian/Ubuntu) ` +
      `or brew install mdbtools (macOS).`
    );
    this.name = 'MdbtoolsNotFoundError';
  }
}

export class DatabaseAccessError extends Error {
  constructor(dbPath: string, reason: string) {
    super(`Cannot access database '${dbPath}': ${reason}`);
    this.name = 'DatabaseAccessError';
  }
}

export class MdbtoolsExecutionError extends Error {
  constructor(command: string, stderr: string) {
    super(`mdbtools command '${command}' failed: ${stderr}`);
    this.name = 'MdbtoolsExecutionError';
  }
}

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

async function runMdbCommand(
  command: string,
  args: string[]
): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      maxBuffer: 50 * 1024 * 1024, // 50MB buffer for large tables
    });
    // mdbtools sometimes writes warnings to stderr but still succeeds
    if (stderr && !stdout) {
      throw new MdbtoolsExecutionError(`${command} ${args.join(' ')}`, stderr);
    }
    return stdout;
  } catch (err: unknown) {
    const error = err as NodeJS.ErrnoException & { stderr?: string };
    if (error.code === 'ENOENT') {
      throw new MdbtoolsNotFoundError(command);
    }
    if (error.stderr) {
      throw new MdbtoolsExecutionError(
        `${command} ${args.join(' ')}`,
        error.stderr
      );
    }
    throw error;
  }
}

export class Extractor implements ExtractorInterface {
  /**
   * List all tables in an Access database file.
   * Uses `mdb-tables -1` which outputs one table name per line.
   */
  async listTables(dbPath: string): Promise<string[]> {
    await validateDbPath(dbPath);
    const output = await runMdbCommand('mdb-tables', ['-1', dbPath]);
    return output
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  /**
   * Export DDL for a single table in PostgreSQL dialect.
   * Uses `mdb-schema -T <table> <dbfile> postgres`.
   */
  async exportSchema(dbPath: string, table: string): Promise<string> {
    await validateDbPath(dbPath);
    const output = await runMdbCommand('mdb-schema', [
      '-T',
      table,
      dbPath,
      'postgres',
    ]);
    return output;
  }

  /**
   * Export DDL for all tables in the database.
   * Returns a Map of table name → DDL string.
   */
  async exportAllSchemas(dbPath: string): Promise<Map<string, string>> {
    const tables = await this.listTables(dbPath);
    const schemas = new Map<string, string>();

    for (const table of tables) {
      const ddl = await this.exportSchema(dbPath, table);
      schemas.set(table, ddl);
    }

    return schemas;
  }

  /**
   * Export a single table's data to CSV.
   * Uses `mdb-export -D '%Y-%m-%d %H:%M:%S' -b strip <dbfile> <table>`.
   * Writes the CSV to `<outputDir>/<table_name_lowercase>.csv`.
   * Returns the path to the written file.
   */
  async exportData(
    dbPath: string,
    table: string,
    outputDir: string
  ): Promise<string> {
    await validateDbPath(dbPath);
    await mkdir(outputDir, { recursive: true });

    const output = await runMdbCommand('mdb-export', [
      '-D',
      '%Y-%m-%d %H:%M:%S',
      '-b',
      'strip',
      dbPath,
      table,
    ]);

    const fileName = `${table.toLowerCase().replace(/\s+/g, '_')}.csv`;
    const filePath = join(outputDir, fileName);
    await writeFile(filePath, output, 'utf-8');

    return filePath;
  }

  /**
   * Export all tables' data to CSV files.
   * Returns an array of file paths written.
   */
  async exportAllData(dbPath: string, outputDir: string): Promise<string[]> {
    const tables = await this.listTables(dbPath);
    const paths: string[] = [];

    for (const table of tables) {
      const filePath = await this.exportData(dbPath, table, outputDir);
      paths.push(filePath);
    }

    return paths;
  }
}
