import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'results/', '.venv/'] },
  js.configs.recommended,
  {
    files: ['assets/js/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.browser, THREE: 'readonly', pannellum: 'readonly' },
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['assets/js/landing.js'],
    languageOptions: { sourceType: 'script' },
  },
];
