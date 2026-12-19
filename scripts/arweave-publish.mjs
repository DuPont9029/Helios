// Pubblica Helios.html su Arweave, come file Helios-<tag>.html nella cartella "website versions" del drive ArDrive
// di Helios (ArFS, caricato con Turbo), e sposta il nome ArNS sul nuovo file.
// Usato da .github/workflows/arweave.yml, lanciato a mano release per release.
// ArNS dal 2026 vive su Solana: il record si cambia con una transazione firmata da owner o controller dell'ANT.
// Ambiente: ARWEAVE_JWK (wallet Arweave in JSON, proprietario del drive: paga il caricamento), ARDRIVE_FOLDER_ID
// (ID della cartella, drive pubblico: un drive privato è cifrato e i gateway non servirebbero la pagina), SOLANA_KEYPAIR (chiave Solana come array
// JSON di 64 byte, controller dell'ANT), ARNS_NAME, UNDERNAME ('@' = nome principale), FILE, TAG,
// TOPUP_AR ('true' = se mancano crediti Turbo li compra con AR del wallet), SOLANA_RPC facoltativo.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { TurboFactory } from '@ardrive/turbo-sdk';
import { arDriveFactory, wrapFileOrFolder, JWKWallet, EID } from 'ardrive-core-js';
import { ARIO, ANT } from '@ar.io/sdk';
import { createSolanaRpc, createSolanaRpcSubscriptions, createKeyPairSignerFromBytes } from '@solana/kit';

const { ARWEAVE_JWK, ARDRIVE_FOLDER_ID, SOLANA_KEYPAIR, ARNS_NAME, UNDERNAME = '@', FILE, TAG, TOPUP_AR } = process.env;
const RPC = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
for (const [k, v] of Object.entries({ ARWEAVE_JWK, ARDRIVE_FOLDER_ID, SOLANA_KEYPAIR, ARNS_NAME })) {
  if (!v) throw new Error(`${k} mancante (secret o variabile del repository)`);
}

// Controlli prima di spendere: il nome esiste e la chiave Solana può cambiarne i record
const rpc = createSolanaRpc(RPC);
const signer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(SOLANA_KEYPAIR)));
const arnsRecord = await ARIO.init({ rpc }).getArNSRecord({ name: ARNS_NAME });
if (!arnsRecord) throw new Error(`Nome ArNS "${ARNS_NAME}" non trovato`);
const ant = await ANT.init({
  processId: arnsRecord.processId,
  rpc,
  rpcSubscriptions: createSolanaRpcSubscriptions(RPC.replace(/^http/, 'ws')),
  signer,
});
const owner = await ant.getOwner();
const controllers = await ant.getControllers();
if (signer.address !== owner && !controllers.includes(signer.address)) {
  throw new Error(`La chiave Solana ${signer.address} non è owner né controller di "${ARNS_NAME}": aggiungila con addController`);
}

// La cartella deve essere del wallet e in un drive pubblico
const jwk = JSON.parse(ARWEAVE_JWK);
const wallet = new JWKWallet(jwk);
const arDrive = arDriveFactory({
  wallet,
  turboSettings: { turboUploadUrl: new URL('https://upload.ardrive.io'), turboPaymentUrl: new URL('https://payment.ardrive.io') },
});
const folderId = EID(ARDRIVE_FOLDER_ID);
let folder;
try {
  folder = await arDrive.getPublicFolder({ folderId, owner: await wallet.getAddress() });
} catch (e) {
  throw new Error(`Cartella ${ARDRIVE_FOLDER_ID} non trovata tra le cartelle pubbliche del wallet (${e.message})`);
}
console.log(`Cartella ArDrive "${folder.name}" (drive ${folder.driveId})`);

// Costo in crediti Turbo (winc) e saldo del wallet Arweave
const size = fs.statSync(FILE).size;
const turbo = TurboFactory.authenticated({ privateKey: jwk });
const ar = (winc) => (Number(winc) / 1e12).toFixed(4);
const [{ winc: cost }] = await turbo.getUploadCosts({ bytes: [size + 4096] });
let { winc: balance } = await turbo.getBalance();
console.log(`File ${(size / 1e6).toFixed(1)} MB, costo ${ar(cost)} AR in crediti Turbo, saldo ${ar(balance)}`);

if (BigInt(balance) < BigInt(cost)) {
  if (TOPUP_AR !== 'true') {
    throw new Error(`Crediti Turbo insufficienti (servono ${ar(cost)}, ci sono ${ar(balance)}): ricaricali o rilancia con "Top up with AR"`);
  }
  // Margine del 30% per la commissione di Turbo sul cambio AR -> crediti
  const deficit = BigInt(cost) - BigInt(balance);
  const tokenAmount = ((deficit * 130n) / 100n).toString();
  console.log(`Ricarica di ${ar(tokenAmount)} AR in crediti Turbo...`);
  const res = await turbo.topUpWithTokens({ tokenAmount });
  console.log(`Ricarica: tx ${res.id}, stato ${res.status}`);
  balance = (await turbo.getBalance()).winc;
  if (BigInt(balance) < BigInt(cost)) {
    throw new Error(`La ricarica non è ancora accreditata (saldo ${ar(balance)}): rilancia tra qualche minuto senza "Top up with AR"`);
  }
}

// Copia col nome della versione: è il nome che si vede nel drive
const named = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'helios-')), `Helios-${TAG}.html`);
fs.copyFileSync(FILE, named);
const result = await arDrive.uploadPublicFile({
  parentFolderId: folderId,
  wrappedFile: wrapFileOrFolder(named, 'text/html', {
    metaDataGqlTags: { 'Helios-Version': [TAG] },
  }),
  conflictResolution: 'error',
});
const id = `${result.created.find((e) => e.type === 'file').dataTxId}`;
console.log(`Caricato: https://arweave.net/${id}`);
fs.appendFileSync(process.env.GITHUB_OUTPUT || '/dev/null', `txid=${id}\n`);

// Sposta il nome ArNS (transazione Solana, pochi millesimi di centesimo in SOL)
const record = { transactionId: id, ttlSeconds: 900 };
const res = UNDERNAME === '@'
  ? await ant.setBaseNameRecord(record)
  : await ant.setUndernameRecord({ ...record, undername: UNDERNAME });
console.log(`Record ArNS "${UNDERNAME}" di ${ARNS_NAME} aggiornato (tx Solana ${res.id})`);
