// BD-59 (refined by BD-74): what counts as customer data on a kitchen slip, and when the customer's note is withheld.
import { describe, it, expect } from 'vitest';
import { customerDataOf, findCustomerData, noteHoldsCustomerData } from '../../src/pure/kotPrivacy.js';

const ADDRESS = { id: '019b0000-0000-7000-8000-000000000001', label: 'Home', house_no: '4-2-118', colony_or_street: 'Prakasham Bazar', landmark: 'Opp. SBI Main Branch',
  area_tag: 'Ramagiri', zone_id: '019b0000-0000-7000-8000-000000000002', lat: 17.05, lng: 79.27 };
const of = (name: string, address: Record<string, unknown> = ADDRESS, phone = '+919848012345') => customerDataOf({ name, phone, address });
const c = of('Lakshmi Devi');

describe('the customer note (screened before it reaches the slip)', () => {
  it.each([
    ['the phone', 'call 9848012345 at the gate'], ['the phone with +91 and spaces', 'Call +91 98480 12345'], ['the phone split by words', '98480 then 12345'],
    ['the name', 'for LAKSHMI  devi please'], ['the name with punctuation', 'Lakshmi-Devi, less oil'],
    ['the house number', 'bring to 4-2-118'], ['the street', 'near prakasham bazar'], ['the landmark without its dot', 'opp SBI main branch'],
  ])('is withheld when it contains %s', (_w, note) => expect(noteHoldsCustomerData(note, c)).toBe(true));

  it.each([
    ['ordinary wishes', 'Less spicy, extra raita'], ['part of a longer word', 'lakshmidevishree style'], ['only a first name', 'Lakshmi likes it hot'],
    ['the address label', 'pack like home food'], ['the area, which every KOT prints anyway', 'Ramagiri style'], ['nine digits of the phone', '984801234'], ['nothing', ''],
  ])('is printed when it holds %s', (_w, note) => expect(noteHoldsCustomerData(note, c)).toBe(false));

  // BD-144: a word too long for one KOT line is cut mid-word, which could split a name hidden inside it
  it('a name hidden in a word too long for one printed line is withheld; a shorter run-together word is not', () => {
    expect(noteHoldsCustomerData(`${'x'.repeat(44)}lakshmi devi`, c)).toBe(true);
    expect(noteHoldsCustomerData(`${'x'.repeat(40)}prakashambazar`, c)).toBe(true);
    expect(noteHoldsCustomerData(`${'x'.repeat(44)} less spicy`, c)).toBe(false);
    expect(noteHoldsCustomerData('lakshmidevishree style', c)).toBe(false);
  });

  it('"Pal" does not match "Palak Paneer" but does match "for Pal"', () => {
    expect(noteHoldsCustomerData('extra palak paneer', of('Pal'))).toBe(false);
    expect(noteHoldsCustomerData('for Pal', of('Pal'))).toBe(true);
  });
  it('a value of fewer than three letters or digits is too short to mean anything', () => {
    expect(noteHoldsCustomerData('cut in 12 pieces', of('Om', { house_no: '12' }))).toBe(false);
  });
  it('a Telugu name prints as ????, so it neither matches nor withholds unrelated text', () => {
    expect(noteHoldsCustomerData('?? ??', of('లక్ష్మి దేవి'))).toBe(false);
  });
});

describe('the finished slip', () => {
  it('finds a name, an address part or the phone on any line', () => {
    expect(findCustomerData('1 x BIRYANI\nfor LAKSHMI DEVI', c, [])).toBe('NAME_OR_ADDRESS');
    expect(findCustomerData('1 x BIRYANI\n98480 12345', c, [])).toBe('PHONE');
    expect(findCustomerData('1 x BIRYANI', c, [])).toBeNull();
  });
  it('a value the restaurant itself prints is not customer data: house number 042 on order ...-042, a customer called Biryani', () => {
    const slip = 'Order : NLG-261210-042\n 1   CHICKEN BIRYANI';
    const x = of('Biryani', { house_no: '042' });
    expect(findCustomerData(slip, x, [])).toBe('NAME_OR_ADDRESS');
    expect(findCustomerData(slip, x, ['NLG-261210-042', 'Chicken Biryani'])).toBeNull();
    expect(findCustomerData(`${slip}\nPRAKASHAM BAZAR`, of('Biryani', { house_no: '042', landmark: 'Prakasham Bazar' }), ['NLG-261210-042', 'Chicken Biryani'])).toBe('NAME_OR_ADDRESS');
  });
  it('the phone is never excused, and digits of separate fields never add up to a phone', () => {
    expect(findCustomerData('9848012345', c, ['9848012345'])).toBe('PHONE');
    expect(findCustomerData('Order : NLG-261210-984 Time: 80:12 345', c, [])).toBeNull();
  });
});
