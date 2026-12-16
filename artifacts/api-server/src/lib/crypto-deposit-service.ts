import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import {
  cryptoDepositAddresses,
  cryptoDepositTransferTopics,
  cryptoNetworkConfig,
  type CryptoDepositAsset,
  type CryptoDepositNetwork,
} from "./crypto-deposit-config";
import {
  confirmTronDeposit,
  TronWalletConflictError,
  TronWalletInputError,
  type TronDepositConfirmation,
} from "./tron-wallet-service";

type JsonRecord = Record<string, unknown>;

export interface CryptoDepositConfirmation {
  status: "PENDING" | "CREDITED";
  transactionId: string;
  asset: CryptoDepositAsset | null;
  network: CryptoDepositNetwork | null;
  amount: string | null;
  creditedUsd: number | null;
  walletBalance: number;
  message: string | null;
}

interface ConfirmedCryptoTransfer {
  asset: CryptoDepositAsset;
  network: CryptoDepositNetwork;
  amount: string;
  senderAddress: string;
  receiveAddress: string;
  blockNumber: number;
}

interface ChainTransaction {
  transactionId: string;
  asset: CryptoDepositAsset;
  network: CryptoDepositNetwork;
  amount: string;
  senderAddress: string;
  receiveAddress: string;
  blockNumber: number;
}

export class CryptoDepositInputError extends Error {}
export class CryptoDepositConflictError extends Error {}
export class CryptoDepositUnavailableError extends Error {}

function asRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object"
    ? value as JsonRecord
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function addressForNetwork(network: CryptoDepositNetwork): string {
  const option = cryptoDepositAddresses.find((item) => item.network === network);
  if (!option) throw new CryptoDepositInputError("The selected network is not supported.");
  return option.address;
}

export function getCryptoDepositDetails() {
  return {
    network: "TRON" as const,
    receiveAddress: addressForNetwork("TRC20"),
    assets: cryptoDepositAddresses,
  };
}

function normalizeTransactionId(
  rawTransactionId: string,
  network: CryptoDepositNetwork,
): string {
  const transactionId = rawTransactionId.trim();
  if (network === "SOLANA") {
    if (
      transactionId.length < 80 ||
      transactionId.length > 90 ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(transactionId)
    ) {
      throw new CryptoDepositInputError("Enter a valid Solana transaction signature.");
    }
    return transactionId;
  }
  if (!/^[A-Fa-f0-9]{64}$/.test(transactionId)) {
    throw new CryptoDepositInputError(
      `Enter a valid ${networkLabel(network)} transaction ID containing 64 hexadecimal characters.`,
    );
  }
  return transactionId.toLowerCase();
}

function networkLabel(network: CryptoDepositNetwork): string {
  return cryptoDepositAddresses.find((item) => item.network === network)?.networkLabel ??
    network;
}

function decimalToUnits(value: string, decimals: number): bigint {
  const normalized = value.trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(normalized);
  if (!match) {
    throw new CryptoDepositInputError("Enter a valid positive transfer amount.");
  }
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) {
    throw new CryptoDepositInputError(
      `This network supports up to ${decimals} decimal places for the selected asset.`,
    );
  }
  const units = BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0");
  if (units <= 0n) {
    throw new CryptoDepositInputError("The transfer amount must be greater than zero.");
  }
  return units;
}

