import type { StoredObjectResult } from '../storage/object-storage.port'

export interface MediaScannerPort { assertClean(result: StoredObjectResult): Promise<void> }
export const MEDIA_SCANNER_PORT = Symbol('MEDIA_SCANNER_PORT')
