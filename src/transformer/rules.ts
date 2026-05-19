/**
 * Transformation rules for converting mdbtools PostgreSQL DDL output
 * into Aurora PostgreSQL-compatible SQL.
 */

/**
 * PostgreSQL reserved words that must be quoted when used as identifiers.
 */
export const RESERVED_WORDS: Set<string> = new Set([
  'user', 'order', 'group', 'table', 'column', 'index', 'constraint',
  'check', 'default', 'primary', 'foreign', 'references', 'select',
  'insert', 'update', 'delete', 'create', 'drop', 'alter', 'grant',
  'revoke', 'all', 'and', 'any', 'as', 'asc', 'between', 'by',
  'case', 'cast', 'cross', 'current', 'desc', 'distinct', 'else',
  'end', 'exists', 'false', 'for', 'from', 'full', 'having', 'in',
  'inner', 'into', 'is', 'join', 'left', 'like', 'limit', 'not',
  'null', 'offset', 'on', 'or', 'outer', 'right', 'set', 'some',
  'then', 'to', 'true', 'union', 'unique', 'using', 'values',
  'when', 'where', 'with', 'abort', 'access', 'action', 'add',
  'after', 'aggregate', 'analyse', 'analyze', 'array', 'assertion',
  'assignment', 'at', 'authorization', 'backward', 'before', 'begin',
  'both', 'cache', 'called', 'cascade', 'chain', 'characteristics',
  'checkpoint', 'class', 'close', 'cluster', 'comment', 'commit',
  'committed', 'connection', 'constraints', 'conversion', 'copy',
  'createdb', 'createuser', 'cursor', 'cycle', 'database', 'day',
  'deallocate', 'declare', 'defaults', 'deferrable', 'deferred',
  'definer', 'delimiter', 'delimiters', 'domain', 'double', 'each',
  'encoding', 'encrypted', 'escape', 'except', 'exclusive',
  'execute', 'explain', 'external', 'extract', 'fetch', 'first',
  'force', 'forward', 'function', 'global', 'handler', 'hold',
  'hour', 'immediate', 'immutable', 'implicit', 'increment',
  'inherits', 'initially', 'inout', 'input', 'insensitive',
  'instead', 'intersect', 'interval', 'invoker', 'isolation',
  'key', 'lancompiler', 'language', 'large', 'last', 'leading',
  'level', 'listen', 'load', 'local', 'location', 'lock', 'match',
  'maxvalue', 'minute', 'minvalue', 'mode', 'month', 'move',
  'names', 'national', 'natural', 'new', 'next', 'no', 'nocreatedb',
  'nocreateuser', 'none', 'nothing', 'notify', 'object', 'of',
  'off', 'oids', 'old', 'only', 'operator', 'option', 'out',
  'overlaps', 'overlay', 'owner', 'partial', 'password', 'path',
  'pendant', 'placing', 'position', 'precision', 'prepare',
  'preserve', 'prior', 'privileges', 'procedural', 'procedure',
  'read', 'recheck', 'reindex', 'relative', 'rename', 'replace',
  'reset', 'restart', 'restrict', 'returns', 'role', 'rollback',
  'row', 'rule', 'schema', 'scroll', 'second', 'security',
  'sequence', 'serializable', 'session', 'share', 'show', 'simple',
  'stable', 'start', 'statement', 'statistics', 'stdin', 'stdout',
  'storage', 'strict', 'substring', 'sysid', 'temp', 'template',
  'temporary', 'time', 'timestamp', 'trailing', 'transaction',
  'treat', 'trigger', 'trim', 'truncate', 'trusted', 'type',
  'unencrypted', 'unknown', 'unlisten', 'until', 'vacuum', 'valid',
  'validator', 'varying', 'verbose', 'version', 'view', 'volatile',
  'work', 'write', 'year', 'zone',
]);

/**
 * Convert a CamelCase or PascalCase identifier to snake_case.
 */
export function toSnakeCase(identifier: string): string {
  // Remove surrounding quotes if present
  const unquoted = identifier.replace(/^"|"$/g, '');

  // Handle already-snake_case or all-uppercase abbreviations
  if (unquoted === unquoted.toLowerCase() && !unquoted.includes(' ')) {
    return unquoted;
  }

  return unquoted
    // Insert underscore before uppercase letters that follow lowercase letters
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    // Insert underscore before uppercase letters followed by lowercase (for acronyms)
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    // Replace spaces, dashes, and other non-alphanumeric chars with underscores
    .replace(/[\s\-]+/g, '_')
    // Remove any remaining non-alphanumeric/underscore characters
    .replace(/[^a-zA-Z0-9_]/g, '')
    // Convert to lowercase
    .toLowerCase()
    // Collapse multiple underscores
    .replace(/_+/g, '_')
    // Remove leading/trailing underscores
    .replace(/^_|_$/g, '');
}

