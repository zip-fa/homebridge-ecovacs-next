// Ported from ../jabka/prettier.config.mjs (Tailwind plugin and framework overrides dropped)
/** @type {import('prettier').Config} */
export default {
  printWidth: 100,
  tabWidth: 2,
  useTabs: false,
  semi: true,
  singleQuote: true,
  trailingComma: 'all',
  bracketSpacing: true,
  endOfLine: 'lf',

  overrides: [
    {
      files: ['*.ts', '*.cts', '*.mts'],
      options: { printWidth: 80, arrowParens: 'always' },
    },
    {
      files: ['*.js', '*.cjs', '*.mjs'],
      options: { printWidth: 80 },
    },
    {
      files: ['*.html', '*.htm'],
      options: {
        printWidth: 80,
        singleAttributePerLine: true,
        bracketSameLine: false,
        htmlWhitespaceSensitivity: 'css',
      },
    },
    {
      files: '*.css',
      options: { printWidth: 120 },
    },
    {
      files: ['*.json', '*.jsonc'],
      options: { printWidth: 120, trailingComma: 'none' },
    },
    {
      files: ['*.yaml', '*.yml'],
      options: { printWidth: 120 },
    },
    {
      files: ['*.md', '*.markdown'],
      options: { tabWidth: 4, proseWrap: 'always' },
    },
  ],
};
