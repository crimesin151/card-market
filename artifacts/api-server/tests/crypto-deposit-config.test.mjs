import assert from "node:assert/strict";
import test from "node:test";
import { GetWalletDepositDetailsResponse } from "@workspace/api-zod";
import { getCryptoDepositDetails } from "../src/lib/crypto-deposit-service.ts";

test("deposit details expose the configured assets and validate against the API contract", () => {
  const details = GetWalletDepositDetailsResponse.parse(getCryptoDepositDetails());
  assert.deepEqual(
    details.assets.map(({ asset, network, address }) => ({ asset, network, address })),
    [
      { asset: "BTC", network: "BITCOIN", address: "1F3RnuN7iqPvFgCMmJzqJWpQn9vHvMRvgU" },
      { asset: "USDT", network: "BEP20", address: "0x5005e5f4ce5906f4f1df60442d98f60ad13e10e0" },
      { asset: "USDT", network: "TRC20", address: "TP9Dh8zX9XJHTQ7DjJvnXhPLy8gdYog2Gt" },
      { asset: "USDT", network: "ERC20", address: "0x5005e5f4ce5906f4f1df60442d98f60ad13e10e0" },
      { asset: "ETH", network: "ETHEREUM", address: "0x5005e5f4ce5906f4f1df60442d98f60ad13e10e0" },
      { asset: "LTC", network: "LITECOIN", address: "LNjvVbMXP5WRmPuHgsePapHwmqm1Dyqckg" },
      { asset: "SOL", network: "SOLANA", address: "B42DMsKxJUfCwWKAW7b3bVjroXRJzx3985FcRMn7BdHH" },
    ],
  );
});
