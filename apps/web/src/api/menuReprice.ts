// BD-141: the A-29 request body. Kept out of the staff screens, which show only plain words (BD-132).
import type { AdminMenuResponse, MenuRepriceBody } from './types';

/** `percentBps` 300 = +3%; `shown` is the menu the Admin previewed; `group` is a category id or 'ALL'. */
export function repriceBody(percentBps: number, shown: Pick<AdminMenuResponse, 'menu_version'>, group: string): MenuRepriceBody {
  return { percent_bps: percentBps, expected_menu_version: shown.menu_version, ...(group === 'ALL' ? {} : { category_id: group }) };
}
