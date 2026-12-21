import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  { ignores: ['node_modules/', 'server/public/', 'recordings/', 'backups/'] },

  js.configs.recommended,
  {
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      // `try { cleanup() } catch {}` is used deliberately for best-effort cleanup
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // Server, tests and tooling config: Node.js
  {
    files: ['server/**/*.js', 'test/**/*.js', '*.config.js'],
    languageOptions: { globals: globals.node },
  },

  // Client: browser + React
  {
    files: ['client/**/*.{js,jsx}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    // The classic hooks rules. react-hooks v7's "recommended" set also enables the
    // React Compiler rules (purity, set-state-in-effect, ...), which this codebase
    // doesn't follow yet.
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
];
