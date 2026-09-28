import js from '@eslint/js';
import globals from 'globals';

// Lints the shipping Node code (bin/, lib/, server/). web/ is a separate
// sub-package with its own tooling and is not covered here.
export default [
  {
    files: ['bin/**/*.mjs', 'lib/**/*.mjs', 'server/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: globals.node
    },
    rules: js.configs.recommended.rules
  }
];