function unitsToDecimal(value: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const fraction = (value % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function parseDecimal(value: string): { coefficient: bigint; scale: number } {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new CryptoDepositUnavailableError("The exchange rate is invalid.");
  const fraction = match[2] ?? "";
  return {
    coefficient: BigInt(`${match[1]}${fraction}`),
    scale: fraction.length,
  };
}

function meetsMinimumUsd(
  amountUnits: bigint,
  assetDecimals: number,
  exchangeRate: string,
): boolean {
  const rate = parseDecimal(exchangeRate);
  const denominator = 10n ** BigInt(assetDecimals + rate.scale);
  return amountUnits * rate.coefficient >= 15n * denominator;
}

function convertToUsd(
  amountUnits: bigint,
  assetDecimals: number,
  exchangeRate: string,
): string {
  const rate = parseDecimal(exchangeRate);
  const denominator = 10n ** BigInt(assetDecimals + rate.scale);
  const cents = (
    amountUnits * rate.coefficient * 100n + denominator / 2n
  ) / denominator;
  if (cents <= 0n || cents > 99_999_999_999_999n) {
    throw new CryptoDepositInputError(
      "The deposit exceeds the supported wallet balance range.",
    );
  }
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

async function requestJson(url: string, init?: RequestInit): Promise<unknown | null> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new CryptoDepositUnavailableError(
      "The blockchain network could not be reached. Please retry shortly.",
    );
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new CryptoDepositUnavailableError(
      "The blockchain network is temporarily unavailable. Please retry shortly.",
    );
  }
  try {
    return await response.json();
  } catch {
    throw new CryptoDepositUnavailableError(
      "The blockchain network returned an invalid response. Please retry shortly.",
    );
  }
}

async function requestText(url: string): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new CryptoDepositUnavailableError(
      "The blockchain network could not be reached. Please retry shortly.",
    );
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new CryptoDepositUnavailableError(
      "The blockchain network is temporarily unavailable. Please retry shortly.",
    );
  }
  return response.text();
}

function parseInteger(value: unknown, label: string): bigint {
  const normalized = typeof value === "number" && Number.isSafeInteger(value)
    ? String(value)
    : typeof value === "string"
      ? value
      : "";
  if (!/^\d+$/.test(normalized)) {
    throw new CryptoDepositUnavailableError(`The blockchain returned an invalid ${label}.`);
  }
  return BigInt(normalized);
}

function parseHexInteger(value: unknown, label: string): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) {
    throw new CryptoDepositUnavailableError(`The blockchain returned an invalid ${label}.`);
  }
  return BigInt(value);
}

function toSafeBlockNumber(value: unknown, label: string): number {
  const parsed = typeof value === "string" && /^0x[0-9a-f]+$/i.test(value)
    ? Number(BigInt(value))
    : typeof value === "number"
      ? value
      : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CryptoDepositUnavailableError(`The blockchain returned an invalid ${label}.`);
  }
  return parsed;
}

async function verifyEsploraTransfer(
  transactionId: string,
  network: "BITCOIN" | "LITECOIN",
): Promise<ConfirmedCryptoTransfer | null> {
  const config = cryptoNetworkConfig[network];
  const destination = addressForNetwork(network);
  const [rawTransaction, rawTip] = await Promise.all([
    requestJson(`${config.explorerUrl}/tx/${transactionId}`),
    requestText(`${config.explorerUrl}/blocks/tip/height`),
  ]);
  if (!rawTransaction) return null;
  if (!rawTip) {
    throw new CryptoDepositUnavailableError("The blockchain tip is unavailable. Please retry shortly.");
  }
  const transaction = asRecord(rawTransaction);
  const status = asRecord(transaction?.["status"]);
  if (!transaction || !status) {
    throw new CryptoDepositUnavailableError("The blockchain returned incomplete transaction details.");
  }
  if (asString(transaction["txid"])?.toLowerCase() !== transactionId) {
    throw new CryptoDepositUnavailableError("The blockchain returned a different transaction.");
  }
  if (status["confirmed"] !== true) return null;

  const blockNumber = toSafeBlockNumber(status["block_height"], "block height");
  const tipHeight = Number(rawTip.trim());
  if (!Number.isSafeInteger(tipHeight) || tipHeight < blockNumber) {
    throw new CryptoDepositUnavailableError("The blockchain returned an invalid tip height.");
  }
  if (tipHeight - blockNumber + 1 < config.confirmations) return null;

  let receivedUnits = 0n;
  for (const outputValue of asArray(transaction["vout"])) {
    const output = asRecord(outputValue);
    if (output?.["scriptpubkey_address"] === destination) {
      receivedUnits += parseInteger(output["value"], "output amount");
    }
  }
  if (receivedUnits <= 0n) {
    throw new CryptoDepositInputError(
      `This transaction did not send ${config.asset} to the displayed ${networkLabel(network)} address.`,
    );
  }

  const firstInput = asRecord(asRecord(asArray(transaction["vin"])[0])?.["prevout"]);
  const senderAddress = asString(firstInput?.["scriptpubkey_address"]) ?? "unknown";
  return {
    asset: config.asset,
    network,
    amount: unitsToDecimal(receivedUnits, config.decimals),
    senderAddress,
    receiveAddress: destination,
    blockNumber,
  };
}

