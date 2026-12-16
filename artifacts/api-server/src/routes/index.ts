import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import adminRouter from "./admin";
import sellersRouter from "./sellers";
import vouchersRouter from "./vouchers";
import walletRouter from "./wallet";
import ticketsRouter from "./tickets";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(adminRouter);
router.use(sellersRouter);
router.use(vouchersRouter);
router.use(walletRouter);
router.use(ticketsRouter);

export default router;
