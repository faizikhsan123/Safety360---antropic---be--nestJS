/**
 * Paths (array indexes written as `[]`) whose values are legitimately different between two runs. Keep this list short and
 * explain every entry; everything else is a real difference.
 */
export const IGNORED_PATHS: RegExp[] = [
  // wall-clock stamp of the response (the two servers answer a second apart)
  /^data\.meta\.generated_at$/,
  // the two servers are signed in a second apart; the spelling itself (whole seconds, .000000Z) is checked by test/golden-fixes
  /^data(\[\])?\.last_login_at$/,
];
