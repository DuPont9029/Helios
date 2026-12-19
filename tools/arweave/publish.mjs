#!/usr/bin/env node
// Pubblicazione di Helios.html su Arweave e ArNS, dal proprio computer e con la firma dei wallet del browser:
// nessuna chiave salvata (né su GitHub né su disco).
//
//   helios-arweave [tag] [--undername nome]   (da qualunque cartella, dopo npm run arweave:link)
//   npm run arweave -- [tag] [--undername nome]   (dalla cartella del progetto)
//
// 1. Scarica l'Helios.html della release (gh) e apre una pagina su localhost.
// 2. MetaMask (o un altro wallet Ethereum) firma il messaggio dell'account ArDrive: dalla firma si ricava, solo in
//    memoria, il wallet Arweave del drive, come fa ArDrive (docs/BROWSER_WALLET_IDENTITIES.md di ardrive-web:
//    versione 2 senza password, versione 1 con la password). Si usa solo se è il proprietario della cartella.
// 3. Il file va come Helios-<tag>.html nella cartella "website versions" (ArFS, con i crediti Turbo del drive).
// 4. Il wallet Solana (owner o controller dell'ANT) firma lo spostamento del nome ArNS sul nuovo file.
// 5. Il link va nelle note della release. Alla fine il processo esce e la chiave sparisce.
//
// Configurazione (non segreta) in tools/arweave/config.json: folderId, arnsName, undername.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import bip39 from 'bip39';
import hck from 'human-crypto-keys';
import { arDriveFactory, arDriveAnonymousFactory, wrapFileOrFolder, JWKWallet, EID } from 'ardrive-core-js';
import { TurboFactory } from '@ardrive/turbo-sdk';
import { ARIO, ANT } from '@ar.io/sdk';
import { createSolanaRpc, createSolanaRpcSubscriptions, getTransactionEncoder, getTransactionDecoder } from '@solana/kit';

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(here, 'config.json'), 'utf8'));
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const undername = flag('undername') || config.undername || '@';
const RPC = process.env.SOLANA_RPC || config.solanaRpc || 'https://api.mainnet-beta.solana.com';
const TURBO = { turboUploadUrl: new URL('https://upload.ardrive.io'), turboPaymentUrl: new URL('https://payment.ardrive.io') };
if (!config.folderId || !config.arnsName) {
  console.error('Manca folderId o arnsName in tools/arweave/config.json');
  process.exit(1);
}

// gh lavora sempre nel repository di Helios, da qualunque cartella si lanci il comando
const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8', cwd: here }).trim();
// Senza tag: la release più recente, beta comprese (gh release view vuole una release "latest", e le beta non lo sono)
const tag = args[0] || gh('release', 'list', '--exclude-drafts', '--limit', '1', '--json', 'tagName', '-q', '.[0].tagName');
if (!tag) throw new Error('Nessuna release trovata');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helios-arweave-'));
console.log(`Scarico Helios.html della release ${tag}...`);
gh('release', 'download', tag, '--pattern', 'Helios.html', '--dir', tmp);
const file = path.join(tmp, `Helios-${tag}.html`);
fs.renameSync(path.join(tmp, 'Helios.html'), file);
const size = fs.statSync(file).size;

// Cartella, proprietario del drive, nome ArNS: si leggono prima di chiedere qualunque firma
const anon = arDriveAnonymousFactory({});
const folder = await anon.getPublicFolder({ folderId: EID(config.folderId) }).catch((e) => {
  throw new Error(`Cartella ${config.folderId} non trovata tra le cartelle pubbliche (${e.message})`);
});
const driveOwner = `${await anon.getOwnerForDriveId(folder.driveId)}`;
const rpc = createSolanaRpc(RPC);
const rpcSubscriptions = createSolanaRpcSubscriptions(RPC.replace(/^http/, 'ws'));
const arnsRecord = await ARIO.init({ rpc }).getArNSRecord({ name: config.arnsName });
if (!arnsRecord) throw new Error(`Nome ArNS "${config.arnsName}" non trovato`);
const antRead = await ANT.init({ processId: arnsRecord.processId, rpc });
const antOwner = await antRead.getOwner();
const antControllers = await antRead.getControllers();
const turboAnon = TurboFactory.unauthenticated();
const winToAr = (w) => (Number(w) / 1e12).toFixed(4);
const [{ winc: cost }] = await turboAnon.getUploadCosts({ bytes: [size + 4096] });

