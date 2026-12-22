// The proto grammar of the t-agent-vscode plugin (plugins/vscode/t-agent-vscode, "VS Code extensions" in docs/design/attention-cli-and-listener.md).
// vscode-textmate and vscode-oniguruma are not dependencies of this project, so the grammar is run by test-support/mini-textmate.js: a small
// interpreter that uses JavaScript regular expressions. That proves the rules, the scopes and the nesting for a sample of every construct,
// but it is not Oniguruma: the grammar is therefore kept to the syntax both engines share, which the structural tests below enforce.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTokenizer, grammarRegexes } = require('../test-support/mini-textmate');

const DIR = path.join(__dirname, '..', 'plugins', 'vscode', 't-agent-vscode');
const readJson = file => JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
const grammar = readJson('syntaxes/proto.tmLanguage.json');
const tokenizer = createTokenizer(grammar);

test('the extension manifest contributes the proto language and grammar', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.name, 't-agent-vscode');
  assert.equal(pkg.publisher, 't-agent');
  assert.match(pkg.engines.vscode, /^\^1\.60/);
  assert.equal(pkg.main, './extension.js', 'the code is the Java feature (vscode-java-extension.test.js)');
  assert.equal(pkg.dependencies, undefined);
  const [language] = pkg.contributes.languages;
  assert.equal(language.id, 'proto');
  assert.deepEqual(language.extensions, ['.proto']);
  assert.ok(language.aliases.length >= 1);
  const [grammarEntry] = pkg.contributes.grammars;
  assert.equal(grammarEntry.language, 'proto');
  assert.equal(grammarEntry.scopeName, 'source.proto');
  assert.equal(grammar.scopeName, 'source.proto');
  for (const relative of [language.configuration, grammarEntry.path]) assert.ok(fs.existsSync(path.join(DIR, relative)), `${relative} exists`);
  for (const file of ['README.md', 'CHANGELOG.md', 'LICENSE.md']) assert.ok(fs.existsSync(path.join(DIR, file)), `${file} exists`);
});

test('the language configuration has comments, brackets and auto-closing pairs', () => {
  const config = readJson('language-configuration.json');
  assert.equal(config.comments.lineComment, '//');
  assert.deepEqual(config.comments.blockComment, ['/*', '*/']);
  for (const pair of [['{', '}'], ['[', ']'], ['(', ')']]) assert.ok(config.brackets.some(item => item[0] === pair[0] && item[1] === pair[1]), pair.join(''));
  const opens = config.autoClosingPairs.map(item => item.open);
  for (const open of ['{', '[', '(', '"', "'", '/*']) assert.ok(opens.includes(open), `auto-closes ${open}`);
});

