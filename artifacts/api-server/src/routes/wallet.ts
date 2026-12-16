import { Router, type IRouter } from "express";
import {
  ConfirmCryptoDepositBody,
  ConfirmCryptoDepositResponse,
  ConfirmTronDepositBody,
  ConfirmTronDepositResponse,
  GetWalletDepositDetailsResponse,
} from "@workspace/api-zod";
import {
  confirmTronDeposit,
  TronConfigurationError,
  TronNetworkUnavailableError,
  TronWalletConflictError,
  TronWalletInputError,
} from "../lib/tron-wallet-service";
import {
  confirmCryptoDeposit,
  CryptoDepositConflictError,
  CryptoDepositInputError,
  CryptoDepositUnavailableError,
  getCryptoDepositDetails,
} from "../lib/crypto-deposit-service";
import {
  getAuthenticatedUser,
  requireMemberAuth,
} from "../middlewares/auth-session";

const router: IRouter = Router();

router.get("/wallet/deposit-details", requireMemberAuth, async (_req, res): Promise<void> => {
  try {
    const details = getCryptoDepositDetails();
    res.status(200).json(GetWalletDepositDetailsResponse.parse(details));
  } catch (error) {
    _req.log.error({ err: error }, "Could not load crypto deposit details");
    res.status(500).json({ message: "Crypto deposit details could not be loaded." });
  }
});

router.post("/wallet/deposits/confirm", requireMemberAuth, async (req, res): Promise<void> => {
  const parsed = ConfirmCryptoDepositBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Enter a valid transaction ID, asset, network, and amount." });
    return;
  }
  try {
    const result = await confirmCryptoDeposit(
      getAuthenticatedUser(req).id,
      parsed.data.transactionId,
      parsed.data.asset,
      parsed.data.network,
      parsed.data.amount,
    );
    res.status(200).json(ConfirmCryptoDepositResponse.parse(result));
  } catch (error) {
    if (error instanceof CryptoDepositInputError || error instanceof TronWalletInputError) {
      res.status(400).json({ message: error.message });
      return;
    }
    if (error instanceof CryptoDepositConflictError || error instanceof TronWalletConflictError) {
      res.status(409).json({ message: error.message });
      return;
    }
    if (
      error instanceof CryptoDepositUnavailableError ||
      error instanceof TronNetworkUnavailableError ||
      error instanceof TronConfigurationError
    ) {
      res.status(503).json({ message: error.message });
      return;
    }
    req.log.error({ err: error }, "Could not confirm crypto deposit");
    res.status(500).json({ message: "Deposit confirmation could not be completed." });
  }
});

router.post("/wallet/tron/deposits/confirm", requireMemberAuth, async (req, res): Promise<void> => {
  const parsed = ConfirmTronDepositBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Enter a valid TRON transaction ID." });
    return;
  }
  try {
    const result = await confirmTronDeposit(
      getAuthenticatedUser(req).id,
      parsed.data.transactionId,
      parsed.data.asset,
      parsed.data.amount,
    );
    res.status(200).json(ConfirmTronDepositResponse.parse(result));
  } catch (error) {
    if (error instanceof TronWalletInputError) {
      res.status(400).json({ message: error.message });
      return;
    }
    if (error instanceof TronWalletConflictError) {
      res.status(409).json({ message: error.message });
      return;
    }
    if (
      error instanceof TronNetworkUnavailableError ||
      error instanceof TronConfigurationError
    ) {
      res.status(503).json({ message: error.message });
      return;
    }
    req.log.error({ err: error }, "Could not confirm TRON deposit");
    res.status(500).json({ message: "Deposit confirmation could not be completed." });
  }
});

export default router;