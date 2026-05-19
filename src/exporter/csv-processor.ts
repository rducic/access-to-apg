/**
 * CSV Post-Processing Utilities
 *
 * Handles:
 * - Boolean normalization (Access -1/0 or 1/0 → true/false)
 * - UTF-8 encoding validation
 * - Date format verification (ISO 8601)
 * - NULL handling (empty fields)
 * - Special character escaping per RFC 4180
 */

/**
 * Normalize Access boolean values to true/false.
 * Access stores booleans as -1 (true) and 0 (false), or sometimes 1/0.
 * This function processes CSV content and converts boolean columns.
 *
 * @param csvContent - Raw CSV content string
 * @param booleanColumns - Array of column indices (0-based) that contain boolean values
 * @returns CSV content with normalized boolean values
 */
export function normalizeBooleans(
  csvContent: string,
  booleanColumns: number[]
): string {
  if (booleanColumns.length === 0) {
    return csvContent;
  }

  const lines = csvContent.split('\n');
  if (lines.length === 0) {
    return csvContent;
  }

  // Keep header as-is
  const result: string[] = [lines[0]];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      result.push(line);
      continue;
    }

    const fields = parseCSVLine(line);
    for (const colIdx of booleanColumns) {
      if (colIdx < fields.length) {
        fields[colIdx] = convertBooleanValue(fields[colIdx]);
      }
    }
    result.push(serializeCSVLine(fields));
  }

  return result.join('\n');
}

/**
 * Convert a single Access boolean value to true/false.
 * Access uses: -1 = true, 0 = false, 1 = true
 * Also handles quoted values like "-1", "0", "1"
 */
export function convertBooleanValue(value: string): string {
  const trimmed = value.trim().replace(/^"|"$/g, '');

  if (trimmed === '') {
    return ''; // NULL stays as empty
  }

  if (trimmed === '-1' || trimmed === '1') {
    return 'true';
  }

  if (trimmed === '0') {
    return 'false';
  }

  // Already true/false (case-insensitive)
  const lower = trimmed.toLowerCase();
  if (lower === 'true' || lower === 'yes') {
    return 'true';
  }
  if (lower === 'false' || lower === 'no') {
    return 'false';
  }

  // Return as-is if not a recognized boolean value
  return value;
}

/**
 * Parse a single CSV line into fields, respecting quoted fields per RFC 4180.
 */
export function parseCSVLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < line.length) {
    const char = line[i];

    if (inQuotes) {
      if (char === '"') {
        // Check for escaped quote (double quote)
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '""';
          i += 2;
        } else {
          // End of quoted field
          current += '"';
          inQuotes = false;
          i++;
        }
      } else {
        current += char;
        i++;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
        current += '"';
        i++;
      } else if (char === ',') {
        fields.push(current);
        current = '';
        i++;
      } else {
        current += char;
        i++;
      }
    }
  }

  fields.push(current);
  return fields;
}

/**
 * Serialize fields back into a CSV line.
 */
export function serializeCSVLine(fields: string[]): string {
  return fields.join(',');
}

/**
 * Validate that a string is valid UTF-8.
 * In Node.js, strings are always UTF-16 internally, but we check
 * that the content doesn't contain replacement characters or invalid sequences.
 */
export function validateUTF8(content: string): boolean {
  // Check for the Unicode replacement character which indicates encoding issues
  return !content.includes('\uFFFD');
}

/**
 * Validate that date values in the CSV match ISO 8601 format (YYYY-MM-DD HH:MM:SS).
 * Returns an array of warnings for non-compliant dates.
 */
export function validateDateFormat(
  csvContent: string,
  dateColumns: number[]
): string[] {
  const warnings: string[] = [];

  if (dateColumns.length === 0) {
    return warnings;
  }

  const isoDatePattern = /^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}$/;
  const isoDateOnlyPattern = /^\d{4}-\d{2}-\d{2}$/;

  const lines = csvContent.split('\n');

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;

    const fields = parseCSVLine(line);
    for (const colIdx of dateColumns) {
      if (colIdx < fields.length) {
        const value = fields[colIdx].trim().replace(/^"|"$/g, '');
        if (value === '') continue; // NULL/empty is fine

        if (!isoDatePattern.test(value) && !isoDateOnlyPattern.test(value)) {
          warnings.push(
            `Row ${i + 1}, column ${colIdx + 1}: date value '${value}' is not in ISO 8601 format`
          );
        }
      }
    }
  }

  return warnings;
}

/**
 * Detect columns that likely contain boolean values by examining data patterns.
 * Looks for columns where all non-empty values are -1, 0, 1, true, or false.
 */
export function detectBooleanColumns(csvContent: string): number[] {
  const lines = csvContent.split('\n');
  if (lines.length < 2) return [];

  const headerFields = parseCSVLine(lines[0]);
  const numColumns = headerFields.length;

  // Track which columns could be boolean
  const couldBeBoolean = new Array(numColumns).fill(true);
  const hasValues = new Array(numColumns).fill(false);

  const booleanValues = new Set(['-1', '0', '1', 'true', 'false', 'yes', 'no']);

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;

    const fields = parseCSVLine(line);
    for (let col = 0; col < Math.min(fields.length, numColumns); col++) {
      const value = fields[col].trim().replace(/^"|"$/g, '').toLowerCase();
      if (value === '') continue; // Skip empty/NULL

      hasValues[col] = true;
      if (!booleanValues.has(value)) {
        couldBeBoolean[col] = false;
      }
    }
  }

  const booleanColumns: number[] = [];
  for (let col = 0; col < numColumns; col++) {
    if (couldBeBoolean[col] && hasValues[col]) {
      booleanColumns.push(col);
    }
  }

  return booleanColumns;
}
