// BD-131: the four staff portals are separate installable apps on one origin. An app's scope is its base path, so its
// sign-in page must live under it, or the installed app shows a browser bar at every sign-in. The old shared pages
// (/staff/login, /staff/change-pin, /pair; UX:L126) still work for old links.
export interface StaffApp {
  key: 'admin' | 'delivery' | 'counter' | 'kot';
  base: string;
  signIn: string;
  /** As in public/manifest-<key>.webmanifest. */
  name: string;
  shortName: string;
}

export const STAFF_APPS: readonly StaffApp[] = [
  { key: 'admin', base: '/admin', signIn: '/admin/login', name: 'Bangaru Vakili Admin', shortName: 'BV Admin' },
  { key: 'delivery', base: '/delivery', signIn: '/delivery/login', name: 'Bangaru Vakili Delivery', shortName: 'BV Delivery' },
  { key: 'counter', base: '/counter', signIn: '/counter/pair', name: 'Bangaru Vakili Counter', shortName: 'BV Counter' },
  { key: 'kot', base: '/kot', signIn: '/kot/pair', name: 'Bangaru Vakili Kitchen', shortName: 'BV Kitchen' },
];

export const manifestHref = (app: StaffApp): string => `/manifest-${app.key}.webmanifest`;

export function staffAppFor(pathname: string): StaffApp | null {
  const first = pathname.split('/')[1];
  return STAFF_APPS.find((a) => a.key === first) ?? null;
}

/** Where a signed-out visitor of this path signs in (people) or pairs (Counter and Kitchen terminals). */
export function signInPath(pathname: string): string {
  return staffAppFor(pathname.startsWith('/kds') ? '/kot' : pathname)?.signIn ?? '/staff/login';
}

export function isSignInPath(pathname: string): boolean {
  return pathname.startsWith('/pair') || pathname.startsWith(signInPath(pathname));
}

/** Only people have a PIN: an Admin on the Counter board changes theirs on the shared page. */
export function changePinPath(pathname: string): string {
  const key = staffAppFor(pathname)?.key;
  return key === 'admin' || key === 'delivery' ? `/${key}/change-pin` : '/staff/change-pin';
}
