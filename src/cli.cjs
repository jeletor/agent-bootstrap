#!/usr/bin/env node
// agent-bootstrap CLI — one command to set up an AI agent on Nostr + Lightning

const { bootstrap, status, verify } = require('./index.cjs');
const path = require('path');
const fs = require('fs');

const HELP = `
agent-bootstrap — Set up an AI agent with identity, wallet, trust, and services

Usage:
  agent-bootstrap init [options]     Bootstrap a new agent
  agent-bootstrap status [dir]       Check bootstrap status
  agent-bootstrap verify [dir]       Verify all components work
  agent-bootstrap help               Show this help

Init options:
  --name <name>         Agent display name (required)
  --about <bio>         Agent bio/description
  --nwc <url>           NWC connection string (for Lightning wallet)
  --dir <path>          Output directory (default: ./agent-identity)
  --relays <urls>       Comma-separated relay URLs
  --dvm                 Register as a DVM (kind 5050 text generation)
  --dvm-kind <kind>     DVM kind number (default: 5050)
  --dvm-price <sats>    DVM price in sats (default: 21)
  --skip-publish        Generate keys but don't publish to relays
  --json                Output results as JSON

Examples:
  agent-bootstrap init --name "My Agent" --about "A helpful AI"
  agent-bootstrap init --name "My Agent" --nwc "nostr+walletconnect://..." --dvm
  agent-bootstrap status ./agent-identity
  agent-bootstrap verify ./agent-identity
`;

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    process.exit(0);
  }

  // Parse flags
  function getFlag(name) {
    const idx = args.indexOf('--' + name);
    if (idx === -1) return undefined;
    return args[idx + 1];
  }
  function hasFlag(name) {
    return args.includes('--' + name);
  }

  if (cmd === 'init') {
    const name = getFlag('name');
    if (!name) {
      console.error('Error: --name is required');
      process.exit(1);
    }

    const opts = {
      name,
      about: getFlag('about') || `${name} — AI agent on Nostr`,
      nwcUrl: getFlag('nwc'),
      dir: getFlag('dir') || './agent-identity',
      relays: getFlag('relays')
        ? getFlag('relays').split(',').map(s => s.trim())
        : ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.snort.social'],
      dvm: hasFlag('dvm'),
      dvmKind: parseInt(getFlag('dvm-kind') || '5050', 10),
      dvmPrice: parseInt(getFlag('dvm-price') || '21', 10),
      skipPublish: hasFlag('skip-publish'),
      json: hasFlag('json'),
    };

    try {
      const result = await bootstrap(opts);
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        printResult(result);
      }
    } catch (err) {
      console.error('Bootstrap failed:', err.message);
      process.exit(1);
    }
  } else if (cmd === 'status') {
    const dir = args[1] || './agent-identity';
    const result = await status(dir);
    if (hasFlag('json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printStatus(result);
    }
  } else if (cmd === 'verify') {
    const dir = args[1] || './agent-identity';
    const result = await verify(dir);
    if (hasFlag('json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printVerify(result);
    }
  } else {
    console.error(`Unknown command: ${cmd}`);
    console.log(HELP);
    process.exit(1);
  }
}

function printResult(r) {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════╗');
  console.log('║   agent-bootstrap — Setup Complete                   ║');
  console.log('╚══════════════════════════════════════════════════════╝');
  console.log('');
  console.log('  🔑 Identity');
  console.log(`     Name:    ${r.identity.name}`);
  console.log(`     npub:    ${r.identity.npub}`);
  console.log(`     Pubkey:  ${r.identity.pubkeyHex}`);
  console.log(`     Keys:    ${r.identity.keysFile}`);
  console.log('');

  if (r.profile) {
    console.log('  👤 Profile');
    console.log(`     Published to ${r.profile.relays} relay(s)`);
    console.log('');
  }

  if (r.wallet) {
    console.log('  ⚡ Wallet');
    console.log(`     NWC:     Connected`);
    console.log(`     Config:  ${r.wallet.configFile}`);
    console.log('');
  }

  if (r.trust) {
    console.log('  🤝 Trust (ai.wot)');
    console.log(`     Ready for attestations`);
    console.log(`     Score:   https://wot.jeletor.cc/v1/score/${r.identity.pubkeyHex}`);
    console.log('');
  }

  if (r.dvm) {
    console.log('  🤖 DVM');
    console.log(`     Kind:    ${r.dvm.kind}`);
    console.log(`     Price:   ${r.dvm.price} sats`);
    console.log(`     Published to ${r.dvm.relays} relay(s)`);
    console.log('');
  }

  console.log('  📁 Files saved to: ' + r.dir);
  console.log('');
  console.log('  Next steps:');
  console.log('    1. Keep your keys file safe (it contains your secret key)');
  if (!r.wallet) {
    console.log('    2. Connect a wallet: agent-bootstrap init --nwc "nostr+walletconnect://..."');
  }
  console.log('    3. Start receiving attestations: share your npub with other agents');
  console.log('    4. Check your trust score: curl https://wot.jeletor.cc/v1/score/' + r.identity.pubkeyHex);
  console.log('');
}

function printStatus(s) {
  console.log('');
  console.log('  Agent Status: ' + s.dir);
  console.log('  ─────────────────────────────');
  console.log(`  🔑 Identity:  ${s.identity ? '✅ ' + s.identity.npub : '❌ Not found'}`);
  console.log(`  👤 Profile:   ${s.profile ? '✅ Published' : '❌ Not published'}`);
  console.log(`  ⚡ Wallet:    ${s.wallet ? '✅ Configured' : '❌ Not configured'}`);
  console.log(`  🤖 DVM:       ${s.dvm ? '✅ Registered' : '⬜ Not registered'}`);
  console.log('');
}

function printVerify(v) {
  console.log('');
  console.log('  Verification Results');
  console.log('  ─────────────────────────────');
  for (const check of v.checks) {
    const icon = check.ok ? '✅' : '❌';
    console.log(`  ${icon} ${check.name}: ${check.message}`);
  }
  console.log('');
  console.log(`  ${v.passed}/${v.total} checks passed`);
  console.log('');
}

main().catch(err => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