test('every regular expression of the grammar compiles and stays in the syntax Oniguruma and JavaScript share', () => {
  const all = grammarRegexes(grammar);
  assert.ok(all.length > 40, 'the walk found the rules');
  for (const { where, source } of all) {
    assert.doesNotThrow(() => new RegExp(source), `${where}: ${source}`);
    assert.doesNotMatch(source, /\\[hHGAzZ]|\(\?>|\(\?[imxs-]+[:)]|\(\?<[A-Za-z]|[*+?}][+]|\\p\{/, `${where} uses a construct only one engine knows: ${source}`);
  }
});

test('every include resolves and every scope name is a standard TextMate scope ending in .proto', () => {
  const top = new Set(['comment', 'constant', 'entity', 'keyword', 'meta', 'punctuation', 'storage', 'string', 'support', 'variable']);
  const seen = new Set();
  const walk = node => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (typeof node.include === 'string') {
      if (node.include !== '$self') assert.ok(grammar.repository[node.include.replace(/^#/, '')], `include ${node.include}`);
    }
    if (typeof node.name === 'string' && node !== grammar) {
      assert.match(node.name, /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+\.proto$/, node.name);
      assert.ok(top.has(node.name.split('.')[0]), node.name);
      seen.add(node.name);
    }
    Object.values(node).forEach(walk);
  };
  walk(grammar.patterns);
  walk(grammar.repository);
  for (const prefix of ['keyword.control.', 'storage.type.', 'entity.name.type.', 'support.type.', 'string.quoted.', 'constant.numeric.', 'comment.', 'variable.other.']) {
    assert.ok([...seen].some(name => name.startsWith(prefix)), `a scope under ${prefix}`);
  }
});

const SAMPLE = `// Leading comment with "quotes" and // slashes
syntax = "proto3";
edition = '2023';
package foo.bar.v1;
import public "other/a.proto";
import weak 'b.proto';
option java_package = "com.example // not a comment";
option (my.custom).nested.flag = true;
option (my.agg) = { name: "x" count: 3 inner { list: [1, 2, 3] ok: false }; };
/* block
   comment */
message Outer {
  option deprecated = true;
  reserved 2, 15, 9 to 11, 40 to max;
  reserved "foo", "bar";
  optional string name = 1 [json_name = "n", (ext.opt) = 0x1F, default = 'a\\n\\x41'];
  repeated .foo.bar.Inner items = 2;
  map<string, Inner> by_name = 3;
  map<int32, string> by_id = 4;
  double ratio = 5 [default = -1.5e-3];
  float big = 6 [default = inf];
  int64 oct = 7 [default = 0755];
  oneof choice {
    string a = 8;
    bytes b = 9;
  }
  message Inner { bool flag = 1; }
  enum Kind {
    option allow_alias = true;
    UNKNOWN = 0;
    NEG = -1 [deprecated = true];
  }
  extensions 100 to 199, 300 to max;
  optional group Result = 10 {
    required string url = 11;
  }
  required Foo.Bar legacy = 12;
}
extend Outer {
  optional int32 extra = 100;
}
service Greeter {
  rpc SayHello (HelloRequest) returns (HelloReply);
  rpc Chat (stream Msg) returns (stream Msg) {
    option (google.api.http) = { get: "/v1/hello" };
  }
  rpc Last (Req) returns (Resp);
}
message After { string string = 1; }
`;
const lines = tokenizer.tokenize(SAMPLE);
const source = SAMPLE.split('\n');

// The scopes (without the root scope) of the first token with exactly this text on the line that starts with `lineStart`.
function scopes(lineStart, text, nth = 0) {
  const index = source.findIndex(line => line.trim().startsWith(lineStart));
  assert.notEqual(index, -1, `line ${lineStart}`);
  const found = lines[index].filter(token => token.text.trim() === text);
  assert.ok(found[nth], `token ${JSON.stringify(text)} on ${lineStart}`);
  return found[nth].scopes.slice(1).join(' ');
}
const last = (lineStart, text, nth = 0) => scopes(lineStart, text, nth).split(' ').pop();

test('comments: line and block, and slashes inside strings are not comments', () => {
  assert.match(scopes('// Leading', 'Leading comment with "quotes" and // slashes'), /^comment\.line\.double-slash\.proto$/);
  assert.equal(last('/* block', 'block'), 'comment.block.proto');
  assert.equal(last('comment */', 'comment'), 'comment.block.proto');
  assert.equal(last('option java_package', 'com.example // not a comment'), 'string.quoted.double.proto');
  assert.equal(lines[source.findIndex(line => line.startsWith('option java_package'))].some(token => token.scopes.some(scope => scope.startsWith('comment'))), false);
});

test('syntax, edition, package and import statements', () => {
  assert.equal(last('syntax', 'syntax'), 'keyword.control.syntax.proto');
  assert.equal(last('syntax', 'proto3'), 'string.quoted.double.proto');
  assert.equal(last('edition', 'edition'), 'keyword.control.syntax.proto');
  assert.equal(last('edition', '2023'), 'string.quoted.single.proto');
  assert.equal(last('package', 'package'), 'keyword.control.package.proto');
  assert.equal(last('package', 'foo.bar.v1'), 'entity.name.namespace.proto');
  assert.equal(last('import public', 'import'), 'keyword.control.import.proto');
  assert.equal(last('import public', 'public'), 'storage.modifier.import.proto');
  assert.equal(last('import weak', 'weak'), 'storage.modifier.import.proto');
  assert.equal(last('import weak', 'b.proto'), 'string.quoted.single.proto');
});

test('options: names, extension names in parentheses, values and aggregates', () => {
  assert.equal(last('option java_package', 'option'), 'keyword.control.option.proto');
  assert.equal(last('option java_package', 'java_package'), 'variable.other.property.proto');
  assert.equal(last('option (my.custom)', 'my.custom'), 'variable.other.property.extension.proto');
  assert.equal(last('option (my.custom)', 'nested'), 'variable.other.property.proto');
  assert.equal(last('option (my.custom)', 'flag'), 'variable.other.property.proto');
  assert.equal(last('option (my.custom)', 'true'), 'constant.language.boolean.proto');
  assert.equal(last('option (my.agg)', 'name'), 'variable.other.member.proto');
  assert.equal(last('option (my.agg)', 'x'), 'string.quoted.double.proto');
  assert.equal(last('option (my.agg)', 'count'), 'variable.other.member.proto');
  assert.equal(last('option (my.agg)', '3'), 'constant.numeric.integer.decimal.proto');
  assert.equal(last('option (my.agg)', 'false'), 'constant.language.boolean.proto');
  assert.match(scopes('option (my.agg)', '1'), /meta\.aggregate-list\.proto/);
  assert.equal(last('option (my.agg)', ';', 1), 'punctuation.terminator.statement.proto', 'the option ends after the aggregate');
  assert.equal(last('option allow_alias', 'allow_alias'), 'variable.other.property.proto');
});

test('messages, enums, services, extend, oneof and group', () => {
  assert.equal(last('message Outer', 'message'), 'storage.type.message.proto');
  assert.equal(last('message Outer', 'Outer'), 'entity.name.type.message.proto');
  assert.equal(last('message Inner', 'Inner'), 'entity.name.type.message.proto');
  assert.equal(last('enum Kind', 'enum'), 'storage.type.enum.proto');
  assert.equal(last('enum Kind', 'Kind'), 'entity.name.type.enum.proto');
  assert.equal(last('service Greeter', 'service'), 'storage.type.service.proto');
  assert.equal(last('service Greeter', 'Greeter'), 'entity.name.type.service.proto');
  assert.equal(last('extend Outer', 'extend'), 'storage.type.extend.proto');
  assert.equal(last('extend Outer', 'Outer'), 'entity.name.type.extended.proto');
  assert.equal(last('oneof choice', 'oneof'), 'storage.type.oneof.proto');
  assert.equal(last('oneof choice', 'choice'), 'entity.name.type.oneof.proto');
  assert.equal(last('optional group', 'group'), 'storage.type.group.proto');
  assert.equal(last('optional group', 'Result'), 'entity.name.type.group.proto');
  assert.match(scopes('required string url', 'url'), /meta\.group\.proto.*variable\.other\.field\.proto/);
  assert.match(scopes('string a = 8', 'a'), /meta\.message\.proto meta\.oneof\.proto/);
});

test('fields: labels, scalar types, type names, numbers and options', () => {
  assert.equal(last('optional string name', 'optional'), 'storage.modifier.label.proto');
  assert.equal(last('optional string name', 'string'), 'support.type.primitive.proto');
  assert.equal(last('optional string name', 'name'), 'variable.other.field.proto');
  assert.equal(last('optional string name', '1'), 'constant.numeric.integer.decimal.proto');
  assert.equal(last('optional string name', 'json_name'), 'variable.other.property.proto');
  assert.equal(last('optional string name', '0x1F'), 'constant.numeric.integer.hexadecimal.proto');
  assert.equal(last('optional string name', '\\n'), 'constant.character.escape.proto');
  assert.equal(last('optional string name', '\\x41'), 'constant.character.escape.proto');
  assert.equal(last('optional string name', 'ext.opt'), 'variable.other.property.extension.proto');
  assert.equal(last('repeated .foo.bar.Inner', 'repeated'), 'storage.modifier.label.proto');
  assert.equal(last('repeated .foo.bar.Inner', '.foo.bar.Inner'), 'entity.name.type.proto');
  assert.equal(last('required Foo.Bar', 'required'), 'storage.modifier.label.proto');
  assert.equal(last('required Foo.Bar', 'Foo.Bar'), 'entity.name.type.proto');
  assert.equal(last('double ratio', 'double'), 'support.type.primitive.proto');
  assert.equal(last('double ratio', '-1.5e-3'), 'constant.numeric.float.proto');
  assert.equal(last('float big', 'inf'), 'constant.numeric.float.special.proto');
  assert.equal(last('int64 oct', '0755'), 'constant.numeric.integer.octal.proto');
  assert.equal(last('bytes b', 'bytes'), 'support.type.primitive.proto');
  assert.equal(last('message After', 'string'), 'support.type.primitive.proto');
  assert.equal(last('message After', 'string', 1), 'variable.other.field.proto', 'a field named like a type');
});

test('map fields, reserved and extensions with ranges, and enum values', () => {
  assert.equal(last('map<string', 'map'), 'storage.type.map.proto');
  assert.equal(last('map<string', 'string'), 'support.type.primitive.proto');
  assert.equal(last('map<string', 'Inner'), 'entity.name.type.proto');
  assert.equal(last('map<string', 'by_name'), 'variable.other.field.proto');
  assert.equal(last('map<int32', 'int32'), 'support.type.primitive.proto');
  assert.equal(last('map<int32', 'string'), 'support.type.primitive.proto');
  assert.equal(last('reserved 2', 'reserved'), 'keyword.control.reserved.proto');
  assert.equal(last('reserved 2', 'to'), 'keyword.control.range.proto');
  assert.equal(last('reserved 2', 'max'), 'keyword.control.range.proto');
  assert.equal(last('reserved 2', '15'), 'constant.numeric.integer.decimal.proto');
  assert.equal(last('reserved "foo"', 'foo'), 'string.quoted.double.proto');
  assert.equal(last('extensions 100', 'extensions'), 'keyword.control.reserved.proto');
  assert.equal(last('extensions 100', '199'), 'constant.numeric.integer.decimal.proto');
  assert.equal(last('UNKNOWN', 'UNKNOWN'), 'variable.other.field.proto');
  assert.equal(last('NEG', '-1'), 'constant.numeric.integer.decimal.proto');
  assert.equal(last('NEG', 'deprecated'), 'variable.other.property.proto');
});

test('rpc: names, stream, returns, type names and the body', () => {
  assert.equal(last('rpc SayHello', 'rpc'), 'storage.type.rpc.proto');
  assert.equal(last('rpc SayHello', 'SayHello'), 'entity.name.function.proto');
  assert.equal(last('rpc SayHello', 'HelloRequest'), 'entity.name.type.proto');
  assert.equal(last('rpc SayHello', 'returns'), 'keyword.control.returns.proto');
  assert.equal(last('rpc SayHello', 'HelloReply'), 'entity.name.type.proto');
  assert.equal(last('rpc Chat', 'stream'), 'storage.modifier.stream.proto');
  assert.equal(last('rpc Chat', 'stream', 1), 'storage.modifier.stream.proto');
  assert.equal(last('rpc Chat', 'Msg'), 'entity.name.type.proto');
  assert.match(scopes('option (google.api.http)', 'option'), /meta\.rpc\.proto meta\.rpc-body\.proto/);
  assert.equal(last('option (google.api.http)', 'get'), 'variable.other.member.proto');
  // The rpc with a body ended with its closing brace: the next rpc and the service end are not inside it.
  assert.doesNotMatch(scopes('rpc Last', 'rpc'), /meta\.rpc-body/);
  assert.match(scopes('rpc Last', 'rpc'), /meta\.service\.proto/);
});

test('a block ends where it should: the next message is not inside the previous one', () => {
  const index = source.findIndex(line => line.startsWith('message After'));
  assert.equal(lines[index].find(token => token.text === 'message').scopes.slice(1).join(' '), 'meta.message.proto storage.type.message.proto');
  const end = source.findIndex((line, at) => line === '}' && at > source.findIndex(item => item.startsWith('service Greeter')));
  assert.equal(lines[end][0].scopes.slice(1).join(' '), 'meta.service.proto punctuation.section.block.end.proto');
});
