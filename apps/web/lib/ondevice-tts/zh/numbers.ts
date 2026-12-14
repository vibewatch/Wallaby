/**
 * Spells Arabic numerals in Chinese text the way misaki's front-end does through cn2an
 * (`an2cn`): plain integers as counted numbers (1024 → 一千零二十四), years digit by digit
 * (2024年 → 二零二四年), decimals with 点, percentages with 百分之, fractions with 分之 and a
 * leading minus as 负. Every output character keeps the source range of the numeral it came
 * from, so read-along can highlight the digits that are being spoken.
 */

/** One character of normalized text and the UTF-16 range of the source text it stands for. */
export interface SourceChar {
  ch: string;
  start: number;
  end: number;
}

const DIGITS = "零一二三四五六七八九";
const SMALL_UNITS = ["", "十", "百", "千"];
const LARGE_UNITS = ["", "万", "亿", "万亿"];

function spellDigits(digits: string): string {
  let out = "";
  for (const d of digits) out += DIGITS[Number(d)] ?? "";
  return out;
}

/** 1–9999 as a counted number, without the 一 that is dropped before a leading 十. */
function spellSection(value: number): string {
  let out = "";
  let zero = false;
  for (let place = 3; place >= 0; place--) {
    const digit = Math.floor(value / 10 ** place) % 10;
    if (digit === 0) {
      if (out) zero = true;
      continue;
    }
    if (zero) {
      out += "零";
      zero = false;
    }
    out += DIGITS[digit] + SMALL_UNITS[place];
  }
  return out;
}

/**
 * A run of ASCII digits as a counted number. Numbers with a leading zero or more than ten
 * digits (codes, phone numbers) are read digit by digit; cn2an only does that past 16 digits,
 * which reads a mobile number as hundreds of billions.
 */
export function spellInteger(digits: string): string {
  if (!/^\d+$/.test(digits)) return digits;
  if ((digits.length > 1 && digits.startsWith("0")) || digits.length > 10) return spellDigits(digits);
  const groups: string[] = [];
  for (let end = digits.length; end > 0; end -= 4) groups.unshift(digits.slice(Math.max(0, end - 4), end));
  let out = "";
  let pendingZero = false;
  groups.forEach((group, index) => {
    const value = Number(group);
    const unit = LARGE_UNITS[groups.length - 1 - index] ?? "";
    if (value === 0) {
      if (out) pendingZero = true;
      return;
    }
    if (out && (pendingZero || value < 1000)) out += "零";
    out += spellSection(value) + unit;
    pendingZero = false;
  });
  if (!out) return "零";
  return out.startsWith("一十") ? out.slice(1) : out;
}

/** A decimal such as 3.14 → 三点一四. */
export function spellDecimal(integer: string, fraction: string): string {
  return `${spellInteger(integer)}点${spellDigits(fraction)}`;
}

const MEASURE_WORDS = "个位只本条张件次项种名台辆架头匹块片支把双对份家间座所门首部篇道句节层颗粒杯瓶碗场趟遍倍千万亿";

// Order matters: the first alternative that matches at a position wins.
const NUMBER = new RegExp(
  [
    String.raw`(?<year>\d{4})(?=年)`,
    String.raw`(?<neg>[-−])?(?<pint>\d+(?:,\d{3})*)(?:\.(?<pfrac>\d+))?[%％]`,
    String.raw`(?<num>\d+)\/(?<den>\d+)(?![\d/])`,
    String.raw`(?<neg2>[-−])?(?<int>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?<frac>\d+))?`,
  ].join("|"),
  "g",
);

function spellMatch(groups: Record<string, string | undefined>): string {
  if (groups.year) return spellDigits(groups.year);
  if (groups.pint !== undefined) {
    const value = groups.pfrac ? spellDecimal(groups.pint.replace(/,/g, ""), groups.pfrac) : spellInteger(groups.pint.replace(/,/g, ""));
    return `${groups.neg ? "负" : ""}百分之${value}`;
  }
  if (groups.num !== undefined && groups.den !== undefined) return `${spellInteger(groups.den)}分之${spellInteger(groups.num)}`;
  const integer = (groups.int ?? "").replace(/,/g, "");
  const value = groups.frac ? spellDecimal(integer, groups.frac) : spellInteger(integer);
  return `${groups.neg2 ? "负" : ""}${value}`;
}

/**
 * Normalizes `text[from, to)` to characters with source ranges: full-width digits and letters
 * become ASCII, then numerals are spelled out in Chinese. A minus sign only counts as 负 when it
 * does not follow a Latin letter or digit (so 2-3 stays a range).
 */
export function spellNumbers(text: string, from = 0, to = text.length): SourceChar[] {
  const chars: SourceChar[] = [];
  let ascii = "";
  const origin: number[] = [];
  for (let i = from; i < to; i++) {
    const code = text.charCodeAt(i);
    // Full-width ASCII (Ｆ, １, ％) folds to ASCII; full-width punctuation is mapped later.
    const folded = code >= 0xff10 && code <= 0xff5a && /[０-９Ａ-Ｚａ-ｚ％]/.test(text[i]!) ? String.fromCharCode(code - 0xfee0) : text[i]!;
    ascii += folded;
    origin.push(i);
  }
  let last = 0;
  for (const match of ascii.matchAll(NUMBER)) {
    let index = match.index;
    let raw = match[0];
    const groups: Record<string, string | undefined> = { ...match.groups };
    if ((groups.neg || groups.neg2) && index > 0 && /[A-Za-z0-9]/.test(ascii[index - 1]!)) {
      // "2-3" or "A-1": the dash is not a sign.
      groups.neg = undefined;
      groups.neg2 = undefined;
      index += 1;
      raw = raw.slice(1);
    }
    for (let i = last; i < index; i++) chars.push({ ch: ascii[i]!, start: origin[i]!, end: origin[i]! + 1 });
    const start = origin[index]!;
    const end = origin[index + raw.length - 1]! + 1;
    let spelled = spellMatch(groups);
    // 2 counting things is 两: 两个, 两本, 两万; 二月 and 二号 stay.
    if (spelled === "二" && MEASURE_WORDS.includes(ascii[index + raw.length] ?? "")) spelled = "两";
    for (const ch of spelled) chars.push({ ch, start, end });
    last = index + raw.length;
  }
  for (let i = last; i < ascii.length; i++) chars.push({ ch: ascii[i]!, start: origin[i]!, end: origin[i]! + 1 });
  return chars;
}
