/** Store a decoded Code 128, UPC, EAN or QR value exactly, including leading zeroes. */
export function barcodeValue(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /\u0000/.test(value)) {
    throw new Error('Enter a nonblank barcode or QR value of up to 4,096 characters.')
  }
  return value
}
