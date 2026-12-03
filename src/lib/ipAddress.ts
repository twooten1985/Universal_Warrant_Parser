/**
 * Strict IP address checks used before an address is shown as an IP, put on the map, or
 * looked up online. Dotted text such as "07.01.06.41" (a month.day.hour.minute stamp) looks
 * like IPv4 to a loose \d{1,3} pattern, so octets with a leading zero are rejected: logs write
 * IPv4 without padding, and "07" is octal in some parsers anyway.
 */

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4_STRICT = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);

/** True for a canonical dotted-quad IPv4 address: four 0-255 octets, no leading zeros. */
export function isValidIpv4(value: string | null | undefined): boolean {
  return IPV4_STRICT.test(String(value ?? '').trim());
}

export function isIpv6(value: string): boolean {
  const v = String(value ?? '').trim();
  if (!v.includes(':')) return false;
  if (v.length > 64) return false;
  if ((v.match(/::/g) || []).length > 1) return false;
  const zoneStripped = v.split('%')[0];
  const halves = zoneStripped.split('::');
  const check = (part: string, allowEmpty: boolean) => {
    if (!part) return allowEmpty;
    const bits = part.split(':');
    if (bits.some(b => b.length < 1 || b.length > 4 || !/^[0-9a-f]+$/i.test(b))) {
      const last = bits[bits.length - 1];
      if (isValidIpv4(last)) {
        return bits.slice(0, -1).every(b => b.length >= 1 && b.length <= 4 && /^[0-9a-f]+$/i.test(b));
      }
      return false;
    }
    return true;
  };
  const embeddedV4 = (part: string) => isValidIpv4(part.split(':').pop() || '');
  if (halves.length === 1) {
    const bits = halves[0].split(':');
    const need = embeddedV4(halves[0]) ? 7 : 8;
    return bits.length === need && check(halves[0], false);
  }
  if (halves.length !== 2) return false;
  const left = halves[0] ? halves[0].split(':').length : 0;
  const right = halves[1] ? halves[1].split(':').length : 0;
  if (left + right > 7) return false;
  return check(halves[0], true) && check(halves[1], true);
}

/** IPv4 (strict) or IPv6. */
export function isValidIpAddress(value: string | null | undefined): boolean {
  const v = String(value ?? '').trim();
  if (!v) return false;
  return isValidIpv4(v) || isIpv6(v);
}
