const small = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const scales = ["", "thousand", "million", "billion", "trillion", "quadrillion"];
const thaiDigits = ["ศูนย์", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"];
const thaiPlaces = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"];
const hundred = BigInt(100);

function englishGroup(value: number): string {
  if (value < 20) return small[value];
  if (value < 100) {
    const units = value % 10;
    return tens[Math.floor(value / 10)] + (units ? "-" + small[units] : "");
  }
  const rest = value % 100;
  return small[Math.floor(value / 100)] + " hundred" + (rest ? " and " + englishGroup(rest) : "");
}

function englishInteger(value: bigint) {
  if (!value) return small[0];
  const parts = [];
  const thousand = BigInt(1000);
  for (let scale = 0; value; scale++, value /= thousand) {
    const group = Number(value % thousand);
    if (group) parts.unshift([englishGroup(group), scales[scale]].filter(Boolean).join(" "));
  }
  return parts.join(" ");
}

function thaiInteger(value: bigint) {
  if (!value) return thaiDigits[0];
  const digits = value.toString().split("").map(Number);
  return digits.map((digit, i) => {
    const remaining = digits.length - i - 1;
    const place = remaining % 6;
    const scale = place === 0 && remaining > 0 ? "ล้าน" : "";
    if (!digit) return scale;
    if (place === 1) return digit === 1 ? "สิบ" : digit === 2 ? "ยี่สิบ" : thaiDigits[digit] + "สิบ";
    if (place === 0 && digit === 1 && i > 0) return "เอ็ด" + scale;
    return thaiDigits[digit] + thaiPlaces[place] + scale;
  }).join("");
}

export function amountInWords(satang: bigint) {
  const whole = satang / hundred;
  const change = satang % hundred;
  const english = englishInteger(whole) + " baht"
    + (change ? " and " + englishInteger(change) + " satang" : "") + " only";
  return {
    english: english[0].toUpperCase() + english.slice(1),
    thai: thaiInteger(whole) + "บาท" + (change ? thaiInteger(change) + "สตางค์" : "ถ้วน"),
  };
}