// Stato della sessione: la chiave Arweave vive solo qui, in memoria
const state = { jwk: null, arAddress: null, ethAddress: null, txid: null, solAddress: null, arnsTx: null, notes: false };

// --- Wallet Arweave dalla firma Ethereum (convenzione di ArDrive) ---
const sha256 = (data) => crypto.createHash('sha256').update(data).digest();
const v2Message = (address) => 'ArDrive account\n'
  + 'Signing this opens your ArDrive account. Only sign it in ArDrive.\n'
  + 'It is free and sends no transaction.\n'
  + `Account: ${address.toLowerCase()}\n`
  + 'Version: 2';
const v1Message = (address, password) => sha256(`1:${address.toLowerCase()}:${password}`).toString('hex');

async function walletFromSignature(signatureHex) {
  const sig = Buffer.from(signatureHex.replace(/^0x/, ''), 'hex');
  if (sig.length !== 65) throw new Error(`Firma Ethereum di ${sig.length} byte invece di 65`);
  const mnemonic = bip39.entropyToMnemonic(sha256(sig).subarray(0, 16).toString('hex'));
  // Seme BIP-39 esatto di 64 byte, come lo riceve human-crypto-keys nel browser di ArDrive: getKeyPairFromMnemonic
  // in Node prenderebbe tutto il buffer condiviso di Buffer (seedBuffer.buffer), con byte casuali in più
  const seed = Uint8Array.from(bip39.mnemonicToSeedSync(mnemonic));
  const kp = await hck.getKeyPairFromSeed(seed, { id: 'rsa', modulusLength: 4096 }, { privateKeyFormat: 'pkcs8-der' });
  const key = await crypto.webcrypto.subtle.importKey('pkcs8', kp.privateKey, { name: 'RSA-PSS', hash: 'SHA-256' }, true, ['sign']);
  const jwk = await crypto.webcrypto.subtle.exportKey('jwk', key);
  delete jwk.key_ops; delete jwk.alg;
  return { jwk, address: sha256(Buffer.from(jwk.n, 'base64url')).toString('base64url') };
}

// --- Firmatario Solana "ponte": la transazione la firma il wallet nella pagina ---
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const arns = { op: null, signRequest: deferred(), pending: null };
const txEncoder = getTransactionEncoder();
const txDecoder = getTransactionDecoder();
const bridgeSigner = (address) => ({
  address,
  async modifyAndSignTransactions(txs) {
    const out = [];
    for (const tx of txs) {
      const signed = await new Promise((resolve, reject) => {
        arns.pending = { resolve, reject };
        arns.signRequest.resolve(Buffer.from(txEncoder.encode(tx)).toString('base64'));
      });
      // Il wallet può aggiungere istruzioni (Phantom): vale la transazione che restituisce
      out.push(Object.freeze({ ...txDecoder.decode(Buffer.from(signed, 'base64')), lifetimeConstraint: tx.lifetimeConstraint }));
    }
    return out;
  },
});
async function nextArnsEvent() {
  const r = await Promise.race([
    arns.op.then((done) => ({ done }), (e) => ({ error: e.message })),
    arns.signRequest.promise.then((sign) => ({ sign })),
  ]);
  if (r.sign) arns.signRequest = deferred();
  if (r.done) state.arnsTx = r.done;
  return r;
}

