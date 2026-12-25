/** Equipment tag normalisation (port of App\Support\Tag, D9): "4221-ait00121" -> "4221-AIT-0121". */
export const TAG_PATTERN = /^\d{4}-(AIT|AT|LEL)-\d{4}[A-Z]?$/;
export const TAG_FORMAT_MESSAGE = 'Tag format must be NNNN-AIT-NNNN';
export const TAG_MAX = 50;

const asciiUpper = (value: string): string => value.replace(/[a-z]/g, (c) => c.toUpperCase());

export function normalizeTag(value: string | null | undefined): string {
  let tag = asciiUpper((value ?? '').trim());
  tag = tag.replace(/\s+/g, '-').replace(/_/g, '-').replace(/-+/g, '-');
  return tag.replace(/^(\d{4})-?(AIT|AT|LEL)-?(\d{3,6})([A-Z]?)$/, (_all, a: string, b: string, c: string, d: string) => {
    let number = c;
    while (number.length > 4 && number[0] === '0') number = number.slice(1);
    return `${a}-${b}-${number.padStart(4, '0')}${d}`;
  });
}
