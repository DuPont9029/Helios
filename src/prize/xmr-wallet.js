// Un portafoglio di monero-ts nella forma che usa il motore dei depositi (escrow.js): pochi metodi, valori semplici
// (stringhe, numeri), così passa anche tra il worker e la pagina. Vale per il portafoglio WASM (browser) e per quello
// ufficiale via RPC (prove su una blockchain locale).

/** w: portafoglio di monero-ts; moneroTs: la libreria; password: del portafoglio. */
export function wrapWallet(w, moneroTs, password) {
  return {
    raw: w,
    prepare: () => w.prepareMultisig(),
    make: (msgs, threshold) => w.makeMultisig(msgs, threshold, password),
    exchange: async (msgs) => (await w.exchangeMultisigKeys(msgs, password)).getMultisigHex() ?? null,
    isReady: async () => (await w.getMultisigInfo()).getIsReady(),
    address: () => w.getPrimaryAddress(),
    sync: () => w.sync(),
    height: () => w.getHeight(),
    incoming: async () =>
      (await w.getTxs({ isIncoming: true })).map((tx) => ({ hash: tx.getHash(), height: tx.getHeight() ?? 0, confirmed: !!tx.getIsConfirmed(), amount: String(tx.getIncomingAmount() ?? 0n) })),
    balances: async () => ({ balance: String(await w.getBalance()), unlocked: String(await w.getUnlockedBalance()) }),
    exportInfo: () => w.exportMultisigHex(),
    importInfo: (list) => w.importMultisigHex(list),
    createTx: async (destinations, feeIndex) =>
      (await w.createTx({ accountIndex: 0, destinations: destinations.map((d) => ({ address: d.address, amount: BigInt(d.amount) })), subtractFeeFrom: [feeIndex], relay: false })).getTxSet().getMultisigTxHex(),
    sign: async (hex) => (await w.signMultisigTxHex(hex)).getSignedMultisigTxHex(),
    submit: async (hex) => (await w.submitMultisigTxHex(hex))[0],
    describe: async (hex) => {
      const set = await w.describeTxSet(new moneroTs.MoneroTxSet().setMultisigTxHex(hex));
      return set.getTxs().flatMap((tx) => tx.getOutgoingTransfer()?.getDestinations() ?? []).map((d) => ({ address: d.getAddress(), amount: String(d.getAmount()) }));
    },
  };
}

export const WALLET_METHODS = ["prepare", "make", "exchange", "isReady", "address", "sync", "height", "incoming", "balances", "exportInfo", "importInfo", "createTx", "sign", "submit", "describe"];
