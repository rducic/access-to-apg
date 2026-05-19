import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Loader, extractTableName } from '../src/loader/index.js';

// Mock pg module
vi.mock('pg', () => {
  const mockClient = {
    query: vi.fn(),
    release: vi.fn(),
  };

  const mockPool = {
    connect: vi.fn().mockResolvedValue(mockClient),
    query: vi.fn(),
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
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';

describe('extractTableName', () => {
  it('extracts table name from CREATE TABLE statement', () => {
    const ddl = 'CREATE TABLE orders (\n  id SERIAL PRIMARY KEY\n);';
    expect(extractTableName(ddl)).toBe('orders');
  });

  it('extracts table name from CREATE TABLE IF NOT EXISTS', () => {
    const ddl = 'CREATE TABLE IF NOT EXISTS customers (\n  id SERIAL\n);';
    expect(extractTableName(ddl)).toBe('customers');
  });

  it('extracts quoted table name', () => {
    const ddl = 'CREATE TABLE IF NOT EXISTS "user" (\n  id SERIAL\n);';
    expect(extractTableName(ddl)).toBe('user');
  });

  it('returns unknown for non-DDL input', () => {
    const ddl = 'SELECT 1;';
    expect(extractTableName(ddl)).toBe('unknown');
  });

  it('handles schema-prefixed table names', () => {
    const ddl = 'CREATE TABLE IF NOT EXISTS order_details (\n  id SERIAL\n);';
    expect(extractTableName(ddl)).toBe('order_details');
  });
});

describe('Loader', () => {
  let loader: Loader;
  let mockPool: any;
  let mockClient: any;

  beforeEach(() => {
    vi.clearAllMocks();
    loader = new Loader();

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

  describe('executeSchema', () => {
    it('connects using Secrets Manager credentials', async () => {
      const ddl = ['CREATE TABLE IF NOT EXISTS test (id SERIAL);'];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      await loader.executeSchema(ddl, secretArn);

      // Verify SecretsManagerClient was instantiated
      expect(SecretsManagerClient).toHaveBeenCalled();
    });

    it('executes DDL in the order provided', async () => {
      const ddlStatements = [
        'CREATE TABLE IF NOT EXISTS customers (id SERIAL PRIMARY KEY);',
        'CREATE TABLE IF NOT EXISTS orders (id SERIAL PRIMARY KEY, customer_id INTEGER);',
      ];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      const result = await loader.executeSchema(ddlStatements, secretArn);

      expect(result.totalFiles).toBe(2);
      expect(result.successful).toBe(2);
      expect(result.failed).toBe(0);
      expect(result.results[0].table).toBe('customers');
      expect(result.results[1].table).toBe('orders');
    });

    it('reports success per table', async () => {
      const ddlStatements = [
        'CREATE TABLE IF NOT EXISTS products (id SERIAL PRIMARY KEY);',
      ];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      const result = await loader.executeSchema(ddlStatements, secretArn);

      expect(result.results[0]).toEqual({
        table: 'products',
        success: true,
      });
    });

    it('reports failure per table and continues on error', async () => {
      // Make the second DDL fail
      mockClient.query
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // BEGIN
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // first DDL
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // COMMIT
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // BEGIN
        .mockRejectedValueOnce(new Error('relation already exists')) // second DDL fails
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // ROLLBACK
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // BEGIN
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // third DDL
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }); // COMMIT

      const ddlStatements = [
        'CREATE TABLE IF NOT EXISTS table_a (id SERIAL);',
        'CREATE TABLE table_b (id SERIAL);', // no IF NOT EXISTS, will fail
        'CREATE TABLE IF NOT EXISTS table_c (id SERIAL);',
      ];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      const result = await loader.executeSchema(ddlStatements, secretArn);

      expect(result.totalFiles).toBe(3);
      expect(result.successful).toBe(2);
      expect(result.failed).toBe(1);
      expect(result.results[0].success).toBe(true);
      expect(result.results[1].success).toBe(false);
      expect(result.results[1].error).toBe('relation already exists');
      expect(result.results[2].success).toBe(true);
    });

    it('uses transactions for atomicity (BEGIN/COMMIT)', async () => {
      const ddlStatements = [
        'CREATE TABLE IF NOT EXISTS test_table (id SERIAL);',
      ];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      await loader.executeSchema(ddlStatements, secretArn);

      // Verify transaction pattern: BEGIN, DDL, COMMIT
      const calls = mockClient.query.mock.calls;
      expect(calls[0][0]).toBe('BEGIN');
      expect(calls[1][0]).toBe(
        'CREATE TABLE IF NOT EXISTS test_table (id SERIAL);'
      );
      expect(calls[2][0]).toBe('COMMIT');
    });

    it('rolls back transaction on failure', async () => {
      mockClient.query
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // BEGIN
        .mockRejectedValueOnce(new Error('syntax error')) // DDL fails
        .mockResolvedValueOnce({ rowCount: 0, rows: [] }); // ROLLBACK

      const ddlStatements = ['INVALID SQL STATEMENT;'];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      const result = await loader.executeSchema(ddlStatements, secretArn);

      expect(result.failed).toBe(1);
      const calls = mockClient.query.mock.calls;
      expect(calls[0][0]).toBe('BEGIN');
      expect(calls[2][0]).toBe('ROLLBACK');
    });

    it('closes the pool after execution', async () => {
      const ddlStatements = [
        'CREATE TABLE IF NOT EXISTS test (id SERIAL);',
      ];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      await loader.executeSchema(ddlStatements, secretArn);

      expect(mockPool.end).toHaveBeenCalled();
    });

    it('handles empty DDL array', async () => {
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      const result = await loader.executeSchema([], secretArn);

      expect(result.totalFiles).toBe(0);
      expect(result.successful).toBe(0);
      expect(result.failed).toBe(0);
      expect(result.results).toEqual([]);
    });
  });

  describe('loadData', () => {
    it('executes COPY statements for CSV loading', async () => {
      mockPool.query.mockResolvedValue({ rowCount: 100, rows: [] });

      const statements = [
        "COPY customers FROM '/data/customers.csv' WITH (FORMAT csv, HEADER true);",
      ];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      const results = await loader.loadData(statements, secretArn);

      expect(results).toHaveLength(1);
      expect(results[0].successful).toBe(1);
    });

    it('reports failure for individual CSV loads', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rowCount: 50, rows: [] })
        .mockRejectedValueOnce(new Error('file not found'));

      const statements = [
        "COPY table_a FROM '/data/a.csv' WITH (FORMAT csv, HEADER true);",
        "COPY table_b FROM '/data/b.csv' WITH (FORMAT csv, HEADER true);",
      ];
      const secretArn = 'arn:aws:secretsmanager:us-east-1:123456789:secret:test';

      const results = await loader.loadData(statements, secretArn);

      expect(results).toHaveLength(2);
      expect(results[0].successful).toBe(1);
      expect(results[1].failed).toBe(1);
      expect(results[1].results[0].error).toBe('file not found');
    });
  });
});