/**
 * Quote an identifier if it's a PostgreSQL reserved word.
 * Returns the identifier quoted with double quotes if reserved, otherwise as-is.
 */
export function quoteIfReserved(identifier: string): string {
  if (RESERVED_WORDS.has(identifier.toLowerCase())) {
    return `"${identifier}"`;
  }
  return identifier;
}

/**
 * Access/mdbtools type mappings to PostgreSQL types.
 */
export const TYPE_MAPPINGS: Map<string, string> = new Map([
  ['counter', 'SERIAL'],
  ['datetime', 'TIMESTAMP'],
  ['long integer', 'INTEGER'],
  ['integer', 'INTEGER'],
  ['byte', 'SMALLINT'],
  ['single', 'REAL'],
  ['double', 'DOUBLE PRECISION'],
  ['currency', 'NUMERIC(19,4)'],
  ['yes/no', 'BOOLEAN'],
  ['boolean', 'BOOLEAN'],
  ['memo', 'TEXT'],
  ['long text', 'TEXT'],
  ['ole object', 'BYTEA'],
  ['hyperlink', 'TEXT'],
  ['attachment', 'BYTEA'],
  ['binary', 'BYTEA'],
  ['replicationid', 'UUID'],
  ['guid', 'UUID'],
]);

/**
 * Map an Access/mdbtools data type to its PostgreSQL equivalent.
 * Returns the mapped type or the original if no mapping exists.
 */
export function mapDataType(accessType: string): string {
  const normalized = accessType.trim().toLowerCase();

  // Check exact match first
  if (TYPE_MAPPINGS.has(normalized)) {
    return TYPE_MAPPINGS.get(normalized)!;
  }

  // Handle VARCHAR/CHAR with length: keep as-is (already PG compatible)
  if (/^(var)?char(acter)?(\s*varying)?\s*\(\d+\)$/i.test(accessType.trim())) {
    return accessType.trim().toUpperCase();
  }

  // Handle TEXT(n) → VARCHAR(n)
  const textMatch = accessType.trim().match(/^text\s*\((\d+)\)$/i);
  if (textMatch) {
    return `VARCHAR(${textMatch[1]})`;
  }

  // Handle NUMERIC/DECIMAL with precision
  if (/^(numeric|decimal)\s*\(\d+\s*,\s*\d+\)$/i.test(accessType.trim())) {
    return accessType.trim().toUpperCase();
  }

  // Return uppercase version of the original type
  return accessType.trim().toUpperCase();
}

export interface ForeignKey {
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
}

/**
 * Attempt to infer foreign key relationships from column naming conventions.
 * Looks for columns named like "TableNameID" that reference other tables.
 */
export function inferForeignKeysFromDDL(
  allDDL: Map<string, string>
): ForeignKey[] {
  const foreignKeys: ForeignKey[] = [];
  const tableNames = new Set<string>();

  // Collect all table names (in lowercase snake_case)
  for (const tableName of allDDL.keys()) {
    tableNames.add(toSnakeCase(tableName));
  }

  // For each table, look for columns that might be foreign keys
  for (const [tableName, ddl] of allDDL.entries()) {
    const columnMatches = ddl.matchAll(/"(\w+)"\s+/g);
    for (const match of columnMatches) {
      const colName = match[1];
      const snakeCol = toSnakeCase(colName);

      // Pattern: column ends with _id and the prefix matches a table name
      if (snakeCol.endsWith('_id') && snakeCol !== 'id') {
        const prefix = snakeCol.replace(/_id$/, '');
        // Check if there's a table that matches (singular or plural)
        const candidates = [prefix, prefix + 's', prefix + 'es'];
        for (const candidate of candidates) {
          if (tableNames.has(candidate) && candidate !== toSnakeCase(tableName)) {
            foreignKeys.push({
              sourceTable: toSnakeCase(tableName),
              sourceColumn: snakeCol,
              targetTable: candidate,
              targetColumn: `${candidate.replace(/s$/, '')}_id`,
            });
            break;
          }
        }
      }
    }
  }

  return foreignKeys;
}
