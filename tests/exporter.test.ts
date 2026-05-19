import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  convertBooleanValue,
  normalizeBooleans,
  parseCSVLine,
  serializeCSVLine,
  validateUTF8,
  validateDateFormat,
  detectBooleanColumns,
} from '../src/exporter/csv-processor.js';
import { DataExporter, countDataRows } from '../src/exporter/index.js';
import type { ExtractorInterface } from '../src/extractor/index.js';
import * as fsPromises from 'node:fs/promises';

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));

describe('CSV Processor', () => {
  describe('convertBooleanValue', () => {
    it('converts -1 to true', () => {
      expect(convertBooleanValue('-1')).toBe('true');
    });

    it('converts 0 to false', () => {
      expect(convertBooleanValue('0')).toBe('false');
    });

    it('converts 1 to true', () => {
      expect(convertBooleanValue('1')).toBe('true');
    });

    it('converts quoted "-1" to true', () => {
      expect(convertBooleanValue('"-1"')).toBe('true');
    });

    it('converts quoted "0" to false', () => {
      expect(convertBooleanValue('"0"')).toBe('false');
    });

    it('preserves empty string (NULL)', () => {
      expect(convertBooleanValue('')).toBe('');
    });

    it('preserves whitespace-only (NULL)', () => {
      expect(convertBooleanValue('   ')).toBe('');
    });

    it('converts "yes" to true', () => {
      expect(convertBooleanValue('yes')).toBe('true');
    });

    it('converts "no" to false', () => {
      expect(convertBooleanValue('no')).toBe('false');
    });

    it('converts "true" to true (passthrough)', () => {
      expect(convertBooleanValue('true')).toBe('true');
    });

    it('converts "false" to false (passthrough)', () => {
      expect(convertBooleanValue('false')).toBe('false');
    });

    it('returns non-boolean values as-is', () => {
      expect(convertBooleanValue('hello')).toBe('hello');
      expect(convertBooleanValue('42')).toBe('42');
    });
  });

  describe('parseCSVLine', () => {
    it('parses simple unquoted fields', () => {
      expect(parseCSVLine('a,b,c')).toEqual(['a', 'b', 'c']);
    });

    it('parses quoted fields', () => {
      expect(parseCSVLine('"hello","world"')).toEqual(['"hello"', '"world"']);
    });

    it('handles escaped quotes (double quotes)', () => {
      expect(parseCSVLine('"say ""hello"""')).toEqual(['"say ""hello"""']);
    });

    it('handles commas inside quoted fields', () => {
      expect(parseCSVLine('"a,b",c')).toEqual(['"a,b"', 'c']);
    });

    it('handles empty fields', () => {
      expect(parseCSVLine('a,,c')).toEqual(['a', '', 'c']);
    });

    it('handles single field', () => {
      expect(parseCSVLine('hello')).toEqual(['hello']);
    });

    it('handles empty line', () => {
      expect(parseCSVLine('')).toEqual(['']);
    });
  });

  describe('serializeCSVLine', () => {
    it('joins fields with commas', () => {
      expect(serializeCSVLine(['a', 'b', 'c'])).toBe('a,b,c');
    });

    it('preserves quoted fields', () => {
      expect(serializeCSVLine(['"hello"', 'world'])).toBe('"hello",world');
    });

    it('handles empty fields', () => {
      expect(serializeCSVLine(['a', '', 'c'])).toBe('a,,c');
    });
  });

  describe('normalizeBooleans', () => {
    it('normalizes boolean columns in CSV content', () => {
      const csv = 'Name,Active,Admin\nAlice,-1,0\nBob,0,-1\n';
      const result = normalizeBooleans(csv, [1, 2]);
      expect(result).toBe('Name,Active,Admin\nAlice,true,false\nBob,false,true\n');
    });

    it('preserves non-boolean columns', () => {
      const csv = 'ID,Name,Active\n1,Alice,-1\n2,Bob,0\n';
      const result = normalizeBooleans(csv, [2]);
      expect(result).toBe('ID,Name,Active\n1,Alice,true\n2,Bob,false\n');
    });

    it('handles empty values (NULLs) in boolean columns', () => {
      const csv = 'Name,Active\nAlice,-1\nBob,\n';
      const result = normalizeBooleans(csv, [1]);
      expect(result).toBe('Name,Active\nAlice,true\nBob,\n');
    });

    it('returns content unchanged when no boolean columns specified', () => {
      const csv = 'Name,Value\nAlice,42\n';
      const result = normalizeBooleans(csv, []);
      expect(result).toBe(csv);
    });

    it('handles empty CSV content', () => {
      expect(normalizeBooleans('', [])).toBe('');
    });
  });

  describe('validateUTF8', () => {
    it('returns true for valid UTF-8 content', () => {
      expect(validateUTF8('Hello, world!')).toBe(true);
      expect(validateUTF8('Ñoño café résumé')).toBe(true);
      expect(validateUTF8('日本語テスト')).toBe(true);
    });

    it('returns false when replacement character is present', () => {
      expect(validateUTF8('Hello \uFFFD world')).toBe(false);
    });

    it('returns true for empty string', () => {
      expect(validateUTF8('')).toBe(true);
    });
  });

  describe('validateDateFormat', () => {
    it('returns no warnings for valid ISO 8601 dates', () => {
      const csv = 'Name,Date\nAlice,2024-01-15 10:30:00\nBob,2023-12-25 00:00:00\n';
      const warnings = validateDateFormat(csv, [1]);
      expect(warnings).toEqual([]);
    });

    it('returns no warnings for date-only format', () => {
      const csv = 'Name,Date\nAlice,2024-01-15\n';
      const warnings = validateDateFormat(csv, [1]);
      expect(warnings).toEqual([]);
    });

    it('returns warnings for non-ISO date formats', () => {
      const csv = 'Name,Date\nAlice,01/15/2024\nBob,2024-01-15 10:30:00\n';
      const warnings = validateDateFormat(csv, [1]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('01/15/2024');
      expect(warnings[0]).toContain('not in ISO 8601 format');
    });

    it('skips empty date values (NULLs)', () => {
      const csv = 'Name,Date\nAlice,\nBob,2024-01-15 10:30:00\n';
      const warnings = validateDateFormat(csv, [1]);
      expect(warnings).toEqual([]);
    });

    it('returns no warnings when no date columns specified', () => {
      const csv = 'Name,Date\nAlice,garbage\n';
      const warnings = validateDateFormat(csv, []);
      expect(warnings).toEqual([]);
    });
  });

  describe('detectBooleanColumns', () => {
    it('detects columns with only -1 and 0 values', () => {
      const csv = 'ID,Name,Active,Admin\n1,Alice,-1,0\n2,Bob,0,-1\n';
      const result = detectBooleanColumns(csv);
      expect(result).toContain(2); // Active
      expect(result).toContain(3); // Admin
      expect(result).not.toContain(0); // ID has "1" and "2"
      expect(result).not.toContain(1); // Name has text
    });

    it('does not detect columns with mixed numeric values', () => {
      const csv = 'ID,Score\n1,42\n2,99\n';
      const result = detectBooleanColumns(csv);
      expect(result).not.toContain(1);
    });

    it('detects columns with true/false values', () => {
      const csv = 'Name,Active\nAlice,true\nBob,false\n';
      const result = detectBooleanColumns(csv);
      expect(result).toContain(1);
    });

    it('does not flag columns with only empty values', () => {
      const csv = 'Name,Empty\nAlice,\nBob,\n';
      const result = detectBooleanColumns(csv);
      expect(result).not.toContain(1);
    });

    it('returns empty array for header-only CSV', () => {
      const csv = 'Name,Active\n';
      const result = detectBooleanColumns(csv);
      expect(result).toEqual([]);
    });

    it('handles single-row CSV', () => {
      const csv = 'Name,Active\nAlice,-1\n';
      const result = detectBooleanColumns(csv);
      expect(result).toContain(1);
    });

    it('detects ID column with only 1 values as potential boolean', () => {
      // This is a known limitation - columns with only 0 and 1 values
      // will be detected as boolean. The booleanColumns option can override.
      const csv = 'Flag\n1\n0\n1\n';
      const result = detectBooleanColumns(csv);
      expect(result).toContain(0);
    });
  });
});

describe('DataExporter', () => {
  let mockExtractor: ExtractorInterface;
  let exporter: DataExporter;

  beforeEach(() => {
    vi.clearAllMocks();
    mockExtractor = {
      listTables: vi.fn(),
      exportSchema: vi.fn(),
      exportAllSchemas: vi.fn(),
      exportData: vi.fn(),
      exportAllData: vi.fn(),
    };
    exporter = new DataExporter(mockExtractor);
    (fsPromises.writeFile as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  describe('exportTable', () => {
    it('exports a table and returns result with row count', async () => {
      const csvContent = 'ID,Name,Active\n1,Alice,-1\n2,Bob,0\n';
      (mockExtractor.exportData as ReturnType<typeof vi.fn>).mockResolvedValue(
        '/output/customers.csv'
      );
      (fsPromises.readFile as ReturnType<typeof vi.fn>).mockResolvedValue(csvContent);

      const result = await exporter.exportTable(
        '/path/to/db.mdb',
        'Customers',
        '/output'
      );

      expect(result.success).toBe(true);
      expect(result.table).toBe('Customers');
      expect(result.filePath).toBe('/output/customers.csv');
      expect(result.rowCount).toBe(2);
    });

    it('normalizes boolean values in exported CSV', async () => {
      const csvContent = 'Name,Active\nAlice,-1\nBob,0\n';
      (mockExtractor.exportData as ReturnType<typeof vi.fn>).mockResolvedValue(
        '/output/users.csv'
      );
      (fsPromises.readFile as ReturnType<typeof vi.fn>).mockResolvedValue(csvContent);

      await exporter.exportTable('/path/to/db.mdb', 'Users', '/output');

      // The writeFile should be called with normalized booleans
      const writtenContent = (fsPromises.writeFile as ReturnType<typeof vi.fn>).mock
        .calls[0][1] as string;
      expect(writtenContent).toContain('true');
      expect(writtenContent).toContain('false');
      expect(writtenContent).not.toContain('-1');
    });

    it('uses explicit boolean columns when provided', async () => {
      const csvContent = 'ID,Name,Flag\n1,Alice,1\n2,Bob,0\n';
      (mockExtractor.exportData as ReturnType<typeof vi.fn>).mockResolvedValue(
        '/output/data.csv'
      );
      (fsPromises.readFile as ReturnType<typeof vi.fn>).mockResolvedValue(csvContent);

      const booleanColumns = new Map([['TestTable', [2]]]);
      await exporter.exportTable('/path/to/db.mdb', 'TestTable', '/output', {
        booleanColumns,
      });

      const writtenContent = (fsPromises.writeFile as ReturnType<typeof vi.fn>).mock
        .calls[0][1] as string;
      expect(writtenContent).toBe('ID,Name,Flag\n1,Alice,true\n2,Bob,false\n');
    });

    it('skips boolean normalization when disabled', async () => {
      const csvContent = 'Name,Active\nAlice,-1\nBob,0\n';
      (mockExtractor.exportData as ReturnType<typeof vi.fn>).mockResolvedValue(
        '/output/users.csv'
      );
      (fsPromises.readFile as ReturnType<typeof vi.fn>).mockResolvedValue(csvContent);

      await exporter.exportTable('/path/to/db.mdb', 'Users', '/output', {
        normalizeBooleans: false,
      });

      const writtenContent = (fsPromises.writeFile as ReturnType<typeof vi.fn>).mock
        .calls[0][1] as string;
      expect(writtenContent).toBe(csvContent);
    });

    it('adds warning for invalid UTF-8 content', async () => {
      const csvContent = 'Name\nHello \uFFFD world\n';
      (mockExtractor.exportData as ReturnType<typeof vi.fn>).mockResolvedValue(
        '/output/data.csv'
      );
      (fsPromises.readFile as ReturnType<typeof vi.fn>).mockResolvedValue(csvContent);

      const result = await exporter.exportTable(
        '/path/to/db.mdb',
        'BadData',
        '/output'
      );

      expect(result.success).toBe(true);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('invalid UTF-8');
    });

    it('validates date formats when date columns are specified', async () => {
      const csvContent = 'Name,Created\nAlice,01/15/2024\n';
      (mockExtractor.exportData as ReturnType<typeof vi.fn>).mockResolvedValue(
        '/output/data.csv'
      );
      (fsPromises.readFile as ReturnType<typeof vi.fn>).mockResolvedValue(csvContent);

      const dateColumns = new Map([['Dates', [1]]]);
      const result = await exporter.exportTable(
        '/path/to/db.mdb',
        'Dates',
        '/output',
        { dateColumns }
      );

      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.warnings[0]).toContain('not in ISO 8601 format');
    });

    it('returns failure result when extractor throws', async () => {
      (mockExtractor.exportData as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('mdb-export failed')
      );

      const result = await exporter.exportTable(
        '/path/to/db.mdb',
        'BadTable',
        '/output'
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('mdb-export failed');
      expect(result.rowCount).toBe(0);
    });
  });

  describe('exportAll', () => {
    it('exports all tables and returns manifest', async () => {
      (mockExtractor.listTables as ReturnType<typeof vi.fn>).mockResolvedValue([
        'Customers',
        'Orders',
      ]);
      (mockExtractor.exportData as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce('/output/customers.csv')
        .mockResolvedValueOnce('/output/orders.csv');
      (fsPromises.readFile as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce('ID,Name\n1,Alice\n2,Bob\n')
        .mockResolvedValueOnce('ID,Total\n1,100\n');

      const manifest = await exporter.exportAll('/path/to/db.mdb', '/output');

      expect(manifest.totalTables).toBe(2);
      expect(manifest.successCount).toBe(2);
      expect(manifest.failureCount).toBe(0);
      expect(manifest.totalRows).toBe(3); // 2 + 1
      expect(manifest.results).toHaveLength(2);
      expect(manifest.dbPath).toBe('/path/to/db.mdb');
      expect(manifest.outputDir).toBe('/output');
      expect(manifest.startTime).toBeDefined();
      expect(manifest.endTime).toBeDefined();
    });

    it('reports progress for each table', async () => {
      (mockExtractor.listTables as ReturnType<typeof vi.fn>).mockResolvedValue([
        'A',
        'B',
      ]);
      (mockExtractor.exportData as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce('/output/a.csv')
        .mockResolvedValueOnce('/output/b.csv');
      (fsPromises.readFile as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce('Col\nval\n')
        .mockResolvedValueOnce('Col\nval\n');

      const progress: Array<{ table: string; index: number; total: number }> = [];
      await exporter.exportAll('/path/to/db.mdb', '/output', {
        onProgress: (table, index, total) => {
          progress.push({ table, index, total });
        },
      });

      expect(progress).toEqual([
        { table: 'A', index: 0, total: 2 },
        { table: 'B', index: 1, total: 2 },
      ]);
    });

    it('handles partial failures gracefully', async () => {
      (mockExtractor.listTables as ReturnType<typeof vi.fn>).mockResolvedValue([
        'Good',
        'Bad',
      ]);
      (mockExtractor.exportData as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce('/output/good.csv')
        .mockRejectedValueOnce(new Error('export failed'));
      (fsPromises.readFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
        'Col\nval\n'
      );

      const manifest = await exporter.exportAll('/path/to/db.mdb', '/output');

      expect(manifest.totalTables).toBe(2);
      expect(manifest.successCount).toBe(1);
      expect(manifest.failureCount).toBe(1);
      expect(manifest.results[0].success).toBe(true);
      expect(manifest.results[1].success).toBe(false);
      expect(manifest.results[1].error).toBe('export failed');
    });
  });

  describe('countDataRows', () => {
    it('counts data rows excluding header', () => {
      expect(countDataRows('Header\nRow1\nRow2\n')).toBe(2);
    });

    it('ignores trailing empty lines', () => {
      expect(countDataRows('Header\nRow1\nRow2\n\n\n')).toBe(2);
    });

    it('returns 0 for header-only CSV', () => {
      expect(countDataRows('Header\n')).toBe(0);
    });

    it('returns 0 for empty content', () => {
      expect(countDataRows('')).toBe(0);
    });
  });
});
