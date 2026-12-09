/**
 * Shared Monaco editor configuration -- language map and helpers.
 */

export const LANGUAGE_MAP: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  // NOT 'typescriptreact'/'javascriptreact': those are VSCode language ids our
  // Monaco build does not register, so .tsx/.jsx fell back to plaintext.
  // Monaco's own 'typescript'/'javascript' modes parse JSX fine.
  tsx: 'typescript',
  jsx: 'javascript',
  py: 'python',
  json: 'json',
  jsonl: 'json',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  xml: 'xml',
  svg: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  sql: 'sql',
  sh: 'shell',
  bash: 'shell',
  bat: 'bat',
  ps1: 'powershell',
  java: 'java',
  c: 'c',
  cpp: 'cpp',
  h: 'c',
  hpp: 'cpp',
  go: 'go',
  rs: 'rust',
  rb: 'ruby',
  php: 'php',
  vue: 'html',
  toml: 'ini',
  ini: 'ini',
  log: 'plaintext',
  txt: 'plaintext',
  csv: 'plaintext',
  env: 'plaintext',
  gitignore: 'plaintext',
};

export function getLanguageForFile(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || 'txt';
  return LANGUAGE_MAP[ext] || 'plaintext';
}