async function evmRequest(
  rpcUrl: string,
  method: string,
  params: unknown[],
): Promise<unknown | null> {
  const response = asRecord(await requestJson(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  }));
  if (!response || response["error"]) {
    throw new CryptoDepositUnavailableError(
      "The blockchain RPC is temporarily unavailable. Please retry shortly.",
    );
  }
  return response["result"] ?? null;
}

async function verifyEvmTransfer(
  transactionId: string,
  asset: CryptoDepositAsset,
  network: "BEP20" | "ERC20" | "ETHEREUM",
): Promise<ConfirmedCryptoTransfer | null> {
  const config = cryptoNetworkConfig[network];
  const [rawChainId, rawTransaction, rawReceipt, rawTip] = await Promise.all([
    evmRequest(config.rpcUrl, "eth_chainId", []),
    evmRequest(config.rpcUrl, "eth_getTransactionByHash", [transactionId]),
    evmRequest(config.rpcUrl, "eth_getTransactionReceipt", [transactionId]),
    evmRequest(config.rpcUrl, "eth_blockNumber", []),
  ]);
  if (
    typeof rawChainId !== "string" ||
    rawChainId.toLowerCase() !== config.chainId
  ) {
    throw new CryptoDepositUnavailableError(
      `The ${networkLabel(network)} RPC is connected to a different blockchain.`,
    );
  }
  if (!rawTransaction || !rawReceipt) return null;
  const transaction = asRecord(rawTransaction);
  const receipt = asRecord(rawReceipt);
  if (!transaction || !receipt) {
    throw new CryptoDepositUnavailableError("The blockchain returned incomplete transaction details.");
  }
  if (asString(transaction["hash"])?.toLowerCase() !== transactionId) {
    throw new CryptoDepositUnavailableError("The blockchain returned a different transaction.");
  }
  if (receipt["status"] === "0x0") {
    throw new CryptoDepositInputError("This transaction failed on the selected network.");
  }
  if (receipt["status"] !== "0x1") return null;

  const blockNumber = toSafeBlockNumber(receipt["blockNumber"], "block number");
  const tipHeight = toSafeBlockNumber(rawTip, "tip height");
  if (tipHeight - blockNumber + 1 < config.confirmations) return null;

  const destination = addressForNetwork(network);
  const senderAddress = asString(transaction["from"]) ?? "unknown";
  let receivedUnits = 0n;

  if (asset === "ETH") {
    if (asString(transaction["to"])?.toLowerCase() !== destination.toLowerCase()) {
      throw new CryptoDepositInputError(
        "This transaction was not sent to the displayed Ethereum address.",
      );
    }
    receivedUnits = parseHexInteger(transaction["value"], "transfer amount");
  } else {
    if (!("tokenContract" in config)) {
      throw new CryptoDepositInputError("The selected token is not supported on this network.");
    }
    const tokenContract = config.tokenContract.toLowerCase();
    if (asString(transaction["to"])?.toLowerCase() !== tokenContract) {
      throw new CryptoDepositInputError(
        `This transaction did not call the official USDT ${network} contract.`,
      );
    }
    const expectedRecipientTopic =
      `0x${destination.slice(2).toLowerCase().padStart(64, "0")}`;
    for (const logValue of asArray(receipt["logs"])) {
      const log = asRecord(logValue);
      const topics = asArray(log?.["topics"]).map(asString);
      if (
        asString(log?.["address"])?.toLowerCase() !== tokenContract ||
        topics[0]?.toLowerCase() !== cryptoDepositTransferTopics.evmErc20Transfer ||
        topics[2]?.toLowerCase() !== expectedRecipientTopic
      ) {
        continue;
      }
      const data = asString(log?.["data"]);
      if (!data || !/^0x[0-9a-f]+$/i.test(data)) {
        throw new CryptoDepositUnavailableError("The USDT transfer event is malformed.");
      }
      receivedUnits += BigInt(data);
    }
  }

  if (receivedUnits <= 0n) {
    throw new CryptoDepositInputError(
      `This transaction did not send ${asset} to the displayed ${networkLabel(network)} address.`,
    );
  }
  return {
    asset,
    network,
    amount: unitsToDecimal(receivedUnits, config.decimals),
    senderAddress,
    receiveAddress: destination,
    blockNumber,
  };
}

