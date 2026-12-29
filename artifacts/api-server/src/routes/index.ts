import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import authRouter from "./auth.js";
import transcriptionRouter from "./transcription.js";
import usageRouter from "./usage.js";
import feedbackRouter from "./feedback.js";
import adminRouter from "./admin.js";
import adminSecurityRouter from "./admin-security.js";
import translateRouter from "./translate.js";
import stripeRouter from "./stripe.js";
import paymentsRouter from "./payments.js";
import paddleRouter from "./paddle.js";
import supportRouter from "./support.js";
import glossaryRouter from "./glossary.js";
import sonioxXPolishRouter from "./soniox-x-polish.js";
import terminologyRouter from "./terminology.js";
import referralsRouter from "./referrals.js";
import shareRouter from "./share.js";
import emailPreferencesRouter from "./email-preferences.js";
/** Marketing Reel Creator only — isolated from workspace Soniox / translate. */
import reelBuilderRouter from "./reel-builder.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/reel-builder", reelBuilderRouter);
router.use("/transcription", transcriptionRouter);
router.use("/usage", usageRouter);
router.use("/feedback", feedbackRouter);
router.use("/admin/security", adminSecurityRouter);
router.use("/admin", adminRouter);
router.use("/translate", translateRouter);
router.use("/stripe", stripeRouter);
router.use("/payments", paymentsRouter);
router.use("/payments", paddleRouter);
router.use("/support", supportRouter);
router.use("/glossary", glossaryRouter);
router.use("/soniox-x", sonioxXPolishRouter);
router.use("/terminology", terminologyRouter);
router.use("/referrals", referralsRouter);
router.use("/share", shareRouter);
router.use("/email-preferences", emailPreferencesRouter);

export default router;