// --- API della pagina ---
const routes = {
  'GET /api/info': async () => ({
    tag, sizeMb: (size / 1e6).toFixed(1), file: path.basename(file),
    folder: { id: config.folderId, name: folder.name, driveId: `${folder.driveId}`, owner: driveOwner },
    arns: { name: config.arnsName, undername, owner: antOwner, controllers: antControllers },
    costAr: winToAr(cost),
    balanceAr: winToAr((await turboAnon.getBalance(driveOwner)).winc),
    state: { arAddress: state.arAddress, txid: state.txid, arnsTx: state.arnsTx, notes: state.notes },
  }),
  'POST /api/eth-message': async ({ address, version, password }) => {
    state.ethAddress = address;
    return { message: version === 1 ? v1Message(address, password || '') : v2Message(address) };
  },
  'POST /api/eth-derive': async ({ signature }) => {
    const { jwk, address } = await walletFromSignature(signature);
    if (address !== driveOwner) return { ok: false, derived: address, owner: driveOwner };
    state.jwk = jwk;
    state.arAddress = address;
    return { ok: true, derived: address };
  },
  'POST /api/upload': async () => {
    if (!state.jwk) throw new Error('Prima serve la firma del wallet Ethereum');
    if (state.txid) return { txid: state.txid };
    const balance = (await turboAnon.getBalance(state.arAddress)).winc;
    if (BigInt(balance) < BigInt(cost)) {
      throw new Error(`Crediti Turbo insufficienti (servono ${winToAr(cost)} AR, ci sono ${winToAr(balance)}): ricaricali da ArDrive`);
    }
    const arDrive = arDriveFactory({ wallet: new JWKWallet(state.jwk), turboSettings: TURBO });
    const result = await arDrive.uploadPublicFile({
      parentFolderId: EID(config.folderId),
      wrappedFile: wrapFileOrFolder(file, 'text/html', { metaDataGqlTags: { 'Helios-Version': [tag] } }),
      conflictResolution: 'error',
    });
    state.txid = `${result.created.find((e) => e.type === 'file').dataTxId}`;
    console.log(`Caricato: https://arweave.net/${state.txid}`);
    return { txid: state.txid };
  },
  'POST /api/sol-connect': async ({ address }) => {
    if (address !== antOwner && !antControllers.includes(address)) {
      return { ok: false, error: `${address} is neither the owner nor a controller of ${config.arnsName}` };
    }
    state.solAddress = address;
    return { ok: true };
  },
  'POST /api/arns': async () => {
    if (!state.txid) throw new Error('Prima serve il caricamento');
    if (!state.solAddress) throw new Error('Prima serve il wallet Solana');
    if (!arns.op) {
      const ant = await ANT.init({ processId: arnsRecord.processId, rpc, rpcSubscriptions, signer: bridgeSigner(state.solAddress) });
      const record = { transactionId: state.txid, ttlSeconds: 900 };
      arns.op = (undername === '@' ? ant.setBaseNameRecord(record) : ant.setUndernameRecord({ ...record, undername }))
        .then((r) => r.id);
      arns.op.catch(() => { arns.op = null; });
    }
    return nextArnsEvent();
  },
  'POST /api/arns-signed': async ({ signed, error }) => {
    const p = arns.pending; arns.pending = null;
    if (!p) throw new Error('Nessuna firma Solana in attesa');
    if (error) p.reject(new Error(error)); else p.resolve(signed);
    return nextArnsEvent();
  },
  'POST /api/notes': async () => {
    if (!state.txid) throw new Error('Prima serve il caricamento');
    const host = undername === '@' ? config.arnsName : `${undername}_${config.arnsName}`;
    const line = `**On Arweave** (permanent): https://arweave.net/${state.txid}`
      + (state.arnsTx ? `, latest version at https://${host}.ar.io` : '');
    const body = gh('release', 'view', tag, '--json', 'body', '-q', '.body');
    const notes = path.join(tmp, 'notes.md');
    fs.writeFileSync(notes, `${body}\n\n${line}\n`);
    gh('release', 'edit', tag, '--notes-file', notes);
    state.notes = true;
    return { line };
  },
  'POST /api/finish': async () => {
    setTimeout(() => { state.jwk = null; fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0); }, 200);
    return { ok: true };
  },
};

const server = http.createServer(async (req, res) => {
  // Solo dalla pagina servita qui: niente richieste da altri siti aperti nel browser
  if (req.method === 'POST' && req.headers.origin !== origin) { res.writeHead(403).end(); return; }
  const url = new URL(req.url, origin);
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(path.join(here, 'page.html')));
    return;
  }
  const route = routes[`${req.method} ${url.pathname}`];
  if (!route) { res.writeHead(404).end(); return; }
  let body = '';
  for await (const chunk of req) body += chunk;
  try {
    const out = await route(body ? JSON.parse(body) : {});
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  } catch (e) {
    console.error(e);
    res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: e.message }));
  }
});
let origin;
server.listen(0, '127.0.0.1', () => {
  origin = `http://127.0.0.1:${server.address().port}`;
  console.log(`\nApri ${origin} (se il browser non si apre da solo). Ctrl+C per annullare.`);
  if (process.env.NO_OPEN) return;
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(opener, [origin], { stdio: 'ignore', detached: true }).unref();
});
