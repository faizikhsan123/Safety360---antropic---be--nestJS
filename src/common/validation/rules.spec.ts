import { check, passwordDefaults, PASSWORD_MESSAGES, requiredIf, boolInput } from './rules';

describe('Laravel-style validator', () => {
  it('required stops the field; other rules are skipped for an absent key but a null is still type-checked', async () => {
    expect(await check({}, { name: ['required', 'string', 'max:5'] })).toEqual({ name: ['The name field is required.'] });
    expect(await check({ name: null }, { name: ['required', 'string'] })).toEqual({ name: ['The name field is required.'] }); // not also "must be a string"
    expect(await check({}, { name: ['sometimes', 'string'] })).toEqual({});
    expect(await check({ name: null }, { name: ['sometimes', 'string'] })).toEqual({ name: ['The name field must be a string.'] });
    expect(await check({ name: null }, { name: ['nullable', 'string'] })).toEqual({});
    expect(await check({ name: 'toolong' }, { name: ['string', 'max:5'] })).toEqual({
      name: ['The name field must not be greater than 5 characters.'],
    });
    expect(await check({ name: 'é'.repeat(5) }, { name: ['max:5'] })).toEqual({}); // characters, not bytes
  });

  it('wording of the built-in rules', async () => {
    const errors = await check(
      { email: 'nope', age: 'x', flag: 'maybe', list: 'x', tiny: [] as unknown[] },
      { email: ['email'], age: ['integer'], flag: ['boolean'], list: ['array'], tiny: ['array', 'min:1'] },
    );
    expect(errors).toEqual({
      email: ['The email field must be a valid email address.'],
      age: ['The age field must be an integer.'],
      flag: ['The flag field must be true or false.'],
      list: ['The list field must be an array.'],
      tiny: ['The tiny field must have at least 1 items.'],
    });
  });

  it('wildcards expand per item; distinct flags every duplicate; integer accepts numeric strings; messages can be overridden', async () => {
    expect(await check({ ids: ['1', 2, 'x', 1] }, { 'ids.*': ['integer', 'distinct'] })).toEqual({
      'ids.0': ['The ids.0 field has a duplicate value.'],
      'ids.2': ['The ids.2 field must be an integer.'],
      'ids.3': ['The ids.3 field has a duplicate value.'],
    });
    expect(await check({ ids: [] }, { ids: ['required'] }, { 'ids.required': 'Pick one' })).toEqual({ ids: ['Pick one'] });
  });

  it('confirmed / different / requiredIf', async () => {
    expect(await check({ password: 'a', password_confirmation: 'b' }, { password: ['confirmed'] })).toEqual({
      password: ['The password field confirmation does not match.'],
    });
    expect(await check({ password: 'a' }, { password: ['confirmed'] })).toEqual({
      password: ['The password field confirmation does not match.'],
    });
    expect(await check({ password: 'a', old: 'a' }, { password: ['different:old'] })).toEqual({
      password: ['The password field and old must be different.'],
    });
    expect(await check({ password: 'a' }, { password: ['different:old'] })).toHaveProperty('password'); // absent counterpart fails, like Laravel
    const rule = requiredIf((input) => input.mode === 'x');
    expect(await check({ mode: 'x' }, { code: [rule, 'nullable', 'string'] })).toEqual({ code: ['The code field is required.'] });
    expect(await check({ mode: 'y' }, { code: [rule, 'nullable', 'string'] })).toEqual({});
  });

  it('Password::defaults(): min 8, a letter and a number, with the prototype wording and no duplicate message', async () => {
    const run = (value: string) => check({ password: value }, { password: ['required', 'string', passwordDefaults()] }, PASSWORD_MESSAGES);
    expect(await run('abc')).toEqual({ password: ['At least 8 characters', 'Combine letters and numbers'] });
    expect(await run('abcdefgh')).toEqual({ password: ['Combine letters and numbers'] });
    expect(await run('12345678')).toEqual({ password: ['Combine letters and numbers'] });
    expect(await run('!!!!!!!!')).toEqual({ password: ['Combine letters and numbers'] }); // letters + numbers messages are identical: listed once
    expect(await run('Abcd1234')).toEqual({});
    expect(await run('pässwörd9')).toEqual({}); // \pL / \pN are unicode aware
  });

  it('boolInput follows $request->boolean()', () => {
    expect([true, 1, '1', 'true', 'on', 'yes'].map((v) => boolInput(v, false))).toEqual([true, true, true, true, true, true]);
    expect([false, 0, '0', 'false', 'off', 'no'].map((v) => boolInput(v, true))).toEqual([false, false, false, false, false, false]);
    expect([boolInput(undefined, true), boolInput(null, false)]).toEqual([true, false]);
  });
});
