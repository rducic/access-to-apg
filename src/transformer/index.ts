/**
 * DDL Transformer - converts mdbtools PostgreSQL DDL output into
 * Aurora PostgreSQL-compatible SQL.
 */

import {
  toSnakeCase,
  quoteIfReserved,
  mapDataType,
  inferForeignKeysFromDDL,
  RESERVED_WORDS,
  type ForeignKey,
} from './rules.js';

export type { ForeignKey } from './rules.js';

export interface TransformerInterface {
  transformDDL(rawDDL: string): string;
  inferForeignKeys(allDDL: Map<string, string>): string[];
  generateLoadOrder(tables: string[], foreignKeys: ForeignKey[]): string[];
}

interface ParsedColumn {
  name: string;
  type: string;
  isCounter: boolean;
  constraints: string[];
}

interface ParsedTable {
  originalName: string;
  columns: ParsedColumn[];
}

/**
 * Parse a single CREATE TABLE statement from mdbtools output.
 */
function parseCreateTable(ddl: string): ParsedTable | null {
  // Match CREATE TABLE "TableName" ( ... );
  const tableMatch = ddl.match(
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)"\s*\(([\s\S]*?)\)\s*;/i
  );
  if (!tableMatch) {
    // Try without quotes
    const unquotedMatch = ddl.match(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)\s*\(([\s\S]*?)\)\s*;/i
    );
    if (!unquotedMatch) return null;
    return { originalName: unquotedMatch[1], columns: parseColumns(unquotedMatch[2]) };
  }

  return { originalName: tableMatch[1], columns: parseColumns(tableMatch[2]) };
}

function parseColumns(columnsBlock: string): ParsedColumn[] {
  const columns: ParsedColumn[] = [];

  // Split by commas that are not inside parentheses
  const columnDefs = splitColumnDefinitions(columnsBlock);

  for (const colDef of columnDefs) {
    const trimmed = colDef.trim();
    if (!trimmed) continue;

    // Skip constraint definitions (PRIMARY KEY, FOREIGN KEY, etc.)
    if (/^\s*(PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT)/i.test(trimmed)) {
      continue;
    }

    const parsed = parseColumnDefinition(trimmed);
    if (parsed) {
      columns.push(parsed);
    }
  }

  return columns;
}

/**
 * Split column definitions by commas, respecting parentheses nesting.
 */
function splitColumnDefinitions(block: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;

  for (const char of block) {
    if (char === '(') {
      depth++;
      current += char;
    } else if (char === ')') {
      depth--;
      current += char;
    } else if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }

  if (current.trim()) {
    parts.push(current);
  }

  return parts;
}

/**
 * Parse a single column definition line.
 */
