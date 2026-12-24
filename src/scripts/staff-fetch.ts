// Every studio request goes through here, so a lost sign-in or a lost signal reads the same everywhere.
export class SignedOutError extends Error {
  constructor() {
    super("You've been signed out. Sign in again to carry on.");
  }
}
export class NoSignalError extends Error {
  constructor() {
    super("No signal. Check your internet and try again.");
  }
}
/** Cloudflare Access answers an expired sign-in with a redirect to its login page, which a background request can't follow. */
export async function staffFetch(url: string, init: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "manual" });
  } catch {
    throw new NoSignalError();
  }
  if (response.type === "opaqueredirect" || response.status === 401) throw new SignedOutError();
  return response;
}
