// CSV cells for the GST export #74 (BD-85 c; RFC 4180; OWASP CSV injection).
import { describe, it, expect } from 'vitest';
import { csvCell, csvLine, rupees } from '../src/reports/csv.js';

describe('csv cells (BD-85 c)', () => {
  it('never lets a spreadsheet run a cell, keeps numbers numbers, quotes what needs quoting', () => {
    expect([
      csvCell('=HYPERLINK("x")'), csvCell('+1+1'), csvCell('-cmd'), csvCell('@SUM(A1)'), csvCell('\tx'), csvCell('\rx'),
      csvCell('-0.20'), csvCell('123.45'), csvCell('-5'), csvCell('NLG-261211-001'), csvCell('a,b'), csvCell('say "hi"'), csvCell('two\nlines'), csvCell(''),
    ]).toEqual([
      `"'=HYPERLINK(""x"")"`, "'+1+1", "'-cmd", "'@SUM(A1)", "'\tx", `"'\rx"`,
      '-0.20', '123.45', '-5', 'NLG-261211-001', '"a,b"', '"say ""hi"""', '"two\nlines"', '',
    ]);
    expect(csvLine(['a', '=b', '1.00'])).toBe("a,'=b,1.00\r\n");
  });
  it('rupees from whole paise, two decimals, sign kept', () => {
    expect([rupees(0), rupees(5), rupees(-20), rupees(12_345), rupees(-100), rupees(100_000_00)]).toEqual(['0.00', '0.05', '-0.20', '123.45', '-1.00', '100000.00']);
    expect(() => rupees(1.5)).toThrow();
  });
});
