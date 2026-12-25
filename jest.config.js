/** Jest: unit tests next to the code (*.spec.ts), e2e tests in test/ (*.e2e-spec.ts) against safety360_nest_test. */
module.exports = {
  testEnvironment: 'node',
  rootDir: '.',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  testRegex: '.*\\.(e2e-)?spec\\.ts$',
  setupFiles: ['<rootDir>/test/setup-env.ts'],
  moduleFileExtensions: ['js', 'json', 'ts', 'mjs'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json', diagnostics: false }],
  },
  // Better Auth and friends are ESM-only. Jest loads them through Node's require(esm) (Node >= 24.9 / 22.18 with
  // --experimental-vm-modules, see the "test" script), so node_modules stays untransformed.
  testTimeout: 30000,
};
