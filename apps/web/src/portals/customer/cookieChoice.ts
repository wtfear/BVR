// What the customer answered to the cookie question (BD-133). No answer counts as "only what an order needs".
export type CookieChoice = 'all' | 'needed';
const KEY = 'bvr_cookie_choice';

export function cookieChoice(): CookieChoice | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'all' || v === 'needed' ? v : null;
  } catch {
    return 'needed'; // storage is blocked: nothing can be kept, and the question could never be put away
  }
}

export function chooseCookies(c: CookieChoice): void {
  try {
    window.localStorage.setItem(KEY, c);
  } catch {
    // Asked again next time.
  }
}
