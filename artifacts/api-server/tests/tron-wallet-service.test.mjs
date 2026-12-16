import assert from "node:assert/strict";
import test from "node:test";
import { TronWeb } from "tronweb";
import {
  convertCryptoToUsd,
  parseConfirmedTransfer,
  tronWalletConstants,
  validateSubmittedDeposit,
} from "../src/lib/tron-wallet-service.ts";

const receiveAddress = "TYCNbBzTVidk3EMsFkrcU6xTeoherZcfh9";
const senderAddress = TronWeb.address.fromHex(`41${"1".repeat(40)}`);
const usdtContractAddress = tronWalletConstants.usdtContractAddress;
const transferTopic =
  "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

test("credits TRX transfers sent from any valid wallet to the configured address", () => {
  const result = parseConfirmedTransfer(
    {
      txID: "a".repeat(64),
      raw_data: {
        contract: [{
          type: "TransferContract",
          parameter: {
            value: {
              owner_address: TronWeb.address.toHex(senderAddress),
              to_address: TronWeb.address.toHex(receiveAddress),
              amount: "1250000",
            },
          },
        }],
      },
    },
    { blockNumber: 123, receipt: { result: "SUCCESS" } },
    receiveAddress,
  );

  assert.deepEqual(result, {
    asset: "TRX",
    network: "TRON",
    amount: "1.25",
    senderAddress,
    receiveAddress,
    blockNumber: 123,
  });
});

test("accepts only the official USDT TRC20 contract and matching transfer event", () => {
  const contractHex = TronWeb.address.toHex(usdtContractAddress);
  assert.equal(contractHex, "41a614f803b6fd780986a42c78ec9c7f77e6ded13c");
  const senderHex = TronWeb.address.toHex(senderAddress);
  const receiveHex = TronWeb.address.toHex(receiveAddress);
  const rawAmount = 1_250_000n;
  const addressArgument = receiveHex.slice(2).padStart(64, "0");
  const amountArgument = rawAmount.toString(16).padStart(64, "0");
  const topicAddress = (hex) => `0x${hex.slice(2).padStart(64, "0")}`;

  const result = parseConfirmedTransfer(
    {
      txID: "b".repeat(64),
      raw_data: {
        contract: [{
          type: "TriggerSmartContract",
          parameter: {
            value: {
              owner_address: senderHex,
              contract_address: contractHex,
              data: `a9059cbb${addressArgument}${amountArgument}`,
            },
          },
        }],
      },
    },
    {
      blockNumber: 456,
      receipt: { result: "SUCCESS" },
      log: [{
        address: contractHex.slice(2),
        topics: [
          `0x${transferTopic}`,
          topicAddress(senderHex),
          topicAddress(receiveHex),
        ],
        data: amountArgument,
      }],
    },
    receiveAddress,
  );

  assert.deepEqual(result, {
    asset: "USDT",
    network: "TRC20",
    amount: "1.25",
    senderAddress,
    receiveAddress,
    blockNumber: 456,
  });
});

test("rejects transfers to a different address and failed transactions", () => {
  const transaction = {
    raw_data: {
      contract: [{
        type: "TransferContract",
        parameter: {
          value: {
            owner_address: TronWeb.address.toHex(senderAddress),
            to_address: TronWeb.address.toHex(senderAddress),
            amount: "1000000",
          },
        },
      }],
    },
  };
  assert.throws(
    () => parseConfirmedTransfer(
      transaction,
      { blockNumber: 123 },
      receiveAddress,
    ),
    /different receiving address/,
  );
  assert.throws(
    () => parseConfirmedTransfer(
      transaction,
      { blockNumber: 123, receipt: { result: "FAILED" } },
      receiveAddress,
    ),
    /failed on the TRON network/,
  );
});

test("converts crypto amounts to USD with integer rounding", () => {
  assert.equal(convertCryptoToUsd("0.5", "3.14"), "1.57");
  assert.equal(convertCryptoToUsd("15", "1"), "15.00");
  assert.equal(convertCryptoToUsd("0.005", "1"), "0.01");
  assert.equal(convertCryptoToUsd("0.0049", "1"), "0.00");
});

test("rejects invalid and out-of-range USD conversions", () => {
  assert.throws(() => convertCryptoToUsd("1e-8", "10"), /invalid/i);
  assert.throws(() => convertCryptoToUsd("0", "10"), /greater than zero/);
  assert.throws(
    () => convertCryptoToUsd("100000000000000", "100"),
    /supported wallet balance range/,
  );
});

test("validates the submitted asset and amount and enforces a 15 USDT minimum", () => {
  assert.doesNotThrow(() =>
    validateSubmittedDeposit("USDT", "15.000000", "USDT", "15", "1"),
  );
  assert.doesNotThrow(() =>
    validateSubmittedDeposit("TRX", "5", "TRX", "5.0", "3"),
  );
  assert.throws(
    () => validateSubmittedDeposit("USDT", "14.999999", "USDT", "14.999999", "1"),
    /at least 15 USDT/i,
  );
  assert.throws(
    () => validateSubmittedDeposit("TRX", "4.999999", "TRX", "5", "3"),
    /amount entered does not match/i,
  );
  assert.throws(
    () => validateSubmittedDeposit("USDT", "15", "TRX", "15", "1"),
    /selected asset does not match/i,
  );
  assert.throws(
    () => validateSubmittedDeposit("TRX", "5", "TRX", "5", "2.999999"),
    /at least 15 USDT/i,
  );
});