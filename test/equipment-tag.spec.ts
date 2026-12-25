/** Port of Laravel Tests\Unit\TagTest (data provider + valid / invalid formats). */
import { TAG_PATTERN, normalizeTag } from '../src/master/equipment-tag';

describe('Tag (TagTest)', () => {
  it.each([
    ['spec example', '4221-ait00121', '4221-AIT-0121'],
    ['already valid', '4221-AIT-0101', '4221-AIT-0101'],
    ['lower case', '4221-ait-0101', '4221-AIT-0101'],
    ['no dashes', '4221ait0101', '4221-AIT-0101'],
    ['spaces', '4221 AIT 0101', '4221-AIT-0101'],
    ['underscores', '4221_AIT_0101', '4221-AIT-0101'],
    ['double dashes', '4221--AIT--0101', '4221-AIT-0101'],
    ['surrounding spaces', '  4221-ait-0101 ', '4221-AIT-0101'],
    ['three digits padded', '3380-at-001', '3380-AT-0001'],
    ['leading zeros removed', '4891-AIT-000107', '4891-AIT-0107'],
    ['AT type', '3380-AT-0006', '3380-AT-0006'],
    ['LEL type', '4630-lel-0301', '4630-LEL-0301'],
    ['suffix letter', '4221-ait-0101b', '4221-AIT-0101B'],
    ['five digits kept', '4221-AIT-12345', '4221-AIT-12345'],
  ])('normalize: %s', (_name, input, expected) => {
    expect(normalizeTag(input)).toBe(expected);
  });

  it('valid and invalid formats', () => {
    for (const tag of ['4221-AIT-0101', '3380-AT-0001', '4630-LEL-0301', '4221-AIT-0101B']) {
      expect(TAG_PATTERN.test(normalizeTag(tag))).toBe(true);
    }
    for (const tag of ['', 'ABC', '422-AIT-0101', '4221-XYZ-0101', '4221-AIT-01', '4221-AIT-12345', '4221-AIT-0101BC']) {
      expect(TAG_PATTERN.test(normalizeTag(tag))).toBe(false);
    }
    expect(normalizeTag(null)).toBe('');
  });
});
