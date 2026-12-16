import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import { TronWeb } from "tronweb";
import { TRC20_RECEIVE_ADDRESS } from "./crypto-deposit-config";

const TRON_GRID_URL = "https://api.trongrid.io";
const TRON_USDT_CONTRACT_ADDRESS = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const TRON_USDT_CONTRACT_HEX = "41a614f803b6fd780986a42c78ec9c7f77e6ded13c";
const TRC20_TRANSFER_TOPIC =
  "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

type JsonRecord = Record<string, unknown>;

interface TronTransaction {
  txID?: string;
  raw_data?: {
    contract?: Array<{
      type?: string;
      parameter?: { value?: JsonRecord };
    }>;
  };
}

interface TronTransactionInfo {
  id?: string;
  blockNumber?: number;
  receipt?: { result?: string };
  log?: Array<{ address?: string; topics?: string[]; data?: string }>;
}

export interface TronWalletDepositDetails {
  network: "TRON";
  receiveAddress: string | null;
}

export interface TronDepositConfirmation {
  status: "PENDING" | "CREDITED";
  transactionId: string;
  asset: "TRX" | "USDT" | null;
  network: "TRON" | "TRC20" | null;
  amount: string | null;
  creditedUsd: number | null;
  walletBalance: number;
  message: string | null;
}

interface ConfirmedTransfer {
  asset: "TRX" | "USDT";
  network: "TRON" | "TRC20";
  amount: string;
  senderAddress: string;
  receiveAddress: string;
  blockNumber: number;
}

export class TronWalletInputError extends Error {}
export class TronWalletConflictError extends Error {}
export class TronNetworkUnavailableError extends Error {}
export class TronConfigurationError extends Error {}

function asRecord(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object"
    ? value as JsonRecord
    : undefined;
}

function isTronAddress(value: unknown): value is string {
  return typeof value === "string" && TronWeb.isAddress(value);
}

function normalizeHexAddress(value: string): string {
  const hex = value.toLowerCase().replace(/^0x/, "");
  return hex.startsWith("41") && hex.length === 42 ? hex.slice(2) : hex;
}

function sameAddressHex(left: string, right: string): boolean {
  try {
    return normalizeHexAddress(TronWeb.address.toHex(left)) ===
      normalizeHexAddress(TronWeb.address.toHex(right));
  } catch {
    return false;
  }
}

function configuredReceiveAddress(): string | null {
  return isTronAddress(TRC20_RECEIVE_ADDRESS)
    ? TRC20_RECEIVE_ADDRESS
    : null;
}

export async function getTronWalletDepositDetails(): Promise<TronWalletDepositDetails> {
  const receiveAddress = configuredReceiveAddress();
  if (!receiveAddress) {
    throw new TronConfigurationError(
      "The CardMarket TRON receiving address is not configured. Do not send funds until it is displayed.",
    );
  }
  return {
    network: "TRON",
    receiveAddress,
  };
}

