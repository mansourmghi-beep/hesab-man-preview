/**
 * حساب من ۲۱ – هسته تاریخ شمسی
 * Pure Jalali/Gregorian conversion and strict Jalali date validation.
 */
import { normalizeDigits } from './money.js';
const BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
function div(a, b) { return Math.trunc(a / b); }
function mod(a, b) { return a - Math.trunc(a / b) * b; }
function jalCal(jy) {
  const bl = BREAKS.length, gy = jy + 621;
  let leapJ = -14, jp = BREAKS[0], jm = 0, jump = 0;
  if (jy < jp || jy >= BREAKS[bl - 1]) throw new RangeError('jalali_year_out_of_supported_range');
  for (let i = 1; i < bl; i++) {
    jm = BREAKS[i]; jump = jm - jp;
    if (jy < jm) break;
    leapJ += div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ += div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ++;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  let leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}
export function isJalaliLeapYear(year) { return jalCal(Number(year)).leap === 0; }
export function jalaliMonthLength(year, month) {
  const y = Number(year), m = Number(month);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) throw new RangeError('invalid_jalali_year_or_month');
  if (m <= 6) return 31;
  if (m <= 11) return 30;
  return isJalaliLeapYear(y) ? 30 : 29;
}
export function parseJalaliDate(value) {
  const text = normalizeDigits(value).trim().replace(/[-.]/g, '/');
  const match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text);
  if (!match) throw new TypeError('invalid_jalali_date_format');
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const maxDay = jalaliMonthLength(year, month);
  if (day < 1 || day > maxDay) throw new RangeError('invalid_jalali_day');
  return Object.freeze({ year, month, day, iso: String(year).padStart(4,'0')+'/'+String(month).padStart(2,'0')+'/'+String(day).padStart(2,'0') });
}
function gregorianToDayNumber(gy, gm, gd) {
  let d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4) + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}
function dayNumberToGregorian(jdn) {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1, gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { year: gy, month: gm, day: gd };
}
function jalaliToDayNumber(jy, jm, jd) {
  const cal = jalCal(jy);
  return gregorianToDayNumber(cal.gy, 3, cal.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}
export function jalaliToGregorian(value) {
  const date = typeof value === 'string' ? parseJalaliDate(value) : parseJalaliDate(value.year+'/'+value.month+'/'+value.day);
  const g = dayNumberToGregorian(jalaliToDayNumber(date.year, date.month, date.day));
  return Object.freeze({ year:g.year, month:g.month, day:g.day, iso:String(g.year).padStart(4,'0')+'-'+String(g.month).padStart(2,'0')+'-'+String(g.day).padStart(2,'0') });
}
function dayNumberToJalali(jdn) {
  const gregorian=dayNumberToGregorian(jdn);
  let jy=gregorian.year-621;
  const calendar=jalCal(jy);
  const firstDay=gregorianToDayNumber(gregorian.year,3,calendar.march);
  let k=jdn-firstDay;
  let jm,jd;
  if(k>=0){
    if(k<=185){jm=1+div(k,31);jd=mod(k,31)+1;return {year:jy,month:jm,day:jd};}
    k-=186;
  }else{
    jy-=1;k+=179;
    if(calendar.leap===1)k+=1;
  }
  jm=7+div(k,30);jd=mod(k,30)+1;
  return {year:jy,month:jm,day:jd};
}
export function gregorianToJalali(value) {
  const text=normalizeDigits(typeof value==='string'?value:value instanceof Date?value.toISOString().slice(0,10):'').trim();
  const match=/^(\\d{4})-(\\d{1,2})-(\\d{1,2})$/.exec(text);
  if(!match)throw new TypeError('invalid_gregorian_date_format');
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]);
  const check=new Date(Date.UTC(year,month-1,day));
  if(check.getUTCFullYear()!==year||check.getUTCMonth()+1!==month||check.getUTCDate()!==day)throw new RangeError('invalid_gregorian_date');
  const jalali=dayNumberToJalali(gregorianToDayNumber(year,month,day));
  return Object.freeze({...jalali,iso:String(jalali.year).padStart(4,'0')+'/'+String(jalali.month).padStart(2,'0')+'/'+String(jalali.day).padStart(2,'0')});
}
export function formatJalaliDate(value, separator = '/') {
  const date = typeof value === 'string' ? parseJalaliDate(value) : parseJalaliDate(value.year+'/'+value.month+'/'+value.day);
  return [date.year, String(date.month).padStart(2,'0'), String(date.day).padStart(2,'0')].join(separator);
}
export function compareJalaliDates(left, right) {
  const a = parseJalaliDate(left).iso, b = parseJalaliDate(right).iso;
  return a < b ? -1 : a > b ? 1 : 0;
}
export function dateInPeriod(date, start, end) {
  return compareJalaliDates(date, start) >= 0 && compareJalaliDates(date, end) <= 0;
}
