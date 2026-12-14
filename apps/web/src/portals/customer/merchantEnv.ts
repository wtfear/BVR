// BD-90 (e): merchant details come from VITE_* env at build time, with the same non-sensitive fallback /about uses.
// NFR:L124: the 14-digit FSSAI number is mandatory in the customer site footer (Slice 3.6a audit fix).
export function merchantFssaiNumber(): string {
  const value = import.meta.env.VITE_MERCHANT_FSSAI?.trim();
  return value ? value : 'Configured in merchant environment';
}
