// BD-138 f (owner, 19 Dec 2026): a pasted map link gives the map pin; full Google Maps links are read in the
// browser, short maps.app.goo.gl links need the server and are refused with a hint for now.
import { describe, expect, it } from 'vitest';
import { pinFromMapLink } from '../portals/customer/mapLink';

describe('pinFromMapLink', () => {
  it.each([
    ['https://www.google.com/maps/place/Ramagiri/@17.0601,79.2701,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d17.0575!4d79.2684', 17.0575, 79.2684],
    ['https://www.google.com/maps/@17.0575,79.2684,15z', 17.0575, 79.2684],
    ['https://www.google.com/maps/search/?api=1&query=17.0575%2C79.2684', 17.0575, 79.2684],
    ['https://maps.google.com/?q=17.0575,79.2684', 17.0575, 79.2684],
    ['https://www.google.co.in/maps?ll=17.0575,79.2684&z=16', 17.0575, 79.2684],
    ['geo:17.0575,79.2684?z=17', 17.0575, 79.2684],
    ['  17.0575, 79.2684 ', 17.0575, 79.2684],
    // Stryker 2026-12-20 (BD-146): every Google host shape the rule allows
    ['https://google.com/maps/@17.0575,79.2684,15z', 17.0575, 79.2684], // no sub-domain
    ['https://www.google.com.au/maps/@17.0575,79.2684,15z', 17.0575, 79.2684], // google.com.<cc>
    ['https://maps.google.co.uk/?q=17.0575,79.2684', 17.0575, 79.2684], // google.co.<cc>
    ['https://www.google.de/maps/@17.0575,79.2684,15z', 17.0575, 79.2684], // google.<cc>
    ['Look here https://www.google.com/maps/@17.0575,79.2684,15z thanks', 17.0575, 79.2684],
  ])('reads %s', (link, lat, lng) => {
    expect(pinFromMapLink(link)).toEqual({ ok: true, lat, lng });
  });

  it('the place marker (!3d!4d) wins over the map centre (@)', () => {
    const r = pinFromMapLink('https://www.google.com/maps/place/X/@10.0,70.0,17z/data=!3d17.0575!4d79.2684');
    expect(r).toEqual({ ok: true, lat: 17.0575, lng: 79.2684 });
  });

  it('a short link asks for the long one', () => {
    expect(pinFromMapLink('https://maps.app.goo.gl/AbCdEf123')).toEqual({ ok: false, reason: 'SHORT_LINK' });
    expect(pinFromMapLink('https://goo.gl/maps/AbCdEf123')).toEqual({ ok: false, reason: 'SHORT_LINK' });
  });

  it.each([
    ['https://evil.example/maps/@17.0575,79.2684,15z'], // not Google
    ['https://www.google.com.evil.example/maps/@17.0575,79.2684,15z'],
    ['https://www.google.com/maps/@97.0,79.2684,15z'], // latitude out of range
    ['https://www.google.com/maps/@17.0,190.0,15z'],
    ['https://www.google.com/maps/place/Ramagiri'], // a name, no pin
    ['javascript:alert(1)'],
    ['geo:%E0%A4'], // a broken % code never throws
    ['https://www.google.com/maps/%E0%A4'],
    ['https://www.google.com/maps/%E0%A4?q=17.0575,79.2684'], // a broken path is refused, even with a pin after it
    ['https://www.google.com.a/maps/@17.0575,79.2684,15z'], // not a country code
    ['https://www.google.co.u/maps/@17.0575,79.2684,15z'],
    ['https://www.google.com.12/maps/@17.0575,79.2684,15z'],
    [''],
    ['x'.repeat(3000)],
    // Stryker 2026-12-20 (BD-152): a real link with a pin is still refused past 2,048 characters
    [`https://www.google.com/maps/@17.0575,79.2684,15z?x=${'a'.repeat(2048)}`],
  ])('refuses %s', (link) => {
    expect(pinFromMapLink(link)).toEqual({ ok: false, reason: 'NO_PIN' });
  });
});
