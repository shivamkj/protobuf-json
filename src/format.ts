// Wire format selection. Schemas encode with the binary protobuf format unless
// told otherwise; the switch lives on `globalThis` so it can be flipped from a
// browser console (`__PB_FORMAT__ = 'json'`) without touching application code.

export type Format = 'binary' | 'json'

export const CONTENT_TYPES: Readonly<Record<Format, string>> = {
  binary: 'application/x-protobuf',
  json: 'application/json'
}

declare global {
  // eslint-disable-next-line no-var
  var __PB_FORMAT__: Format | undefined
}

function checkFormat(format: unknown): asserts format is Format | undefined {
  if (format !== undefined && format !== 'binary' && format !== 'json') {
    throw new TypeError(`Unknown format ${JSON.stringify(format)}, expected "binary" or "json"`)
  }
}

/**
 * Sets the default wire format for every schema without its own `format`.
 * Same as assigning `globalThis.__PB_FORMAT__`; pass `undefined` to reset to binary.
 */
export function configure(options: { format: Format | undefined }): void {
  checkFormat(options.format)
  globalThis.__PB_FORMAT__ = options.format
}

/** The global default format: `globalThis.__PB_FORMAT__`, or `'binary'`. */
export function defaultFormat(): Format {
  return globalThis.__PB_FORMAT__ === 'json' ? 'json' : 'binary'
}

export { checkFormat }
