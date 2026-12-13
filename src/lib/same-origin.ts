/**
 * True when a form post came from this site. Browsers send Origin on form posts;
 * some send "null" under strict referrer settings, so Sec-Fetch-Site is accepted as a fallback.
 */
export function sameOrigin(request: Request, origin: string) {
  const sent = request.headers.get('origin');
  if (sent && sent !== 'null') return sent === origin;
  return request.headers.get('sec-fetch-site') === 'same-origin';
}