function solanaAddress(value: unknown): string | null {
  if (typeof value === "string") return value;
  return asString(asRecord(value)?.["pubkey"]);
}

function solanaInstructions(transaction: JsonRecord, meta: JsonRecord): unknown[] {
  const message = asRecord(asRecord(transaction["transaction"])?.["message"]);
  const instructions = asArray(message?.["instructions"]);
  for (const groupValue of asArray(meta["innerInstructions"])) {
    const group = asRecord(groupValue);
    instructions.push(...asArray(group?.["instructions"]));
  }
  return instructions;
}

async function verifySolanaTransfer(
  transactionId: string,
): Promise<ConfirmedCryptoTransfer | null> {
  const config = cryptoNetworkConfig.SOLANA;
  const raw = asRecord(await requestJson(config.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getTransaction",
      params: [
        transactionId,
        {
          commitment: "finalized",
          encoding: "jsonParsed",
          maxSupportedTransactionVersion: 0,
        },
      ],
    }),
  }));
  if (!raw) {
    throw new CryptoDepositUnavailableError(
      "The Solana RPC is temporarily unavailable. Please retry shortly.",
    );
  }
  const transaction = asRecord(raw["result"]);
  if (!transaction) return null;
  const meta = asRecord(transaction["meta"]);
  if (!meta) return null;
  if (meta["err"] !== null && meta["err"] !== undefined) {
    throw new CryptoDepositInputError("This transaction failed on Solana.");
  }

  const destination = addressForNetwork("SOLANA");
  let receivedLamports = 0n;
  for (const instructionValue of solanaInstructions(transaction, meta)) {
    const instruction = asRecord(instructionValue);
    const parsed = asRecord(instruction?.["parsed"]);
    const info = asRecord(parsed?.["info"]);
    if (
      instruction?.["program"] !== "system" ||
      parsed?.["type"] !== "transfer" ||
      info?.["destination"] !== destination
    ) {
      continue;
    }
    receivedLamports += parseInteger(info?.["lamports"], "SOL transfer amount");
  }
  if (receivedLamports <= 0n) {
    throw new CryptoDepositInputError(
      "This transaction did not send SOL to the displayed Solana address.",
    );
  }

  const message = asRecord(asRecord(transaction["transaction"])?.["message"]);
  const senderAddress = solanaAddress(asArray(message?.["accountKeys"])[0]) ?? "unknown";
  return {
    asset: "SOL",
    network: "SOLANA",
    amount: unitsToDecimal(receivedLamports, config.decimals),
    senderAddress,
    receiveAddress: destination,
    blockNumber: toSafeBlockNumber(transaction["slot"], "slot"),
  };
}

async function getUsdRate(asset: CryptoDepositAsset): Promise<string> {
  if (asset === "USDT") return "1";
  const ids: Record<Exclude<CryptoDepositAsset, "USDT">, string> = {
    BTC: "bitcoin",
    ETH: "ethereum",
    LTC: "litecoin",
    SOL: "solana",
  };
  const response = asRecord(await requestJson(
    `https://api.coingecko.com/api/v3/simple/price?ids=${ids[asset]}&vs_currencies=usd`,
  ));
  const price = asRecord(response?.[ids[asset]])?.["usd"];
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
    throw new CryptoDepositUnavailableError(
      "The crypto-to-USD price is temporarily unavailable. Please retry shortly.",
    );
  }
  return price.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}