function parseColumnDefinition(def: string): ParsedColumn | null {
  // Match: "ColumnName" TYPE [constraints...]
  // or: ColumnName TYPE [constraints...]
  const match = def.match(/^\s*"?([^"\s]+)"?\s+(.+)$/);
  if (!match) return null;

  const rawName = match[1];
  let typeAndConstraints = match[2].trim();

  const constraints: string[] = [];
  let isCounter = false;

  // Check for COUNTER type (Access AutoNumber)
  if (/^COUNTER/i.test(typeAndConstraints)) {
    isCounter = true;
    typeAndConstraints = typeAndConstraints.replace(/^COUNTER/i, '').trim();
  }

  // Extract NOT NULL constraint
  if (/\bNOT\s+NULL\b/i.test(typeAndConstraints)) {
    constraints.push('NOT NULL');
    typeAndConstraints = typeAndConstraints.replace(/\bNOT\s+NULL\b/i, '').trim();
  }

  // Extract DEFAULT clause
  const defaultMatch = typeAndConstraints.match(/\bDEFAULT\s+('[^']*'|\S+)/i);
  if (defaultMatch) {
    constraints.push(`DEFAULT ${defaultMatch[1]}`);
    typeAndConstraints = typeAndConstraints.replace(/\bDEFAULT\s+('[^']*'|\S+)/i, '').trim();
  }

  // Extract PRIMARY KEY
  if (/\bPRIMARY\s+KEY\b/i.test(typeAndConstraints)) {
    constraints.push('PRIMARY KEY');
    typeAndConstraints = typeAndConstraints.replace(/\bPRIMARY\s+KEY\b/i, '').trim();
  }

  // Extract UNIQUE
  if (/\bUNIQUE\b/i.test(typeAndConstraints)) {
    constraints.push('UNIQUE');
    typeAndConstraints = typeAndConstraints.replace(/\bUNIQUE\b/i, '').trim();
  }

  // Clean up remaining type
  const type = typeAndConstraints.replace(/,\s*$/, '').trim();

  return {
    name: rawName,
    type: isCounter ? 'COUNTER' : type,
    isCounter,
    constraints,
  };
}

/**
 * Generate the transformed column definition.
 */
function transformColumn(col: ParsedColumn): string {
  const snakeName = toSnakeCase(col.name);
  const quotedName = quoteIfReserved(snakeName);

  if (col.isCounter) {
    // COUNTER → SERIAL PRIMARY KEY
    return `  ${quotedName} SERIAL PRIMARY KEY`;
  }

  const mappedType = mapDataType(col.type);
  const parts = [quotedName, mappedType];

  if (col.constraints.length > 0) {
    parts.push(col.constraints.join(' '));
  }

  return `  ${parts.join(' ')}`;
}

export class Transformer implements TransformerInterface {
  /**
   * Transform raw mdbtools DDL output into Aurora PostgreSQL-compatible SQL.
   *
   * Applies the following transformations:
   * 1. Lowercase all identifiers (table names, column names)
   * 2. Convert CamelCase → snake_case
   * 3. Add IF NOT EXISTS to CREATE TABLE
   * 4. Quote PostgreSQL reserved words
   * 5. Convert COUNTER → SERIAL PRIMARY KEY
   * 6. Map Access types to PostgreSQL types (DATETIME → TIMESTAMP, etc.)
   * 7. Add schema prefix
   * 8. Generate COMMENT ON TABLE with original name
   */
  transformDDL(rawDDL: string): string {
    const statements: string[] = [];

    // Add schema creation
    statements.push('CREATE SCHEMA IF NOT EXISTS access_migration;');
    statements.push('');

    // Find all CREATE TABLE statements in the input
    const tableStatements = rawDDL.match(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"[^"]+"\s*\([^;]*\)\s*;/gi
    );

    if (!tableStatements) {
      // Try without quotes
      const unquotedStatements = rawDDL.match(
        /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[^\s(]+\s*\([^;]*\)\s*;/gi
      );
      if (!unquotedStatements) {
        return statements.join('\n');
      }
      for (const stmt of unquotedStatements) {
        this.processStatement(stmt, statements);
      }
      return statements.join('\n');
    }

    for (const stmt of tableStatements) {
      this.processStatement(stmt, statements);
    }

    return statements.join('\n');
  }

  /**
   * Process a single CREATE TABLE statement and append transformed output to statements array.
   */
  private processStatement(stmt: string, statements: string[]): void {
    const parsed = parseCreateTable(stmt);
    if (!parsed) return;

    const snakeTableName = toSnakeCase(parsed.originalName);
    const quotedTableName = quoteIfReserved(snakeTableName);

    // Build CREATE TABLE IF NOT EXISTS
    const columnDefs = parsed.columns.map(transformColumn);

    statements.push(`CREATE TABLE IF NOT EXISTS ${quotedTableName} (`);
    statements.push(columnDefs.join(',\n'));
    statements.push(');');
    statements.push('');

    // Add COMMENT ON TABLE with original Access table name
    statements.push(
      `COMMENT ON TABLE ${quotedTableName} IS 'Migrated from Access table: ${parsed.originalName}';`
    );
    statements.push('');
  }

  /**
   * Infer foreign key relationships from column naming conventions across all tables.
   */
  inferForeignKeys(allDDL: Map<string, string>): string[] {
    const foreignKeys = inferForeignKeysFromDDL(allDDL);

    return foreignKeys.map(
      (fk) =>
        `ALTER TABLE ${quoteIfReserved(fk.sourceTable)} ` +
        `ADD CONSTRAINT fk_${fk.sourceTable}_${fk.sourceColumn} ` +
        `FOREIGN KEY (${quoteIfReserved(fk.sourceColumn)}) ` +
        `REFERENCES ${quoteIfReserved(fk.targetTable)} (${quoteIfReserved(fk.targetColumn)});`
    );
  }

  /**
   * Generate a load order for tables based on foreign key dependencies.
   * Tables with no dependencies come first, then tables that depend on them.
   * Uses topological sort (Kahn's algorithm).
   */
  generateLoadOrder(tables: string[], foreignKeys: ForeignKey[]): string[] {
    // Build adjacency list and in-degree count
    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();

    for (const table of tables) {
      inDegree.set(table, 0);
      dependents.set(table, []);
    }

    for (const fk of foreignKeys) {
      if (tables.includes(fk.sourceTable) && tables.includes(fk.targetTable)) {
        // sourceTable depends on targetTable
        inDegree.set(fk.sourceTable, (inDegree.get(fk.sourceTable) || 0) + 1);
        const deps = dependents.get(fk.targetTable) || [];
        deps.push(fk.sourceTable);
        dependents.set(fk.targetTable, deps);
      }
    }

    // Kahn's algorithm
    const queue: string[] = [];
    for (const [table, degree] of inDegree) {
      if (degree === 0) {
        queue.push(table);
      }
    }

    // Sort queue for deterministic output
    queue.sort();

    const result: string[] = [];
    while (queue.length > 0) {
      const current = queue.shift()!;
      result.push(current);

      const deps = dependents.get(current) || [];
      for (const dep of deps) {
        const newDegree = (inDegree.get(dep) || 1) - 1;
        inDegree.set(dep, newDegree);
        if (newDegree === 0) {
          // Insert in sorted position for determinism
          const insertIdx = queue.findIndex((q) => q > dep);
          if (insertIdx === -1) {
            queue.push(dep);
          } else {
            queue.splice(insertIdx, 0, dep);
          }
        }
      }
    }

    // If there are cycles, append remaining tables
    for (const table of tables) {
      if (!result.includes(table)) {
        result.push(table);
      }
    }

    return result;
  }
}

export {
  toSnakeCase,
  quoteIfReserved,
  mapDataType,
  RESERVED_WORDS,
  inferForeignKeysFromDDL,
} from './rules.js';
