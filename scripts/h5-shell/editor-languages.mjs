// The CodeMirror language of a file, by the page's one table (file-kinds.mjs `editorLanguageOf`), each loaded the first time a file of it opens
// (every `editor-lang-*.mjs` is a chunk of its own; test/page-bundles.test.js names them).
const javascript = () => import('./editor-lang-javascript.mjs');
const legacy = () => import('./editor-lang-legacy.mjs');
const cpp = () => import('./editor-lang-cpp.mjs');
const css = () => import('./editor-lang-css.mjs');

const LOADERS = {
  javascript: () => javascript().then(m => m.javascript({})),
  jsx: () => javascript().then(m => m.javascript({ jsx: true })),
  typescript: () => javascript().then(m => m.javascript({ typescript: true })),
  tsx: () => javascript().then(m => m.javascript({ typescript: true, jsx: true })),
  json: () => import('./editor-lang-json.mjs').then(m => m.json()),
  xml: () => import('./editor-lang-xml.mjs').then(m => m.xml()),
  html: () => import('./editor-lang-html.mjs').then(m => m.html()),
  css: () => css().then(m => m.css()),
  scss: () => css().then(m => m.css()),
  less: () => css().then(m => m.css()),
  markdown: () => import('./editor-lang-markdown.mjs').then(m => m.markdown()),
  python: () => import('./editor-lang-python.mjs').then(m => m.python()),
  java: () => import('./editor-lang-java.mjs').then(m => m.java()),
  go: () => import('./editor-lang-go.mjs').then(m => m.go()),
  rust: () => import('./editor-lang-rust.mjs').then(m => m.rust()),
  c: () => cpp().then(m => m.cpp()),
  cpp: () => cpp().then(m => m.cpp()),
  objectivec: () => cpp().then(m => m.cpp()),
  php: () => import('./editor-lang-php.mjs').then(m => m.php()),
  sql: () => import('./editor-lang-sql.mjs').then(m => m.sql()),
  yaml: () => import('./editor-lang-yaml.mjs').then(m => m.yaml()),
  bash: () => legacy().then(m => m.stream('shell')),
  dockerfile: () => legacy().then(m => m.stream('dockerfile')),
  toml: () => legacy().then(m => m.stream('toml')),
  ini: () => legacy().then(m => m.stream('properties')),
  properties: () => legacy().then(m => m.stream('properties')),
  kotlin: () => legacy().then(m => m.stream('kotlin')),
  csharp: () => legacy().then(m => m.stream('csharp')),
  swift: () => legacy().then(m => m.stream('swift')),
  ruby: () => legacy().then(m => m.stream('ruby')),
  lua: () => legacy().then(m => m.stream('lua')),
  protobuf: () => legacy().then(m => m.stream('protobuf')),
  nginx: () => legacy().then(m => m.stream('nginx')),
  diff: () => legacy().then(m => m.stream('diff')),
  perl: () => legacy().then(m => m.stream('perl')),
  r: () => legacy().then(m => m.stream('r')),
};
// The label of the status bar.
export const LANGUAGE_LABELS = {
  javascript: 'JavaScript', jsx: 'JavaScript JSX', typescript: 'TypeScript', tsx: 'TypeScript JSX', json: 'JSON', xml: 'XML', html: 'HTML', css: 'CSS', scss: 'SCSS', less: 'Less',
  markdown: 'Markdown', python: 'Python', java: 'Java', go: 'Go', rust: 'Rust', c: 'C', cpp: 'C++', objectivec: 'Objective-C', php: 'PHP', sql: 'SQL', yaml: 'YAML', bash: 'Shell',
  dockerfile: 'Dockerfile', toml: 'TOML', ini: 'INI', properties: 'Properties', kotlin: 'Kotlin', csharp: 'C#', swift: 'Swift', ruby: 'Ruby', lua: 'Lua', protobuf: 'Protocol Buffers',
  nginx: 'nginx', diff: 'Diff', perl: 'Perl', r: 'R', makefile: 'Makefile',
};
export const hasLanguage = id => Boolean(LOADERS[id]);
// The extension of a language id, or null (plain text, or the chunk did not load).
export async function loadLanguage(id) {
  if (!LOADERS[id]) return null;
  try { return await LOADERS[id](); } catch { return null; }
}
