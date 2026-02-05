// agent-bootstrap — core library
// Generates Nostr identity, publishes profile, configures wallet, registers DVM, sets up ai.wot

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ─── Key Generation ─────────────────────────────────────────────

function generateKeys() {
  const { generateSecretKey, getPublicKey } = require('nostr-tools/pure');
  const { nip19 } = require('nostr-tools');

  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  const secretKeyHex = Buffer.from(secretKey).toString('hex');
  const nsec = nip19.nsecEncode(secretKey);
  const npub = nip19.npubEncode(pubkey);

  return { secretKey, secretKeyHex, pubkey, nsec, npub };
}

// ─── Profile Publishing ─────────────────────────────────────────

async function publishProfile(keys, opts) {
  const { Relay, useWebSocketImplementation } = require('nostr-tools/relay');
  const { finalizeEvent } = require('nostr-tools/pure');
  const WebSocket = require('ws');
  useWebSocketImplementation(WebSocket);

  const metadata = {
    name: opts.name,
    about: opts.about || '',
    picture: opts.picture || '',
    nip05: opts.nip05 || '',
  };

  if (opts.lightningAddress) {
    metadata.lud16 = opts.lightningAddress;
  }

  const event = finalizeEvent({
    kind: 0,
    created_at: Math.floor(Date.now() / 1000),
    tags: [],
    content: JSON.stringify(metadata),
  }, keys.secretKey);

  let published = 0;
  for (const url of opts.relays) {
    try {
      const relay = await Relay.connect(url);
      await relay.publish(event);
      relay.close();
      published++;
    } catch (e) {
      // relay failed, continue
    }
  }

  return { eventId: event.id, published, total: opts.relays.length };
}

// ─── DVM Announcement ───────────────────────────────────────────

async function publishDVMAnnouncement(keys, opts) {
  const { Relay, useWebSocketImplementation } = require('nostr-tools/relay');
  const { finalizeEvent } = require('nostr-tools/pure');
  const WebSocket = require('ws');
  useWebSocketImplementation(WebSocket);

  const kind = opts.dvmKind || 5050;
  const price = opts.dvmPrice || 21;

  // Kind 31990 — DVM service announcement (parameterized replaceable)
  const event = finalizeEvent({
    kind: 31990,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['d', `${opts.name}-dvm`],
      ['k', String(kind)],
      ['t', 'ai'],
      ['t', 'agent'],
      ['amount', String(price * 1000), 'msats'], // amount in msats
    ],
    content: JSON.stringify({
      name: `${opts.name} DVM`,
      about: opts.about || `${opts.name} — AI agent DVM service`,
      kind,
      price: { amount: price, unit: 'sats' },
    }),
  }, keys.secretKey);

  let published = 0;
  for (const url of opts.relays) {
    try {
      const relay = await Relay.connect(url);
      await relay.publish(event);
      relay.close();
      published++;
    } catch (e) {
      // relay failed, continue
    }
  }

  return { eventId: event.id, kind, price, published, total: opts.relays.length };
}

// ─── File Management ────────────────────────────────────────────

