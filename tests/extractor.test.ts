import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Extractor, MdbtoolsNotFoundError, DatabaseAccessError, MdbtoolsExecutionError } from '../src/extractor/mdbtools-wrapper.js';
import * as childProcess from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';

// Mock child_process.execFile
vi.mock('node:child_process', () => ({
  execFile: vi.fn(),
}));

// Mock fs/promises
vi.mock('node:fs/promises', () => ({
  access: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  constants: { R_OK: 4 },
}));

// Helper to create a mock execFile that resolves
function mockExecFileSuccess(stdout: string, stderr = '') {
  const mockExecFile = childProcess.execFile as unknown as ReturnType<typeof vi.fn>;
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: any, callback?: (err: Error | null, result: { stdout: string; stderr: string }) => void) => {
      // Handle both (cmd, args, callback) and (cmd, args, opts, callback) signatures
      const cb = typeof _opts === 'function' ? _opts : callback;
      cb!(null, { stdout, stderr });
    }
  );
}

// Helper to create a mock execFile that rejects with ENOENT (binary not found)
function mockExecFileNotFound() {
  const mockExecFile = childProcess.execFile as unknown as ReturnType<typeof vi.fn>;
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: any, callback?: (err: NodeJS.ErrnoException) => void) => {
      const cb = typeof _opts === 'function' ? _opts : callback;
      const err: NodeJS.ErrnoException = new Error('spawn mdb-tables ENOENT');
      err.code = 'ENOENT';
      cb!(err);
    }
  );
}

// Helper to create a mock execFile that rejects with stderr
function mockExecFileError(stderr: string) {
  const mockExecFile = childProcess.execFile as unknown as ReturnType<typeof vi.fn>;
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: any, callback?: (err: Error & { stderr?: string }) => void) => {
      const cb = typeof _opts === 'function' ? _opts : callback;
      const err = new Error('Command failed') as Error & { stderr?: string };
      err.stderr = stderr;
      cb!(err);
    }
  );
}

