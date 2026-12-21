#!/usr/bin/env node
// The local code-signing certificate of T-Agent Browser: a free, self-signed certificate that is made once on the person's Mac, kept in the
// login keychain and used by scripts/build-browser-app.js for every build, so the signature of the app (and with it the Keychain items and the
// permissions macOS ties to it) stays the same across updates. Without it the build signs ad hoc. See "Packaging status (item 1.7)" in
// docs/design/browser-app.md.
//
//   node scripts/browser-app-cert.js --status             say whether the certificate exists (default; changes nothing)
//   node scripts/browser-app-cert.js --create --dry-run   print the commands that --create would run (changes nothing)
//   node scripts/browser-app-cert.js --create             make it: this changes the login keychain and macOS asks for the login password once
//
// --create does: openssl (the system LibreSSL) makes a key and a self-signed certificate valid for 10 years with the code-signing usage; the
// pair is imported into ~/Library/Keychains/login.keychain-db with codesign allowed to use the key; the certificate is trusted for code signing
// for this user only (`security add-trusted-cert -p codeSign`, the part that asks for the password). Temporary files are removed at the end.
// The first build that signs with it may ask once for access to the key: choose "Always Allow".
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const IDENTITY_NAME = 'T-Agent Browser Local Signing';
const OPENSSL = '/usr/bin/openssl';
const TOOL_TIMEOUT_MS = 2 * 60 * 1000;

class CertError extends Error {}

function createRunner(env) {
  return (file, args, options = {}) => new Promise(resolve => {
    try {
      childProcess.execFile(file, args, { maxBuffer: 4 * 1024 * 1024, env, timeout: TOOL_TIMEOUT_MS, ...options }, (error, stdout, stderr) => resolve({
        error, code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''),
      }));
    } catch (error) { resolve({ error, code: null, stdout: '', stderr: '' }); }
  });
}

// The valid code-signing identity called `name` in the keychains: { name, hash } or null. `run` is createRunner's kind of function.
async function findIdentity(run, name = IDENTITY_NAME) {
  const result = await run('security', ['find-identity', '-v', '-p', 'codesigning']);
  if (result.error) return null;
  for (const line of result.stdout.split('\n')) {
    const match = line.match(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]*)"/);
    if (match && match[2] === name) return { name, hash: match[1] };
  }
  return null;
}

// The OpenSSL configuration of the certificate: a self-signed leaf with the code-signing usage.
function opensslConfig(name = IDENTITY_NAME) {
  return [
    '[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no',
    '[dn]', `CN = ${name}`,
    '[ext]', 'basicConstraints = critical,CA:false', 'keyUsage = critical,digitalSignature', 'extendedKeyUsage = critical,codeSigning', '',
  ].join('\n');
}

// The commands of --create, as [file, args] pairs, for a given temporary folder, keychain and p12 password (also what --dry-run prints).
function createPlan({ work, keychain, password, name = IDENTITY_NAME }) {
  const key = path.join(work, 'key.pem');
  const cert = path.join(work, 'cert.pem');
  const p12 = path.join(work, 'identity.p12');
  return [
    [OPENSSL, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-config', path.join(work, 'openssl.cnf'), '-keyout', key, '-out', cert]],
    [OPENSSL, ['pkcs12', '-export', '-inkey', key, '-in', cert, '-name', name, '-out', p12, '-passout', `pass:${password}`]],
    ['security', ['import', p12, '-k', keychain, '-P', password, '-T', '/usr/bin/codesign']],
    ['security', ['add-trusted-cert', '-r', 'trustRoot', '-p', 'codeSign', '-k', keychain, cert]],
  ];
}

async function createIdentity({
  env = process.env, platform = process.platform, home = os.homedir(), tmpDir = os.tmpdir(), dryRun = false, run = createRunner(env),
  log = message => console.log(message),
} = {}) {
  if (platform !== 'darwin') throw new CertError('The signing certificate can only be made on macOS');
  const existing = await findIdentity(run);
  if (existing) { log(`The certificate "${IDENTITY_NAME}" exists already (${existing.hash}); nothing to do.`); return { created: false, hash: existing.hash }; }
  const keychain = path.join(home, 'Library', 'Keychains', 'login.keychain-db');
  const work = fs.mkdtempSync(path.join(tmpDir, 'ta-browser-cert-'));
  try {
    const password = crypto.randomBytes(12).toString('hex');
    const plan = createPlan({ work, keychain, password });
    if (dryRun) {
      log('Dry run: these commands would run (nothing is changed):');
      for (const [file, args] of plan) log(`  ${[file, ...args.map(arg => (arg.startsWith('pass:') ? 'pass:<random>' : arg === password ? '<random>' : arg))].join(' ')}`);
      return { created: false, plan: plan.map(([file, args]) => [file, ...args]) };
    }
    fs.writeFileSync(path.join(work, 'openssl.cnf'), opensslConfig());
    for (const [file, args] of plan) {
      const result = await run(file, args, file === 'security' ? { timeout: 10 * 60 * 1000 } : {});
      if (result.error) {
        const detail = result.error.killed ? 'timed out' : (result.stderr.trim().split('\n').pop() || result.error.message);
        throw new CertError(`${path.basename(file)} ${args[0]} failed: ${detail}`);
      }
    }
    const made = await findIdentity(run);
    if (!made) throw new CertError(`The certificate was imported but is not listed as a valid code-signing identity (security find-identity -v -p codesigning). Open Keychain Access, find "${IDENTITY_NAME}" and set "Code Signing" to "Always Trust".`);
    log(`Created the certificate "${IDENTITY_NAME}" (${made.hash}) in the login keychain. scripts/build-browser-app.js uses it from now on.`);
    log('The first build that signs with it may ask for access to the key: choose "Always Allow".');
    return { created: true, hash: made.hash };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function main(argv = process.argv.slice(2), { env = process.env, log = message => console.log(message), error = message => console.error(message), run, platform = process.platform } = {}) {
  try {
    const known = new Set(['--status', '--create', '--dry-run', '--help', '-h']);
    const unknown = argv.find(arg => !known.has(arg));
    if (unknown) throw new CertError(`Unknown option "${unknown}" (see --help)`);
    if (argv.includes('--help') || argv.includes('-h')) {
      log('Usage: node scripts/browser-app-cert.js [--status | --create [--dry-run]]');
      return 0;
    }
    const runner = run || createRunner(env);
    if (argv.includes('--create')) { await createIdentity({ env, platform, dryRun: argv.includes('--dry-run'), run: runner, log }); return 0; }
    const found = await findIdentity(runner);
    log(found ? `The certificate "${IDENTITY_NAME}" exists (${found.hash}); builds are signed with it.` : `No certificate "${IDENTITY_NAME}": builds are signed ad hoc. Make it once with: node scripts/browser-app-cert.js --create`);
    return 0;
  } catch (failure) {
    error(failure instanceof CertError ? failure.message : (failure && failure.stack) || String(failure));
    return 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = { IDENTITY_NAME, CertError, findIdentity, createIdentity, createPlan, opensslConfig, createRunner, main };
