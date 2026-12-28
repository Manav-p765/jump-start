import express from "express";
import {
  register,
  login,
  socialLogin,
  forgotPassword,
  resetPassword,
} from "../controllers/authController.js";
import {
  forgotPasswordEmailLimiter,
  forgotPasswordIpLimiter,
  loginAccountLimiter,
  loginIpLimiter,
  registerLimiter,
  resetPasswordLimiter,
  socialLoginLimiter,
} from "../middleware/rateLimit.js";

const router = express.Router();

router.post("/register", registerLimiter, register);
router.post("/login", loginIpLimiter, loginAccountLimiter, login);
router.post("/social-login", socialLoginLimiter, socialLogin);
router.post(
  "/forgot-password",
  forgotPasswordIpLimiter,
  forgotPasswordEmailLimiter,
  forgotPassword
);
router.post("/reset-password", resetPasswordLimiter, resetPassword);

export default router;