function mockAccessSuccess() {
  (fsPromises.access as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
}

function mockAccessNotFound() {
  const err: NodeJS.ErrnoException = new Error('ENOENT');
  err.code = 'ENOENT';
  (fsPromises.access as ReturnType<typeof vi.fn>).mockRejectedValue(err);
}

function mockAccessPermissionDenied() {
  const err: NodeJS.ErrnoException = new Error('EACCES');
  err.code = 'EACCES';
  (fsPromises.access as ReturnType<typeof vi.fn>).mockRejectedValue(err);
}

describe('Extractor', () => {
  let extractor: Extractor;

  beforeEach(() => {
    extractor = new Extractor();
    vi.clearAllMocks();
    (fsPromises.mkdir as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    (fsPromises.writeFile as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('listTables', () => {
    it('returns array of table names from mdb-tables output', async () => {
      mockAccessSuccess();
      mockExecFileSuccess('Customers\nOrders\nProducts\n');

      const tables = await extractor.listTables('/path/to/db.mdb');

      expect(tables).toEqual(['Customers', 'Orders', 'Products']);
    });

    it('handles empty database (no tables)', async () => {
      mockAccessSuccess();
      mockExecFileSuccess('');

      const tables = await extractor.listTables('/path/to/empty.mdb');

      expect(tables).toEqual([]);
    });

    it('trims whitespace from table names', async () => {
      mockAccessSuccess();
      mockExecFileSuccess('  Customers  \n  Orders  \n');

      const tables = await extractor.listTables('/path/to/db.mdb');

      expect(tables).toEqual(['Customers', 'Orders']);
    });

    it('throws MdbtoolsNotFoundError when mdb-tables binary is missing', async () => {
      mockAccessSuccess();
      mockExecFileNotFound();

      await expect(extractor.listTables('/path/to/db.mdb')).rejects.toThrow(
        MdbtoolsNotFoundError
      );
    });

    it('throws DatabaseAccessError when file does not exist', async () => {
      mockAccessNotFound();

      await expect(extractor.listTables('/nonexistent/db.mdb')).rejects.toThrow(
        DatabaseAccessError
      );
      await expect(extractor.listTables('/nonexistent/db.mdb')).rejects.toThrow(
        'file does not exist'
      );
    });

    it('throws DatabaseAccessError when file is not readable', async () => {
      mockAccessPermissionDenied();

      await expect(extractor.listTables('/protected/db.mdb')).rejects.toThrow(
        DatabaseAccessError
      );
      await expect(extractor.listTables('/protected/db.mdb')).rejects.toThrow(
        'permission denied'
      );
    });
  });

  describe('exportSchema', () => {
    it('returns DDL string for a single table', async () => {
      const ddl = `CREATE TABLE "Customers" (\n\t"CustomerID" VARCHAR(5),\n\t"CompanyName" VARCHAR(40)\n);\n`;
      mockAccessSuccess();
      mockExecFileSuccess(ddl);

      const result = await extractor.exportSchema('/path/to/db.mdb', 'Customers');

      expect(result).toBe(ddl);
    });

    it('passes correct arguments to mdb-schema', async () => {
      mockAccessSuccess();
      mockExecFileSuccess('CREATE TABLE ...');

      await extractor.exportSchema('/path/to/db.mdb', 'Orders');

      const mockExecFile = childProcess.execFile as unknown as ReturnType<typeof vi.fn>;
      expect(mockExecFile).toHaveBeenCalledWith(
        'mdb-schema',
        ['-T', 'Orders', '/path/to/db.mdb', 'postgres'],
        expect.objectContaining({ maxBuffer: expect.any(Number) }),
        expect.any(Function)
      );
    });

    it('throws MdbtoolsNotFoundError when mdb-schema binary is missing', async () => {
      mockAccessSuccess();
      mockExecFileNotFound();

      await expect(
        extractor.exportSchema('/path/to/db.mdb', 'Customers')
      ).rejects.toThrow(MdbtoolsNotFoundError);
    });

    it('throws MdbtoolsExecutionError on command failure', async () => {
      mockAccessSuccess();
      mockExecFileError('Table "NonExistent" not found');

      await expect(
        extractor.exportSchema('/path/to/db.mdb', 'NonExistent')
      ).rejects.toThrow(MdbtoolsExecutionError);
    });
  });

  describe('exportAllSchemas', () => {
    it('returns a Map of table name to DDL for all tables', async () => {
      mockAccessSuccess();
      const mockExecFile = childProcess.execFile as unknown as ReturnType<typeof vi.fn>;

      // First call: mdb-tables
      mockExecFile.mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: any, callback?: (err: Error | null, result: { stdout: string; stderr: string }) => void) => {
          const cb = typeof _opts === 'function' ? _opts : callback;
          cb!(null, { stdout: 'Customers\nOrders\n', stderr: '' });
        }
      );
      // Second call: mdb-schema for Customers
      mockExecFile.mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: any, callback?: (err: Error | null, result: { stdout: string; stderr: string }) => void) => {
          const cb = typeof _opts === 'function' ? _opts : callback;
          cb!(null, { stdout: 'CREATE TABLE "Customers" (...);', stderr: '' });
        }
      );
      // Third call: mdb-schema for Orders
      mockExecFile.mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: any, callback?: (err: Error | null, result: { stdout: string; stderr: string }) => void) => {
          const cb = typeof _opts === 'function' ? _opts : callback;
          cb!(null, { stdout: 'CREATE TABLE "Orders" (...);', stderr: '' });
        }
      );

      const schemas = await extractor.exportAllSchemas('/path/to/db.mdb');

      expect(schemas.size).toBe(2);
      expect(schemas.get('Customers')).toBe('CREATE TABLE "Customers" (...);');
      expect(schemas.get('Orders')).toBe('CREATE TABLE "Orders" (...);');
    });
  });

  describe('exportData', () => {
    it('writes CSV file and returns the file path', async () => {
      mockAccessSuccess();
      const csvContent = '"CustomerID","CompanyName"\n"ALFKI","Alfreds"\n';
      mockExecFileSuccess(csvContent);

      const result = await extractor.exportData(
        '/path/to/db.mdb',
        'Customers',
        '/output/data'
      );

      expect(result).toBe(path.join('/output/data', 'customers.csv'));
      expect(fsPromises.mkdir).toHaveBeenCalledWith('/output/data', { recursive: true });
      expect(fsPromises.writeFile).toHaveBeenCalledWith(
        path.join('/output/data', 'customers.csv'),
        csvContent,
        'utf-8'
      );
    });

    it('converts table name to lowercase for filename', async () => {
      mockAccessSuccess();
      mockExecFileSuccess('data');

      const result = await extractor.exportData(
        '/path/to/db.mdb',
        'OrderDetails',
        '/output'
      );

      expect(result).toBe(path.join('/output', 'orderdetails.csv'));
    });

    it('replaces spaces in table names with underscores', async () => {
      mockAccessSuccess();
      mockExecFileSuccess('data');

      const result = await extractor.exportData(
        '/path/to/db.mdb',
        'Order Details',
        '/output'
      );

      expect(result).toBe(path.join('/output', 'order_details.csv'));
    });

    it('passes correct arguments to mdb-export', async () => {
      mockAccessSuccess();
      mockExecFileSuccess('csv data');

      await extractor.exportData('/path/to/db.mdb', 'Orders', '/output');

      const mockExecFile = childProcess.execFile as unknown as ReturnType<typeof vi.fn>;
      expect(mockExecFile).toHaveBeenCalledWith(
        'mdb-export',
        ['-D', '%Y-%m-%d %H:%M:%S', '-b', 'strip', '/path/to/db.mdb', 'Orders'],
        expect.objectContaining({ maxBuffer: expect.any(Number) }),
        expect.any(Function)
      );
    });

    it('throws MdbtoolsNotFoundError when mdb-export binary is missing', async () => {
      mockAccessSuccess();
      mockExecFileNotFound();

      await expect(
        extractor.exportData('/path/to/db.mdb', 'Customers', '/output')
      ).rejects.toThrow(MdbtoolsNotFoundError);
    });

    it('throws DatabaseAccessError when file does not exist', async () => {
      mockAccessNotFound();

      await expect(
        extractor.exportData('/nonexistent/db.mdb', 'Customers', '/output')
      ).rejects.toThrow(DatabaseAccessError);
    });
  });

  describe('exportAllData', () => {
    it('exports all tables and returns array of file paths', async () => {
      mockAccessSuccess();
      const mockExecFile = childProcess.execFile as unknown as ReturnType<typeof vi.fn>;

      // mdb-tables call
      mockExecFile.mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: any, callback?: (err: Error | null, result: { stdout: string; stderr: string }) => void) => {
          const cb = typeof _opts === 'function' ? _opts : callback;
          cb!(null, { stdout: 'Customers\nOrders\n', stderr: '' });
        }
      );
      // mdb-export for Customers
      mockExecFile.mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: any, callback?: (err: Error | null, result: { stdout: string; stderr: string }) => void) => {
          const cb = typeof _opts === 'function' ? _opts : callback;
          cb!(null, { stdout: 'customer csv data', stderr: '' });
        }
      );
      // mdb-export for Orders
      mockExecFile.mockImplementationOnce(
        (_cmd: string, _args: string[], _opts: any, callback?: (err: Error | null, result: { stdout: string; stderr: string }) => void) => {
          const cb = typeof _opts === 'function' ? _opts : callback;
          cb!(null, { stdout: 'order csv data', stderr: '' });
        }
      );

      const paths = await extractor.exportAllData('/path/to/db.mdb', '/output');

      expect(paths).toHaveLength(2);
      expect(paths[0]).toBe(path.join('/output', 'customers.csv'));
      expect(paths[1]).toBe(path.join('/output', 'orders.csv'));
    });
  });
});
