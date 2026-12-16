import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addToman, allocateProportionally, formatToman, normalizeDigits,
  parseToman, subtractToman
} from './money.js';
import {
  compareJalaliDates, dateInPeriod, formatJalaliDate,
  gregorianToJalali, isJalaliLeapYear, jalaliMonthLength, jalaliToGregorian, parseJalaliDate
} from './dates.js';

test('normalizes Persian and Arabic-Indic digits', () => {
  assert.equal(normalizeDigits('۱۲۳۴۵۶'), '123456');
  assert.equal(normalizeDigits('١٢٣٤٥٦'), '123456');
});

test('parses integer Toman amounts and grouping separators', () => {
  assert.equal(parseToman('۱۲۳٬۴۵۶'), 123456);
  assert.equal(parseToman('١٢٣,٤٥٦'), 123456);
  assert.equal(parseToman(' 1 234 '), 1234);
  assert.equal(parseToman(-250), -250);
});

test('rejects invalid and unsafe amounts', () => {
  for (const value of ['', '12.5', '12تومان', '--2']) {
    assert.throws(() => parseToman(value));
  }
  assert.throws(() => parseToman(Number.MAX_SAFE_INTEGER + 1));
  assert.throws(() => parseToman(1.25));
});

test('adds, subtracts and formats Toman amounts', () => {
  assert.equal(addToman('۱۰۰', 200, '۳۰۰'), 600);
  assert.equal(subtractToman(1000, '۲۵۰'), 750);
  assert.match(formatToman(123456), /۱۲۳/);
  assert.throws(() => addToman(Number.MAX_SAFE_INTEGER, 1));
});

test('allocates discounts proportionally without losing a Toman', () => {
  const shares = allocateProportionally(100, [1, 1, 1]);
  assert.deepEqual(shares, [33, 33, 34]);
  assert.equal(shares.reduce((sum, n) => sum + n, 0), 100);
  assert.deepEqual(allocateProportionally(-10, [1, 3]), [-2, -8]);
  assert.throws(() => allocateProportionally(10, [0, 0]));
  assert.throws(() => allocateProportionally(10, [-1, 2]));
});

test('validates Jalali leap years and Esfand length', () => {
  assert.equal(isJalaliLeapYear(1403), true);
  assert.equal(isJalaliLeapYear(1402), false);
  assert.equal(jalaliMonthLength(1403, 12), 30);
  assert.equal(jalaliMonthLength(1402, 12), 29);
  assert.doesNotThrow(() => parseJalaliDate('۱۴۰۳/۱۲/۳۰'));
  assert.throws(() => parseJalaliDate('۱۴۰۲/۱۲/۳۰'));
});

test('rejects impossible Jalali month and day values', () => {
  for (const value of ['1403/13/01', '1403/00/01', '1403/01/00', '1403/01/32', '1403/07/31']) {
    assert.throws(() => parseJalaliDate(value), value);
  }
});

test('normalizes and formats Jalali dates', () => {
  assert.equal(parseJalaliDate('۱۴۰۳-۰۱-۰۱').iso, '1403/01/01');
  assert.equal(formatJalaliDate('1403/1/1'), '1403/01/01');
});

test('converts Jalali new year dates to Gregorian correctly', () => {
  assert.equal(jalaliToGregorian('۱۴۰۳/۰۱/۰۱').iso, '2024-03-20');
  assert.equal(jalaliToGregorian('۱۴۰۲/۰۱/۰۱').iso, '2023-03-21');
  assert.equal(jalaliToGregorian('1400/01/01').iso, '2021-03-21');
});

test('compares Jalali dates as calendar dates and checks inclusive periods', () => {
  assert.equal(compareJalaliDates('1403/01/02', '1403/01/01'), 1);
  assert.equal(compareJalaliDates('1403/01/01', '1403/01/01'), 0);
  assert.equal(dateInPeriod('1403/01/02', '1403/01/01', '1403/01/02'), true);
  assert.equal(dateInPeriod('1403/01/03', '1403/01/01', '1403/01/02'), false);
});


test('converts Gregorian payment dates to strict Jalali dates and round-trips', () => {
  assert.equal(gregorianToJalali('2026-12-25').iso,'1405/10/04');
  assert.equal(gregorianToJalali('2026-03-21').iso,'1405/01/01');
  assert.equal(jalaliToGregorian(gregorianToJalali('2026-12-25').iso).iso,'2026-12-25');
  assert.throws(()=>gregorianToJalali('2026-02-30'),/invalid_gregorian_date/);
});