async function tronGridRequest<T>(
  endpoint: string,
  body: JsonRecord,
): Promise<T | null> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const apiKey = process.env["TRON_GRID_API_KEY"];
  if (apiKey) headers["TRON-PRO-API-KEY"] = apiKey;

  let response: Response;
  try {
    response = await fetch(`${TRON_GRID_URL}${endpoint}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new TronNetworkUnavailableError("The TRON network could not be reached. Please retry shortly.");
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new TronNetworkUnavailableError("The TRON network is temporarily unavailable. Please retry shortly.");
  }
  return asRecord(await response.json()) as T | null;
}

function parsePositiveInteger(value: unknown, label: string): bigint {
  const normalized = typeof value === "number" && Number.isSafeInteger(value)
    ? String(value)
    : typeof value === "string"
      ? value
      : "";
  if (!/^(?:\d+|0x[0-9a-f]+)$/i.test(normalized)) {
    throw new TronWalletInputError(`${label} is invalid.`);
  }
  const parsed = BigInt(normalized);
  if (parsed <= 0n) {
    throw new TronWalletInputError(`${label} is invalid.`);
  }
  return parsed;
}

function parseAmount(rawAmount: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = rawAmount / base;
  const fraction = (rawAmount % base).toString().padStart(decimals, "0");
  return `${whole}.${fraction}`.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

function decimalParts(value: string): { coefficient: bigint; scale: number } {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) {
    throw new TronWalletInputError("The TRON transfer amount is invalid.");
  }
  const [whole, fraction = ""] = normalized.split(".");
  return {
    coefficient: BigInt(`${whole}${fraction}`),
    scale: fraction.length,
  };
}

function normalizePositiveAmount(value: string): string {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(normalized)) {
    throw new TronWalletInputError("Enter a valid amount with up to 6 decimal places.");
  }
  const [whole = "0", fraction = ""] = normalized.split(".");
  const coefficient = BigInt(`${whole}${fraction}`);
  if (coefficient <= 0n) {
    throw new TronWalletInputError("The transfer amount must be greater than zero.");
  }
  const cleanWhole = BigInt(whole).toString();
  const cleanFraction = fraction.replace(/0+$/, "");
  return cleanFraction ? `${cleanWhole}.${cleanFraction}` : cleanWhole;
}

function meetsMinimumUsdValue(amount: string, usdRate: string): boolean {
  const amountParts = decimalParts(amount);
  const rateParts = decimalParts(usdRate);
  const scale = amountParts.scale + rateParts.scale;
  return amountParts.coefficient * rateParts.coefficient >=
    15n * 10n ** BigInt(scale);
}

export function validateSubmittedDeposit(
  selectedAsset: "TRX" | "USDT",
  submittedAmount: string,
  actualAsset: "TRX" | "USDT",
  actualAmount: string,
  usdRate: string,
): void {
  if (selectedAsset !== actualAsset) {
    throw new TronWalletInputError("The selected asset does not match this transaction.");
  }
  if (normalizePositiveAmount(submittedAmount) !== normalizePositiveAmount(actualAmount)) {
    throw new TronWalletInputError("The amount entered does not match the confirmed transfer.");
  }
  if (!meetsMinimumUsdValue(actualAmount, usdRate)) {
    throw new TronWalletInputError("Deposits must be worth at least 15 USDT ($15 USD equivalent).");
  }
}

export function convertCryptoToUsd(amount: string, rate: string): string {
  const amountParts = decimalParts(amount);
  const rateParts = decimalParts(rate);
  if (amountParts.coefficient <= 0n || rateParts.coefficient <= 0n) {
    throw new TronWalletInputError("Deposit amount and exchange rate must be greater than zero.");
  }
  const denominator = 10n ** BigInt(amountParts.scale + rateParts.scale);
  const numerator = amountParts.coefficient * rateParts.coefficient * 100n;
  const cents = (numerator + denominator / 2n) / denominator;
  if (cents > 99_999_999_999_999n) {
    throw new TronWalletInputError("The deposit exceeds the supported wallet balance range.");
  }
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

async function getTrxUsdRate(): Promise<string> {
  let response: Response;
  try {
    response = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=tron&vs_currencies=usd",
      { signal: AbortSignal.timeout(10_000), cache: "no-store" },
    );
  } catch {
    throw new TronNetworkUnavailableError("TRX pricing is temporarily unavailable. Please retry shortly.");
  }
  if (!response.ok) {
    throw new TronNetworkUnavailableError("TRX pricing is temporarily unavailable. Please retry shortly.");
  }
  const body: unknown = await response.json();
  const price = asRecord(asRecord(body)?.["tron"])?.["usd"];
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
    throw new TronNetworkUnavailableError("TRX pricing returned an invalid value. Please retry shortly.");
  }
  return price.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}

function requireAddress(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new TronWalletInputError(`The ${label} address is missing.`);
  }
  try {
    const address = TronWeb.address.fromHex(value);
    if (isTronAddress(address)) return address;
  } catch {
    // Return the same validation error for malformed base58 and hex values.
  }
  throw new TronWalletInputError(`The ${label} address is invalid.`);
}

export function parseConfirmedTransfer(
  transaction: TronTransaction,
  info: TronTransactionInfo,
  expectedReceiveAddress: string,
): ConfirmedTransfer | null {
  const blockNumber = info.blockNumber;
  if (
    typeof blockNumber !== "number" ||
    !Number.isSafeInteger(blockNumber) ||
    blockNumber <= 0
  ) {
    return null;
  }
  if (info.receipt?.result?.toUpperCase() === "FAILED") {
    throw new TronWalletInputError("This transaction failed on the TRON network.");
  }
  if (!Array.isArray(transaction.raw_data?.contract)) {
    throw new TronWalletInputError("The confirmed transaction has no supported transfer.");
  }
  if (transaction.raw_data.contract.length !== 1) {
    throw new TronWalletInputError("Only a single TRON payment transfer is supported.");
  }

  const contract = transaction.raw_data.contract[0];
  const value = contract.parameter?.value ?? {};
  if (contract.type === "TransferContract") {
    const senderAddress = requireAddress(value["owner_address"], "sender");
    const receiveAddress = requireAddress(value["to_address"], "receiving");
    const rawAmount = parsePositiveInteger(value["amount"], "TRX transfer amount");
    if (!sameAddressHex(receiveAddress, expectedReceiveAddress)) {
      throw new TronWalletInputError("This transaction was sent to a different receiving address.");
    }
    return {
      asset: "TRX",
      network: "TRON",
      amount: parseAmount(rawAmount, 6),
      senderAddress,
      receiveAddress,
      blockNumber,
    };
  }

  if (contract.type !== "TriggerSmartContract") {
    throw new TronWalletInputError("Only TRX or USDT TRC20 transfers are supported.");
  }
  const tokenContract = value["contract_address"];
  const calldata = value["data"];
  const senderHex = value["owner_address"];
  if (
    typeof tokenContract !== "string" ||
    typeof senderHex !== "string" ||
    typeof calldata !== "string" ||
    normalizeHexAddress(tokenContract) !== normalizeHexAddress(TRON_USDT_CONTRACT_HEX)
  ) {
    throw new TronWalletInputError("Only the official USDT TRC20 contract is supported.");
  }
  const data = calldata.toLowerCase().replace(/^0x/, "");
  if (!/^a9059cbb[0-9a-f]{128}$/.test(data)) {
    throw new TronWalletInputError("Only standard USDT TRC20 transfers are supported.");
  }

  const senderAddress = requireAddress(senderHex, "sender");
  const recipientHex = `41${data.slice(32, 72)}`;
  const receiveAddress = requireAddress(recipientHex, "receiving");
  const rawAmount = parsePositiveInteger(`0x${data.slice(72, 136)}`, "USDT transfer amount");
  if (!sameAddressHex(receiveAddress, expectedReceiveAddress)) {
    throw new TronWalletInputError("This transaction was sent to a different receiving address.");
  }

  const expectedContract = normalizeHexAddress(TRON_USDT_CONTRACT_HEX);
  const expectedSender = normalizeHexAddress(TronWeb.address.toHex(senderAddress));
  const expectedRecipient = normalizeHexAddress(TronWeb.address.toHex(expectedReceiveAddress));
  const matchingTransferEvent = (info.log ?? []).some((log) => {
    if (
      typeof log.address !== "string" ||
      normalizeHexAddress(log.address) !== expectedContract ||
      !Array.isArray(log.topics) ||
      log.topics[0]?.toLowerCase().replace(/^0x/, "") !== TRC20_TRANSFER_TOPIC ||
      typeof log.data !== "string"
    ) {
      return false;
    }
    const topicFrom = log.topics[1]?.toLowerCase().replace(/^0x/, "");
    const topicTo = log.topics[2]?.toLowerCase().replace(/^0x/, "");
    const eventAmount = log.data.toLowerCase().replace(/^0x/, "");
    try {
      return topicFrom?.slice(-40) === expectedSender.slice(-40) &&
        topicTo?.slice(-40) === expectedRecipient.slice(-40) &&
        BigInt(`0x${eventAmount}`) === rawAmount;
    } catch {
      return false;
    }
  });
  if (info.receipt?.result?.toUpperCase() !== "SUCCESS" || !matchingTransferEvent) {
    return null;
  }

  return {
    asset: "USDT",
    network: "TRC20",
    amount: parseAmount(rawAmount, 6),
    senderAddress,
    receiveAddress,
    blockNumber,
  };
}

async function getConfirmedTransfer(
  transactionId: string,
  receiveAddress: string,
): Promise<ConfirmedTransfer | null> {
  const [transaction, info] = await Promise.all([
    tronGridRequest<TronTransaction>("/walletsolidity/gettransactionbyid", {
      value: transactionId,
    }),
    tronGridRequest<TronTransactionInfo>("/walletsolidity/gettransactioninfobyid", {
      value: transactionId,
    }),
  ]);
  if (!transaction || !info) return null;
  if (
    transaction.txID &&
    transaction.txID.toLowerCase() !== transactionId.toLowerCase()
  ) {
    throw new TronWalletInputError("The TRON network returned a different transaction.");
  }
  if (info.id && info.id.toLowerCase() !== transactionId.toLowerCase()) {
    throw new TronWalletInputError("The TRON network returned details for a different transaction.");
  }
  return parseConfirmedTransfer(transaction, info, receiveAddress);
}

async function walletBalance(userId: string): Promise<string> {
  const result = await pool.query<{ balance: string }>(
    "SELECT balance::text FROM wallets WHERE user_id = $1",
    [userId],
  );
  if (!result.rowCount) {
    throw new Error("Wallet not found for confirmed TRON deposit.");
  }
  return result.rows[0].balance;
}

function creditedResult(
  transfer: Pick<ConfirmedTransfer, "asset" | "network" | "amount">,
  transactionId: string,
  creditedUsd: string,
  balance: string,
  message = "Confirmed on TRON and credited to your wallet.",
): TronDepositConfirmation {
  return {
    status: "CREDITED",
    transactionId,
    asset: transfer.asset,
    network: transfer.network,
    amount: transfer.amount,
    creditedUsd: Number(creditedUsd),
    walletBalance: Number(balance),
    message,
  };
}

export async function confirmTronDeposit(
  userId: string,
  rawTransactionId: string,
  selectedAsset: "TRX" | "USDT",
  submittedAmount: string,
): Promise<TronDepositConfirmation> {
  const transactionId = rawTransactionId.toLowerCase();
  const receiveAddress = configuredReceiveAddress();
  if (!receiveAddress) {
    throw new TronConfigurationError("TRON deposits are not configured with a valid receiving address.");
  }

  const previousResult = await pool.query<{
    user_id: string;
    asset: "TRX" | "USDT";
    network: "TRON" | "TRC20";
    deposit_amount: string;
    credited_usd: string;
  }>(
    `SELECT user_id, asset, network, deposit_amount::text, credited_usd::text
     FROM tron_deposits
     WHERE transaction_id = $1`,
    [transactionId],
  );
  const previous = previousResult.rows[0];
  if (previous) {
    if (previous.user_id !== userId) {
      throw new TronWalletConflictError("This transaction hash has already been used.");
    }
    return creditedResult(
      {
        asset: previous.asset,
        network: previous.network,
        amount: previous.deposit_amount,
      },
      transactionId,
      previous.credited_usd,
      await walletBalance(userId),
      "This transaction hash was already credited and cannot be used again.",
    );
  }

  const normalizedSubmittedAmount = normalizePositiveAmount(submittedAmount);
  if (
    selectedAsset === "USDT" &&
    !meetsMinimumUsdValue(normalizedSubmittedAmount, "1")
  ) {
    throw new TronWalletInputError("The minimum USDT deposit is 15 USDT.");
  }

  const transfer = await getConfirmedTransfer(transactionId, receiveAddress);
  if (!transfer) {
    return {
      status: "PENDING",
      transactionId,
      asset: null,
      network: null,
      amount: null,
      creditedUsd: null,
      walletBalance: Number(await walletBalance(userId)),
      message: "Waiting for the transfer to be confirmed on TRON. This page will check again automatically.",
    };
  }

  const exchangeRate = transfer.asset === "USDT" ? "1" : await getTrxUsdRate();
  validateSubmittedDeposit(
    selectedAsset,
    submittedAmount,
    transfer.asset,
    transfer.amount,
    exchangeRate,
  );
  const creditedUsd = convertCryptoToUsd(transfer.amount, exchangeRate);

  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    const inserted = await connection.query(
      `INSERT INTO tron_deposits (
         transaction_id, user_id, asset, network, sender_address, receive_address,
         deposit_amount, usd_exchange_rate, credited_usd, block_number
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (transaction_id) DO NOTHING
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
        "SELECT user_id FROM tron_deposits WHERE transaction_id = $1 FOR UPDATE",
        [transactionId],
      );
      if (existing.rows[0]?.user_id !== userId) {
        throw new TronWalletConflictError("This transaction hash has already been used.");
      }
      const balance = await connection.query<{ balance: string }>(
        "SELECT balance::text FROM wallets WHERE user_id = $1",
        [userId],
      );
      if (!balance.rowCount) {
        throw new Error("Wallet not found for confirmed TRON deposit.");
      }
      await connection.query("COMMIT");
      return creditedResult(
        transfer,
        transactionId,
        creditedUsd,
        balance.rows[0].balance,
        "This transaction hash was already credited and cannot be used again.",
      );
    }

    const wallet = await connection.query<{ balance: string }>(
      `UPDATE wallets
       SET balance = balance + $1::numeric, updated_at = NOW()
       WHERE user_id = $2
       RETURNING balance::text`,
      [creditedUsd, userId],
    );
    if (!wallet.rowCount) {
      throw new Error("Wallet not found for confirmed TRON deposit.");
    }
    await connection.query(
      `INSERT INTO wallet_ledger
         (id, user_id, entry_type, crypto_currency, gross_amount, fee_amount, net_amount)
       VALUES ($1, $2, 'DEPOSIT', $3, $4, 0, $4)`,
      [
        randomUUID(),
        userId,
        transfer.asset === "USDT" ? "USDT-TRC20" : "TRX",
        creditedUsd,
      ],
    );
    await connection.query("COMMIT");
    return creditedResult(transfer, transactionId, creditedUsd, wallet.rows[0].balance);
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

export const tronWalletConstants = {
  usdtContractAddress: TRON_USDT_CONTRACT_ADDRESS,
};