async function getWalletBalance(userId: string): Promise<string> {
  const result = await pool.query<{ balance: string }>(
    "SELECT balance::text FROM wallets WHERE user_id = $1",
    [userId],
  );
  if (!result.rowCount) throw new Error("Wallet not found for confirmed deposit.");
  return result.rows[0].balance;
}

function resultFromExisting(
  transaction: ChainTransaction,
  creditedUsd: string,
  walletBalance: string,
  message: string,
): CryptoDepositConfirmation {
  return {
    status: "CREDITED",
    transactionId: transaction.transactionId,
    asset: transaction.asset,
    network: transaction.network,
    amount: transaction.amount,
    creditedUsd: Number(creditedUsd),
    walletBalance: Number(walletBalance),
    message,
  };
}

async function existingDeposit(
  userId: string,
  transactionId: string,
  network: CryptoDepositNetwork,
): Promise<CryptoDepositConfirmation | null> {
  const result = await pool.query<{
    user_id: string;
    asset: CryptoDepositAsset;
    network: CryptoDepositNetwork;
    deposit_amount: string;
    credited_usd: string;
  }>(
    `SELECT user_id, asset, network, deposit_amount::text, credited_usd::text
     FROM crypto_deposits
     WHERE network = $1 AND transaction_id = $2`,
    [network, transactionId],
  );
  const row = result.rows[0];
  if (!row) return null;
  if (row.user_id !== userId) {
    throw new CryptoDepositConflictError("This transaction has already been credited to another account.");
  }
  return resultFromExisting(
    {
      transactionId,
      asset: row.asset,
      network: row.network,
      amount: row.deposit_amount,
      senderAddress: "",
      receiveAddress: "",
      blockNumber: 0,
    },
    row.credited_usd,
    await getWalletBalance(userId),
    "This transaction was already credited and cannot be used again.",
  );
}

async function verifyTransfer(
  transactionId: string,
  asset: CryptoDepositAsset,
  network: CryptoDepositNetwork,
): Promise<ConfirmedCryptoTransfer | null> {
  switch (network) {
    case "BITCOIN":
    case "LITECOIN":
      return verifyEsploraTransfer(transactionId, network);
    case "BEP20":
    case "ERC20":
      return verifyEvmTransfer(transactionId, asset, network);
    case "ETHEREUM":
      return verifyEvmTransfer(transactionId, asset, network);
    case "SOLANA":
      return verifySolanaTransfer(transactionId);
    case "TRC20":
      return null;
  }
}

