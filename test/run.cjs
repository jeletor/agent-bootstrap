// agent-bootstrap tests
const { generateKeys, bootstrap, status, verify } = require('../src/index.cjs');
const fs = require('fs');
const path = require('path');
const os = require('os');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    failed++;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    failed++;
  }
}

// ─── Key Generation ─────────────────────────────────────────────

console.log('\n🔑 Key Generation');

test('generates valid keys', () => {
  const keys = generateKeys();
  assert(keys.pubkey && keys.pubkey.length === 64, 'pubkey should be 64 hex chars');
  assert(keys.secretKeyHex && keys.secretKeyHex.length === 64, 'secretKeyHex should be 64 hex chars');
  assert(keys.npub.startsWith('npub1'), 'npub should start with npub1');
  assert(keys.nsec.startsWith('nsec1'), 'nsec should start with nsec1');
  assert(keys.secretKey instanceof Uint8Array, 'secretKey should be Uint8Array');
  assert(keys.secretKey.length === 32, 'secretKey should be 32 bytes');
});

test('generates unique keys each time', () => {
  const k1 = generateKeys();
  const k2 = generateKeys();
  assert(k1.pubkey !== k2.pubkey, 'pubkeys should differ');
  assert(k1.secretKeyHex !== k2.secretKeyHex, 'secret keys should differ');
});

// ─── Bootstrap (local, skip publish) ────────────────────────────

console.log('\n🚀 Bootstrap (local)');

const tmpDir = path.join(os.tmpdir(), 'agent-bootstrap-test-' + Date.now());

asyncTest('bootstrap creates identity files', async () => {
  const result = await bootstrap({
    name: 'Test Agent',
    about: 'A test agent',
    dir: tmpDir,
    relays: [],
    skipPublish: true,
  });

  assert(result.identity, 'should have identity');
  assert(result.identity.npub.startsWith('npub1'), 'should have valid npub');
  assert(result.identity.pubkeyHex.length === 64, 'should have valid pubkey');
  assert(fs.existsSync(path.join(tmpDir, 'nostr-keys.json')), 'keys file should exist');
  assert(fs.existsSync(path.join(tmpDir, 'bootstrap-manifest.json')), 'manifest should exist');
}).then(() => {

  return asyncTest('keys file has correct permissions', async () => {
    const keysFile = path.join(tmpDir, 'nostr-keys.json');
    const stat = fs.statSync(keysFile);
    const mode = (stat.mode & 0o777).toString(8);
    assert(mode === '600', `permissions should be 600, got ${mode}`);
  });

}).then(() => {

  return asyncTest('keys file contains valid data', async () => {
    const keysFile = path.join(tmpDir, 'nostr-keys.json');
    const keys = JSON.parse(fs.readFileSync(keysFile, 'utf-8'));
    assert(keys.publicKeyHex.length === 64, 'should have pubkey');
    assert(keys.secretKeyHex.length === 64, 'should have secret key');
    assert(keys.npub.startsWith('npub1'), 'should have npub');
    assert(keys.nsec.startsWith('nsec1'), 'should have nsec');
    assert(keys.createdAt, 'should have timestamp');
  });

}).then(() => {

  return asyncTest('manifest records bootstrap result', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(tmpDir, 'bootstrap-manifest.json'), 'utf-8'));
    assert(manifest.identity, 'manifest should have identity');
    assert(manifest.trust, 'manifest should have trust config');
    assert(manifest.trust.protocol === 'ai.wot', 'trust protocol should be ai.wot');
    assert(!manifest.profile, 'profile should not be set (skipPublish)');
    assert(!manifest.dvm, 'dvm should not be set');
  });

}).then(() => {

  // ─── Bootstrap with wallet ────────────────────────────────────

  console.log('\n⚡ Wallet Config');
  const tmpDir2 = path.join(os.tmpdir(), 'agent-bootstrap-test2-' + Date.now());

  return asyncTest('bootstrap with NWC saves wallet config', async () => {
    const result = await bootstrap({
      name: 'Wallet Agent',
      dir: tmpDir2,
      relays: [],
      skipPublish: true,
      nwcUrl: 'nostr+walletconnect://test-relay?secret=abc123',
    });

    assert(result.wallet, 'should have wallet');
    const configFile = path.join(tmpDir2, 'wallet-config.json');
    assert(fs.existsSync(configFile), 'wallet config should exist');
    const wc = JSON.parse(fs.readFileSync(configFile, 'utf-8'));
    assert(wc.nwcUrl === 'nostr+walletconnect://test-relay?secret=abc123', 'should save NWC URL');

    // Permissions
    const stat = fs.statSync(configFile);
    const mode = (stat.mode & 0o777).toString(8);
    assert(mode === '600', `wallet config permissions should be 600, got ${mode}`);
  });

}).then(() => {

  // ─── Status ───────────────────────────────────────────────────

  console.log('\n📊 Status');

  return asyncTest('status reads existing bootstrap', async () => {
    const s = await status(tmpDir);
    assert(s.identity, 'should find identity');
    assert(s.identity.npub.startsWith('npub1'), 'should have valid npub');
  });

}).then(() => {

  return asyncTest('status on empty dir returns no identity', async () => {
    const emptyDir = path.join(os.tmpdir(), 'agent-bootstrap-empty-' + Date.now());
    fs.mkdirSync(emptyDir, { recursive: true });
    const s = await status(emptyDir);
    assert(!s.identity, 'should not find identity');
  });

}).then(() => {

  // ─── Verify (local only) ─────────────────────────────────────

  console.log('\n✓ Verify');

  return asyncTest('verify checks identity and permissions', async () => {
    const v = await verify(tmpDir);
    assert(v.checks.length >= 2, 'should have at least 2 checks');
    const identityCheck = v.checks.find(c => c.name === 'Identity');
    assert(identityCheck && identityCheck.ok, 'identity check should pass');
    const securityCheck = v.checks.find(c => c.name === 'Key Security');
    assert(securityCheck && securityCheck.ok, 'security check should pass');
  });

}).then(() => {

  // ─── Cleanup & Summary ───────────────────────────────────────

  console.log(`\n${'─'.repeat(40)}`);
  console.log(`  ${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed > 0) process.exit(1);

  // Cleanup
  try {
    fs.rmSync(tmpDir, { recursive: true });
  } catch (e) {}

}).catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
