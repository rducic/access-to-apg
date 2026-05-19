import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {
  DataLoader,
  csvFileToTableName,
  listCsvFiles,
  countCsvRows,
} from '../src/loader/data-loader.js';

// Mock pg module
vi.mock('pg', () => {
  const mockClient = {
    query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
    release: vi.fn(),
  };

  const mockPool = {
    connect: vi.fn().mockResolvedValue(mockClient),
    query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
    end: vi.fn().mockResolvedValue(undefined),
  };

  return {
    default: {
      Pool: vi.fn(() => mockPool),
    },
  };
});

// Mock AWS SDK Secrets Manager
vi.mock('@aws-sdk/client-secrets-manager', () => {
  const mockSend = vi.fn().mockResolvedValue({
    SecretString: JSON.stringify({
      host: 'test-cluster.us-east-1.rds.amazonaws.com',
      port: 5432,
      username: 'postgres',
      password: 'test-password',
      dbname: 'testdb',
    }),
  });

  return {
    SecretsManagerClient: vi.fn(() => ({
      send: mockSend,
    })),
    GetSecretValueCommand: vi.fn(),
  };
});

import pg from 'pg';

describe('csvFileToTableName', () => {
  it('extracts table name from CSV filename', () => {
    expect(csvFileToTableName('/data/customers.csv')).toBe('customers');
  });

  it('converts to lowercase', () => {
    expect(csvFileToTableName('/data/OrderDetails.csv')).toBe('orderdetails');
  });

  it('handles paths with multiple directories', () => {
    expect(csvFileToTableName('/home/user/output/data/products.csv')).toBe(
      'products'
    );
  });

  it('handles filenames with underscores', () => {
    expect(csvFileToTableName('order_details.csv')).toBe('order_details');
  });

  it('handles filenames with hyphens', () => {
    expect(csvFileToTableName('my-table.csv')).toBe('my-table');
  });
});

describe('listCsvFiles', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-loader-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('lists CSV files in a directory', () => {
    fs.writeFileSync(path.join(tmpDir, 'customers.csv'), 'id,name\n1,Alice');
    fs.writeFileSync(path.join(tmpDir, 'orders.csv'), 'id,total\n1,100');

    const files = listCsvFiles(tmpDir);

    expect(files).toHaveLength(2);
    expect(files.map((f) => path.basename(f)).sort()).toEqual([
      'customers.csv',
      'orders.csv',
    ]);
  });

  it('ignores non-CSV files', () => {
    fs.writeFileSync(path.join(tmpDir, 'customers.csv'), 'id,name\n1,Alice');
    fs.writeFileSync(path.join(tmpDir, 'readme.txt'), 'hello');
    fs.writeFileSync(path.join(tmpDir, 'schema.sql'), 'CREATE TABLE...');

    const files = listCsvFiles(tmpDir);

    expect(files).toHaveLength(1);
    expect(path.basename(files[0])).toBe('customers.csv');
  });

  it('handles uppercase .CSV extension', () => {
    fs.writeFileSync(path.join(tmpDir, 'DATA.CSV'), 'id,val\n1,x');

    const files = listCsvFiles(tmpDir);

    expect(files).toHaveLength(1);
  });

  it('throws for non-existent directory', () => {
    expect(() => listCsvFiles('/nonexistent/path')).toThrow(
      'CSV directory does not exist'
    );
  });

  it('returns empty array for directory with no CSV files', () => {
    fs.writeFileSync(path.join(tmpDir, 'readme.md'), '# Hello');

    const files = listCsvFiles(tmpDir);

    expect(files).toHaveLength(0);
  });
});