async function creditConfirmedTransfer(
  userId: string,
  transactionId: string,
  transfer: ConfirmedCryptoTransfer,
  exchangeRate: string,
): Promise<CryptoDepositConfirmation> {
  const config = cryptoNetworkConfig[transfer.network];
  const depositUnits = decimalToUnits(transfer.amount, config.decimals);
  const creditedUsd = convertToUsd(depositUnits, config.decimals, exchangeRate);
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    const inserted = await connection.query(
      `INSERT INTO crypto_deposits (
         transaction_id, user_id, asset, network, sender_address, receive_address,
         deposit_amount, usd_exchange_rate, credited_usd, block_number
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (network, transaction_id) DO NOTHING
       RETURNING transaction_id`,
      [
        transactionId,
        userId,
        transfer.asset,
        transfer.network,
        transfer.senderAddress,
        transfer.receiveAddress,
        transfer.amount,
        exchangeRate,
        creditedUsd,
        transfer.blockNumber,
      ],
    );
    if (!inserted.rowCount) {
      const existing = await connection.query<{ user_id: string }>(
        `SELECT user_id FROM crypto_deposits
         WHERE network = $1 AND transaction_id = $2 FOR UPDATE`,
        [transfer.network, transactionId],
      );
      if (existing.rows[0]?.user_id !== userId) {
        throw new CryptoDepositConflictError(
          "This transaction has already been credited to another account.",
        );
      }
      const wallet = await connection.query<{ balance: string }>(
        "SELECT balance::text FROM wallets WHERE user_id = $1",
        [userId],
      );
      if (!wallet.rowCount) throw new Error("Wallet not found for confirmed deposit.");
      await connection.query("COMMIT");
      return resultFromExisting(
        {
          transactionId,
          asset: transfer.asset,
          network: transfer.network,
          amount: transfer.amount,
          senderAddress: transfer.senderAddress,
          receiveAddress: transfer.receiveAddress,
          blockNumber: transfer.blockNumber,
        },
        creditedUsd,
        wallet.rows[0].balance,
        "This transaction was already credited and cannot be used again.",
      );
    }

    const wallet = await connection.query<{ balance: string }>(
      `UPDATE wallets
       SET balance = balance + $1::numeric, updated_at = NOW()
       WHERE user_id = $2
       RETURNING balance::text`,
      [creditedUsd, userId],
    );
    if (!wallet.rowCount) throw new Error("Wallet not found for confirmed deposit.");
    await connection.query(
      `INSERT INTO wallet_ledger
         (id, user_id, entry_type, crypto_currency, gross_amount, fee_amount, net_amount)
       VALUES ($1, $2, 'DEPOSIT', $3, $4, 0, $4)`,
      [
        randomUUID(),
        userId,
        transfer.asset === "USDT" ? `USDT-${transfer.network}` : transfer.asset,
        creditedUsd,
      ],
    );
    await connection.query("COMMIT");
    return resultFromExisting(
      {
        transactionId,
        asset: transfer.asset,
        network: transfer.network,
        amount: transfer.amount,
        senderAddress: transfer.senderAddress,
        receiveAddress: transfer.receiveAddress,
        blockNumber: transfer.blockNumber,
      },
      creditedUsd,
      wallet.rows[0].balance,
      `Confirmed on ${networkLabel(transfer.network)} and credited to your wallet.`,
    );
  } catch (error) {
    try {
      await connection.query("ROLLBACK");
    } catch {
      // Preserve the original transaction error.
    }
    throw error;
  } finally {
    connection.release();
  }
}

function fromTronConfirmation(
  result: TronDepositConfirmation,
  transactionId: string,
): CryptoDepositConfirmation {
  if (result.asset === "TRX") {
    throw new CryptoDepositInputError("The selected TRC-20 network accepts USDT deposits only.");
  }
  return {
    ...result,
    transactionId,
    asset: result.asset ?? "USDT",
    network: result.network === "TRON" ? "TRC20" : result.network ?? "TRC20",
  };
}

export async function confirmCryptoDeposit(
  userId: string,
  rawTransactionId: string,
  asset: CryptoDepositAsset,
  network: CryptoDepositNetwork,
  submittedAmount: string,
): Promise<CryptoDepositConfirmation> {
  const config = cryptoNetworkConfig[network];
  if (!config || config.asset !== asset) {
    throw new CryptoDepositInputError(
      "The selected asset is not supported on that network.",
    );
  }
  const transactionId = normalizeTransactionId(rawTransactionId, network);
  const submittedUnits = decimalToUnits(submittedAmount, config.decimals);

  if (network === "TRC20") {
    return fromTronConfirmation(
      await confirmTronDeposit(userId, transactionId, "USDT", submittedAmount),
      transactionId,
    );
  }

  const previous = await existingDeposit(userId, transactionId, network);
  if (previous) return previous;

  const transfer = await verifyTransfer(transactionId, asset, network);
  if (!transfer) {
    return {
      status: "PENDING",
      transactionId,
      asset,
      network,
      amount: null,
      creditedUsd: null,
      walletBalance: Number(await getWalletBalance(userId)),
      message: `Waiting for the transfer to be finalized on ${networkLabel(network)}. This page will check again automatically.`,
    };
  }

  const actualUnits = decimalToUnits(transfer.amount, config.decimals);
  if (submittedUnits !== actualUnits) {
    throw new CryptoDepositInputError(
      "The amount entered does not match the confirmed transfer.",
    );
  }
  const exchangeRate = await getUsdRate(asset);
  if (!meetsMinimumUsd(actualUnits, config.decimals, exchangeRate)) {
    throw new CryptoDepositInputError(
      "Deposits must be worth at least $15 USD equivalent.",
    );
  }
  return creditConfirmedTransfer(userId, transactionId, transfer, exchangeRate);
}

