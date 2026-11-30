/** Browser fetch supplies Origin or Fetch Metadata. Native store calls have neither. */
export function isBrowserRequest(headers: Headers): boolean {
  return headers.has("Origin") || headers.has("Sec-Fetch-Mode");
}