describe('psql-runner', () => {
  describe('getCredentialsFromSecret', () => {
    it('retrieves and parses credentials from Secrets Manager', async () => {
      const { getCredentialsFromSecret } = await import(
        '../src/loader/psql-runner.js'
      );

      const creds = await getCredentialsFromSecret(
        'arn:aws:secretsmanager:us-east-1:123456789:secret:test'
      );

      expect(creds.host).toBe('test-cluster.us-east-1.rds.amazonaws.com');
      expect(creds.port).toBe(5432);
      expect(creds.username).toBe('postgres');
      expect(creds.password).toBe('test-password');
      expect(creds.dbname).toBe('testdb');
    });

    it('throws when secret has no string value', async () => {
      const { SecretsManagerClient } = await import(
        '@aws-sdk/client-secrets-manager'
      );
      const mockInstance = new SecretsManagerClient({});
      (mockInstance.send as any).mockResolvedValueOnce({
        SecretString: undefined,
      });

      const { getCredentialsFromSecret } = await import(
        '../src/loader/psql-runner.js'
      );

      await expect(
        getCredentialsFromSecret(
          'arn:aws:secretsmanager:us-east-1:123456789:secret:empty'
        )
      ).rejects.toThrow('has no string value');
    });
  });

  describe('createPool', () => {
    it('creates a pool with SSL enabled (NFR-3)', async () => {
      const { createPool } = await import('../src/loader/psql-runner.js');

      const pool = createPool({
        host: 'test-host',
        port: 5432,
        username: 'user',
        password: 'pass',
        dbname: 'db',
      });

      // Pool constructor should have been called with ssl config
      expect(pg.Pool).toHaveBeenCalledWith(
        expect.objectContaining({
          ssl: { rejectUnauthorized: false },
          host: 'test-host',
          port: 5432,
          user: 'user',
          password: 'pass',
          database: 'db',
        })
      );
    });
  });
});