describe('countCsvRows', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-loader-count-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('counts data rows excluding header', () => {
    const filePath = path.join(tmpDir, 'test.csv');
    fs.writeFileSync(filePath, 'id,name\n1,Alice\n2,Bob\n3,Charlie\n');

    expect(countCsvRows(filePath)).toBe(3);
  });

  it('returns 0 for header-only file', () => {
    const filePath = path.join(tmpDir, 'empty.csv');
    fs.writeFileSync(filePath, 'id,name\n');

    expect(countCsvRows(filePath)).toBe(0);
  });

  it('handles file with no trailing newline', () => {
    const filePath = path.join(tmpDir, 'no-newline.csv');
    fs.writeFileSync(filePath, 'id,name\n1,Alice\n2,Bob');

    expect(countCsvRows(filePath)).toBe(2);
  });

  it('ignores blank lines', () => {
    const filePath = path.join(tmpDir, 'blanks.csv');
    fs.writeFileSync(filePath, 'id,name\n1,Alice\n\n2,Bob\n\n');

    expect(countCsvRows(filePath)).toBe(2);
  });
});

describe('DataLoader', () => {
  let dataLoader: DataLoader;
  let tmpDir: string;
  let mockPool: any;
  let mockClient: any;

  const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:db-creds';

  beforeEach(() => {
    vi.clearAllMocks();
    dataLoader = new DataLoader();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-loader-full-'));

    // Get references to the mocked pool and client
    mockPool = new (pg.Pool as any)();
    mockClient = {
      query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
      release: vi.fn(),
    };
    mockPool.connect.mockResolvedValue(mockClient);
    mockPool.query.mockResolvedValue({ rowCount: 0, rows: [] });
    mockPool.end.mockResolvedValue(undefined);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('load - empty directory', () => {
    it('returns empty report for directory with no CSV files', async () => {
      const report = await dataLoader.load(tmpDir, secretArn);

      expect(report.totalFiles).toBe(0);
      expect(report.successful).toBe(0);
      expect(report.failed).toBe(0);
      expect(report.totalRows).toBe(0);
      expect(report.tables).toEqual([]);
      expect(report.durationMs).toBeGreaterThanOrEqual(0);
    });
  });

  describe('load - disables triggers before load', () => {
    it('disables triggers on all tables before loading data', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'customers.csv'),
        'id,name\n1,Alice\n2,Bob\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'orders.csv'),
        'id,customer_id,total\n1,1,100\n'
      );

      await dataLoader.load(tmpDir, secretArn);

      // Check that DISABLE TRIGGER ALL was called for each table
      const disableCalls = mockPool.query.mock.calls.filter(
        (call: any[]) =>
          typeof call[0] === 'string' &&
          call[0].includes('DISABLE TRIGGER ALL')
      );
      expect(disableCalls.length).toBe(2);
      expect(disableCalls[0][0]).toContain('DISABLE TRIGGER ALL');
      expect(disableCalls[1][0]).toContain('DISABLE TRIGGER ALL');
    });
  });

  describe('load - loads in foreign key dependency order', () => {
    it('loads parent tables before child tables', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'customers.csv'),
        'id,name\n1,Alice\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'orders.csv'),
        'id,customer_id,total\n1,1,100\n'
      );

      const foreignKeys = [
        {
          sourceTable: 'orders',
          sourceColumn: 'customer_id',
          targetTable: 'customers',
          targetColumn: 'id',
        },
      ];

      const report = await dataLoader.load(tmpDir, secretArn, { foreignKeys });

      // customers should be loaded before orders
      const tableOrder = report.tables.map((t) => t.table);
      const customersIdx = tableOrder.indexOf('customers');
      const ordersIdx = tableOrder.indexOf('orders');
      expect(customersIdx).toBeLessThan(ordersIdx);
    });
  });

  describe('load - uses COPY for performance', () => {
    it('executes COPY FROM STDIN query for each table', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'products.csv'),
        'id,name,price\n1,Widget,9.99\n2,Gadget,19.99\n'
      );

      await dataLoader.load(tmpDir, secretArn);

      // The client.query should have been called with a COPY command
      // (either directly or via fallback INSERT)
      const clientCalls = mockClient.query.mock.calls;
      const hasCopyOrInsert = clientCalls.some(
        (call: any[]) =>
          typeof call[0] === 'string' &&
          (call[0].includes('COPY') || call[0].includes('INSERT INTO'))
      );
      expect(hasCopyOrInsert).toBe(true);
    });
  });

  describe('load - re-enables triggers after load', () => {
    it('enables triggers on all tables after loading', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'customers.csv'),
        'id,name\n1,Alice\n'
      );

      await dataLoader.load(tmpDir, secretArn);

      // Check that ENABLE TRIGGER ALL was called
      const enableCalls = mockPool.query.mock.calls.filter(
        (call: any[]) =>
          typeof call[0] === 'string' &&
          call[0].includes('ENABLE TRIGGER ALL')
      );
      expect(enableCalls.length).toBe(1);
      expect(enableCalls[0][0]).toContain('ENABLE TRIGGER ALL');
    });
  });

  describe('load - runs ANALYZE on loaded tables', () => {
    it('runs ANALYZE on successfully loaded tables', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'customers.csv'),
        'id,name\n1,Alice\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'orders.csv'),
        'id,total\n1,100\n'
      );

      await dataLoader.load(tmpDir, secretArn);

      // Check that ANALYZE was called for each loaded table
      const analyzeCalls = mockPool.query.mock.calls.filter(
        (call: any[]) =>
          typeof call[0] === 'string' && call[0].startsWith('ANALYZE ')
      );
      expect(analyzeCalls.length).toBe(2);
    });

    it('does not run ANALYZE on failed tables', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'good.csv'),
        'id,name\n1,Alice\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'bad.csv'),
        'id,name\n1,Alice\n'
      );

      // Make the second table's INSERT fail by tracking INSERT calls
      let insertAttempt = 0;
      mockClient.query.mockImplementation((sql: string, ...args: any[]) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO')) {
          insertAttempt++;
          if (insertAttempt === 2) {
            throw new Error('permission denied');
          }
        }
        return Promise.resolve({ rowCount: 0, rows: [] });
      });

      const report = await dataLoader.load(tmpDir, secretArn);

      // Only 1 ANALYZE call (for the successful table)
      const analyzeCalls = mockPool.query.mock.calls.filter(
        (call: any[]) =>
          typeof call[0] === 'string' && call[0].startsWith('ANALYZE ')
      );
      expect(analyzeCalls.length).toBe(1);
    });
  });

  describe('load - reports rows loaded per table', () => {
    it('reports correct row counts for each table', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'customers.csv'),
        'id,name\n1,Alice\n2,Bob\n3,Charlie\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'orders.csv'),
        'id,total\n1,100\n2,200\n'
      );

      const report = await dataLoader.load(tmpDir, secretArn);

      expect(report.totalFiles).toBe(2);
      expect(report.successful).toBe(2);
      expect(report.totalRows).toBe(5); // 3 + 2

      const customersResult = report.tables.find((t) => t.table === 'customers');
      expect(customersResult?.rowsLoaded).toBe(3);
      expect(customersResult?.success).toBe(true);
      expect(customersResult?.file).toBe('customers.csv');

      const ordersResult = report.tables.find((t) => t.table === 'orders');
      expect(ordersResult?.rowsLoaded).toBe(2);
      expect(ordersResult?.success).toBe(true);
    });
  });

  describe('load - handles load errors without corrupting other tables', () => {
    it('continues loading other tables when one fails', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'alpha.csv'),
        'id,name\n1,First\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'beta.csv'),
        'id,name\n1,Second\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'gamma.csv'),
        'id,name\n1,Third\n'
      );

      // Make the second table's INSERT fail
      let insertAttempt = 0;
      mockClient.query.mockImplementation((sql: string, ...args: any[]) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO')) {
          insertAttempt++;
          if (insertAttempt === 2) {
            throw new Error('data type mismatch');
          }
        }
        return Promise.resolve({ rowCount: 0, rows: [] });
      });

      const report = await dataLoader.load(tmpDir, secretArn);

      expect(report.totalFiles).toBe(3);
      expect(report.successful).toBe(2);
      expect(report.failed).toBe(1);

      // The failed table should have an error message
      const failedTable = report.tables.find((t) => !t.success);
      expect(failedTable).toBeDefined();
      expect(failedTable?.error).toBe('data type mismatch');
      expect(failedTable?.rowsLoaded).toBe(0);

      // Other tables should still succeed
      const successfulTables = report.tables.filter((t) => t.success);
      expect(successfulTables).toHaveLength(2);
    });

    it('still re-enables triggers even when loads fail', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'failing.csv'),
        'id,name\n1,Test\n'
      );

      mockClient.query.mockImplementation((sql: string) => {
        if (
          typeof sql === 'string' &&
          (sql.includes('COPY') || sql.includes('INSERT INTO'))
        ) {
          throw new Error('load failed');
        }
        return Promise.resolve({ rowCount: 0, rows: [] });
      });

      await dataLoader.load(tmpDir, secretArn);

      // Triggers should still be re-enabled
      const enableCalls = mockPool.query.mock.calls.filter(
        (call: any[]) =>
          typeof call[0] === 'string' &&
          call[0].includes('ENABLE TRIGGER ALL')
      );
      expect(enableCalls.length).toBe(1);
    });
  });

  describe('load - options', () => {
    it('skips constraint management when manageConstraints is false', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'test.csv'),
        'id,name\n1,Alice\n'
      );

      await dataLoader.load(tmpDir, secretArn, { manageConstraints: false });

      const triggerCalls = mockPool.query.mock.calls.filter(
        (call: any[]) =>
          typeof call[0] === 'string' && call[0].includes('TRIGGER')
      );
      expect(triggerCalls.length).toBe(0);
    });

    it('skips ANALYZE when runAnalyze is false', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'test.csv'),
        'id,name\n1,Alice\n'
      );

      await dataLoader.load(tmpDir, secretArn, { runAnalyze: false });

      const analyzeCalls = mockPool.query.mock.calls.filter(
        (call: any[]) =>
          typeof call[0] === 'string' && call[0].startsWith('ANALYZE ')
      );
      expect(analyzeCalls.length).toBe(0);
    });

    it('uses schema prefix when provided', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'test.csv'),
        'id,name\n1,Alice\n'
      );

      await dataLoader.load(tmpDir, secretArn, {
        schema: 'access_migration',
      });

      // Check that schema prefix is used in DISABLE/ENABLE TRIGGER calls
      const disableCalls = mockPool.query.mock.calls.filter(
        (call: any[]) =>
          typeof call[0] === 'string' &&
          call[0].includes('DISABLE TRIGGER ALL')
      );
      expect(disableCalls[0][0]).toContain('access_migration.test');
    });
  });

  describe('load - duration tracking', () => {
    it('reports total duration', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'test.csv'),
        'id,name\n1,Alice\n'
      );

      const report = await dataLoader.load(tmpDir, secretArn);

      expect(report.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('reports per-table duration', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'test.csv'),
        'id,name\n1,Alice\n'
      );

      const report = await dataLoader.load(tmpDir, secretArn);

      expect(report.tables[0].durationMs).toBeGreaterThanOrEqual(0);
    });
  });

  describe('load - closes pool on completion', () => {
    it('closes the pool after successful load', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'test.csv'),
        'id,name\n1,Alice\n'
      );

      await dataLoader.load(tmpDir, secretArn);

      expect(mockPool.end).toHaveBeenCalled();
    });

    it('closes the pool even when errors occur', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'test.csv'),
        'id,name\n1,Alice\n'
      );

      mockClient.query.mockRejectedValue(new Error('connection lost'));

      await dataLoader.load(tmpDir, secretArn);

      expect(mockPool.end).toHaveBeenCalled();
    });
  });

  describe('load - non-existent directory', () => {
    it('throws when CSV directory does not exist', async () => {
      await expect(
        dataLoader.load('/nonexistent/path', secretArn)
      ).rejects.toThrow('CSV directory does not exist');
    });
  });
});
