/**
 * PostgreSQL connection and query execution utilities.
 * Handles credential retrieval from AWS Secrets Manager and
 * provides a connection pool for executing queries against Aurora PostgreSQL.
 */

import {
  SecretsManagerClient,
  GetSecretValueCommand,
} from '@aws-sdk/client-secrets-manager';
import pg from 'pg';

const { Pool } = pg;

export interface DbCredentials {
  host: string;
  port: number;
  username: string;
  password: string;
  dbname: string;
}

export interface QueryResult {
  rowCount: number | null;
  rows: Record<string, unknown>[];
}

/**
 * Retrieve database credentials from AWS Secrets Manager.
 */
export async function getCredentialsFromSecret(
  secretArn: string,
  region?: string
): Promise<DbCredentials> {
  const client = new SecretsManagerClient({ region: region ?? 'us-east-1' });
  const command = new GetSecretValueCommand({ SecretId: secretArn });
  const response = await client.send(command);

  if (!response.SecretString) {
    throw new Error(`Secret ${secretArn} has no string value`);
  }

  const secret = JSON.parse(response.SecretString);

  return {
    host: secret.host,
    port: secret.port ?? 5432,
    username: secret.username,
    password: secret.password,
    dbname: secret.dbname ?? secret.dbClusterIdentifier ?? 'postgres',
  };
}

/**
 * Create a pg Pool from credentials, enforcing SSL (NFR-3).
 */
export function createPool(credentials: DbCredentials): pg.Pool {
  return new Pool({
    host: credentials.host,
    port: credentials.port,
    user: credentials.username,
    password: credentials.password,
    database: credentials.dbname,
    ssl: { rejectUnauthorized: false }, // Aurora uses AWS-managed certs
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });
}

/**
 * Execute a single SQL statement within a transaction.
 * Returns the query result or throws on failure.
 */
export async function executeInTransaction(
  pool: pg.Pool,
  sql: string
): Promise<QueryResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(sql);
    await client.query('COMMIT');
    return {
      rowCount: result.rowCount,
      rows: result.rows as Record<string, unknown>[],
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Execute a SQL statement without a transaction wrapper.
 */
export async function executeQuery(
  pool: pg.Pool,
  sql: string
): Promise<QueryResult> {
  const result = await pool.query(sql);
  return {
    rowCount: result.rowCount,
    rows: result.rows as Record<string, unknown>[],
  };
}
