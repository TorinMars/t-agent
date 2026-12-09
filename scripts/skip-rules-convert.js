#!/usr/bin/env node
'use strict';
// Converts a LiTiaotiao custom rule file into the rule format of T-Agent's Android app ("Converter" in docs/design/android-skip-ads.md). The same converter as the
// import of the page (lib/skip-rules-litiaotiao.js); nothing is stored and nothing is sent anywhere except the one request for an address.
const fs = require('node:fs');
const importer = require('../lib/skip-rules-import');
const rules = require('../lib/skip-rules');
const { safeFetch, SafeFetchError } = require('../lib/safe-fetch');

const HELP = `Usage: node scripts/skip-rules-convert.js <input.json | https://address> [-o out.json] [--summary]

Converts a LiTiaotiao custom rule file into the rule format of T-Agent's Android app (format "t-agent-skip-rules").
  <input>      a file on this computer (read offline), or an https address (fetched with the same guard as the import in the page: public
               addresses only, at most 1 MB, 15 seconds)
  -o <file>    write the converted rules to this file (default: standard output)
  --summary    print the full summary as JSON on standard error (default: a few lines)
  -h, --help   show this text

The converted rules go to standard output (or -o); the summary goes to standard error.
Exit codes: 0 converted (also when some rules were skipped), 1 usage error, unreadable file or input that is not a LiTiaotiao file, 4 the address could not be fetched.`;

function parseArguments(argv) {
  const options = { input: null, output: null, summary: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '-h' || argument === '--help') options.help = true;
    else if (argument === '--summary') options.summary = true;
    else if (argument === '-o') { options.output = argv[index + 1]; index += 1; if (!options.output) return { error: 'Missing file name after -o' }; }
    else if (argument.startsWith('-') && argument !== '-') return { error: `Unknown option: ${argument}` };
    else if (options.input === null) options.input = argument;
    else return { error: 'Only one input is accepted' };
  }
  return options;
}

const shortSummary = summary => [
  `Apps: ${summary.apps}`,
  `Rules converted: ${summary.rules_converted}`,
  `Rules skipped: ${summary.skipped_total}`,
  `Entries repaired (trailing commas): ${summary.repaired}`,
  `Apps skipped: ${summary.apps_skipped.length}`,
  `Flags ignored: ${Object.entries(summary.ignored_flags).map(([name, amount]) => `${name} x${amount}`).join(', ') || 'none'}`,
].join('\n');

async function main(argv, { stdout = process.stdout, stderr = process.stderr, fetchText = safeFetch } = {}) {
  const options = parseArguments(argv);
  if (options.error) { stderr.write(`${options.error}\n\n${HELP}\n`); return 1; }
  if (options.help) { stdout.write(`${HELP}\n`); return 0; }
  if (!options.input) { stderr.write(`${HELP}\n`); return 1; }
  let body;
  const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(options.input);
  if (isUrl) {
    try { body = (await fetchText(options.input, { maxBytes: rules.LIMITS.fileBytes + 1024 })).body; } catch (error) {
      stderr.write(`Could not fetch the address: ${error instanceof SafeFetchError ? error.message : 'the request failed'} (${error.code || 'FETCH_FAILED'})\n`);
      return 4;
    }
  } else {
    try { body = fs.readFileSync(options.input, 'utf8'); } catch (error) { stderr.write(`Could not read ${options.input}: ${error.code || error.message}\n`); return 1; }
  }
  const done = importer.convertRuleText(body, { fallbackName: importer.nameFrom(options.input) });
  if (!done.ok) {
    stderr.write(`${done.errors.map(rules.errorMessage).join('\n')}\n`);
    return 1;
  }
  const text = `${JSON.stringify(done.file, null, 2)}\n`;
  if (options.output) {
    try { fs.writeFileSync(options.output, text); } catch (error) { stderr.write(`Could not write ${options.output}: ${error.code || error.message}\n`); return 1; }
  } else {
    stdout.write(text);
  }
  stderr.write(options.summary ? `${JSON.stringify(done.summary, null, 2)}\n` : `${shortSummary(done.summary)}\n`);
  return 0;
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });

module.exports = { main, parseArguments, HELP };