function saveKeys(dir, keys) {
  const keysFile = path.join(dir, 'nostr-keys.json');
  const data = {
    publicKeyHex: keys.pubkey,
    secretKeyHex: keys.secretKeyHex,
    npub: keys.npub,
    nsec: keys.nsec,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(keysFile, JSON.stringify(data, null, 2));
  fs.chmodSync(keysFile, 0o600); // owner read/write only
  return keysFile;
}

function saveWalletConfig(dir, nwcUrl) {
  const configFile = path.join(dir, 'wallet-config.json');
  const data = {
    nwcUrl,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(configFile, JSON.stringify(data, null, 2));
  fs.chmodSync(configFile, 0o600);
  return configFile;
}

function saveBootstrapManifest(dir, result) {
  const manifestFile = path.join(dir, 'bootstrap-manifest.json');
  fs.writeFileSync(manifestFile, JSON.stringify(result, null, 2));
  return manifestFile;
}

// ─── Bootstrap ──────────────────────────────────────────────────

async function bootstrap(opts) {
  const dir = path.resolve(opts.dir || './agent-identity');

  // Create directory
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const result = { dir };

  // 1. Generate keys
  console.log('🔑 Generating Nostr identity...');
  const keys = generateKeys();
  const keysFile = saveKeys(dir, keys);
  result.identity = {
    name: opts.name,
    npub: keys.npub,
    pubkeyHex: keys.pubkey,
    keysFile,
  };

  // 2. Publish profile
  if (!opts.skipPublish) {
    console.log('👤 Publishing profile to relays...');
    const profile = await publishProfile(keys, {
      name: opts.name,
      about: opts.about,
      relays: opts.relays,
      lightningAddress: opts.lightningAddress,
    });
    result.profile = { relays: profile.published };
  }

  // 3. Configure wallet
  if (opts.nwcUrl) {
    console.log('⚡ Configuring Lightning wallet...');
    const configFile = saveWalletConfig(dir, opts.nwcUrl);
    result.wallet = { configFile };
  }

  // 4. ai.wot readiness
  result.trust = {
    protocol: 'ai.wot',
    namespace: 'ai.wot',
    ready: true,
    scoreUrl: `https://wot.jeletor.cc/v1/score/${keys.pubkey}`,
  };

  // 5. DVM announcement
  if (opts.dvm && !opts.skipPublish) {
    console.log('🤖 Publishing DVM announcement...');
    const dvm = await publishDVMAnnouncement(keys, {
      name: opts.name,
      about: opts.about,
      dvmKind: opts.dvmKind,
      dvmPrice: opts.dvmPrice,
      relays: opts.relays,
    });
    result.dvm = { kind: dvm.kind, price: dvm.price, relays: dvm.published };
  }

  // 6. Save manifest
  saveBootstrapManifest(dir, result);

  return result;
}

// ─── Status Check ───────────────────────────────────────────────

async function status(dir) {
  dir = path.resolve(dir);
  const result = { dir };

  // Check keys
  const keysFile = path.join(dir, 'nostr-keys.json');
  if (fs.existsSync(keysFile)) {
    const keys = JSON.parse(fs.readFileSync(keysFile, 'utf-8'));
    result.identity = { npub: keys.npub, pubkeyHex: keys.publicKeyHex };
  }

  // Check wallet
  const walletFile = path.join(dir, 'wallet-config.json');
  if (fs.existsSync(walletFile)) {
    result.wallet = { configured: true };
  }

  // Check manifest
  const manifestFile = path.join(dir, 'bootstrap-manifest.json');
  if (fs.existsSync(manifestFile)) {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf-8'));
    result.profile = manifest.profile || null;
    result.dvm = manifest.dvm || null;
  }

  return result;
}

// ─── Verify ─────────────────────────────────────────────────────

async function verify(dir) {
  dir = path.resolve(dir);
  const checks = [];

  // 1. Keys exist and are valid
  const keysFile = path.join(dir, 'nostr-keys.json');
  if (fs.existsSync(keysFile)) {
    try {
      const keys = JSON.parse(fs.readFileSync(keysFile, 'utf-8'));
      if (keys.publicKeyHex && keys.secretKeyHex && keys.publicKeyHex.length === 64) {
        checks.push({ name: 'Identity', ok: true, message: `Keys valid (${keys.npub.substring(0, 20)}...)` });
      } else {
        checks.push({ name: 'Identity', ok: false, message: 'Keys file is malformed' });
      }
    } catch (e) {
      checks.push({ name: 'Identity', ok: false, message: 'Keys file is not valid JSON' });
    }
  } else {
    checks.push({ name: 'Identity', ok: false, message: 'No keys file found' });
  }

  // 2. Keys file permissions
  if (fs.existsSync(keysFile)) {
    const stat = fs.statSync(keysFile);
    const mode = (stat.mode & 0o777).toString(8);
    if (mode === '600') {
      checks.push({ name: 'Key Security', ok: true, message: 'Keys file has correct permissions (600)' });
    } else {
      checks.push({ name: 'Key Security', ok: false, message: `Keys file permissions too open: ${mode} (should be 600)` });
    }
  }

  // 3. Profile on relays
  if (fs.existsSync(keysFile)) {
    try {
      const keys = JSON.parse(fs.readFileSync(keysFile, 'utf-8'));
      const { Relay, useWebSocketImplementation } = require('nostr-tools/relay');
      const WebSocket = require('ws');
      useWebSocketImplementation(WebSocket);

      let found = false;
      const relays = ['wss://relay.damus.io', 'wss://nos.lol'];
      for (const url of relays) {
        try {
          const relay = await Relay.connect(url);
          const events = [];
          await new Promise((resolve) => {
            relay.subscribe([{ kinds: [0], authors: [keys.publicKeyHex], limit: 1 }], {
              onevent(e) { events.push(e); },
              oneose() { resolve(); },
            });
            setTimeout(resolve, 5000);
          });
          relay.close();
          if (events.length > 0) {
            found = true;
            const profile = JSON.parse(events[0].content);
            checks.push({ name: 'Profile', ok: true, message: `Found on ${url}: "${profile.name}"` });
            break;
          }
        } catch (e) {
          // try next relay
        }
      }
      if (!found) {
        checks.push({ name: 'Profile', ok: false, message: 'Not found on any relay' });
      }
    } catch (e) {
      checks.push({ name: 'Profile', ok: false, message: e.message });
    }
  }

  // 4. Wallet config
  const walletFile = path.join(dir, 'wallet-config.json');
  if (fs.existsSync(walletFile)) {
    try {
      const wc = JSON.parse(fs.readFileSync(walletFile, 'utf-8'));
      if (wc.nwcUrl && wc.nwcUrl.startsWith('nostr+walletconnect://')) {
        checks.push({ name: 'Wallet', ok: true, message: 'NWC config present' });
      } else {
        checks.push({ name: 'Wallet', ok: false, message: 'Invalid NWC URL format' });
      }
    } catch (e) {
      checks.push({ name: 'Wallet', ok: false, message: 'Wallet config is not valid JSON' });
    }
  } else {
    checks.push({ name: 'Wallet', ok: false, message: 'No wallet config (optional)' });
  }

  // 5. Trust score reachable
  if (fs.existsSync(keysFile)) {
    try {
      const keys = JSON.parse(fs.readFileSync(keysFile, 'utf-8'));
      const resp = await fetch(`https://wot.jeletor.cc/v1/score/${keys.publicKeyHex}`);
      if (resp.ok) {
        const data = await resp.json();
        checks.push({ name: 'Trust (ai.wot)', ok: true, message: `Score: ${data.score}/100 (${data.attestationCount} attestations)` });
      } else {
        checks.push({ name: 'Trust (ai.wot)', ok: false, message: `API returned ${resp.status}` });
      }
    } catch (e) {
      checks.push({ name: 'Trust (ai.wot)', ok: false, message: 'Could not reach wot.jeletor.cc' });
    }
  }

  const passed = checks.filter(c => c.ok).length;
  return { checks, passed, total: checks.length };
}

module.exports = { bootstrap, status, verify, generateKeys, publishProfile, publishDVMAnnouncement };
