import { platform } from 'node:os';

export type { ExtractorInterface } from './mdbtools-wrapper.js';
export { Extractor } from './mdbtools-wrapper.js';
export { AdodbExtractor } from './adodb-extractor.js';

import { Extractor } from './mdbtools-wrapper.js';
import { AdodbExtractor } from './adodb-extractor.js';
import type { ExtractorInterface } from './mdbtools-wrapper.js';

/**
 * Returns the appropriate extractor for the current platform.
 * Windows: uses ADODB/ACE OLEDB driver via PowerShell
 * Linux/macOS: uses mdbtools CLI
 */
export function createExtractor(): ExtractorInterface {
  if (platform() === 'win32') {
    return new AdodbExtractor();
  }
  return new Extractor();
}
