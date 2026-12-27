import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'src/gen'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    // Such as the API's sql fields, which query replaced.
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-deprecated': [
        'error',
        {
          // Older than the rule, and not the API's.
          allow: [
            { from: 'package', package: 'react', name: 'FormEvent' },
          ],
        },
      ],
    },
  },
  {
    // Callout gives each kind its color and icon: see docs/design-system/callouts.md.
    ignores: ['src/components/Callout.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [{ name: '@mantine/core', importNames: ['Alert'], message: 'Use Callout from src/components/Callout instead.' }] },
      ],
    },
  },
);
