import crypto from "crypto";
import jwt from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";
import User from "../models/User.js";
import { isReservedAdminEmail } from "../utils/adminBootstrap.js";
import {
  sendPasswordResetEmail,
  sendWelcomeEmail,
} from "../services/emailService.js";

const RESET_TTL_MS = 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isText = (value) => typeof value === "string" && value.trim() !== "";
const hashResetToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

const googleClientIds = (process.env.GOOGLE_CLIENT_ID || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

const googleClient = googleClientIds.length > 0 ? new OAuth2Client() : null;

// Prompt-9 Fix 1: include the user's Jumpstart ID in the JWT payload
// alongside the Mongo id. Lets request handlers and middleware read
// the human-readable id without a DB hit. The id (Mongo _id) remains
// the canonical authentication subject — jumpstartId is informational.
export const signToken = (id, jumpstartId = "") =>
  jwt.sign({ id, jumpstartId }, process.env.JWT_SECRET, { expiresIn: "7d" });

// POST /api/v1/user/auth/register
export const register = async (req, res) => {
  try {
    const { name, email, password, password_confirmation, mobile } = req.body;

    if (!isText(name) || !isText(email) || !isText(password)) {
      return res.status(400).json({
        success: false,
        message: "Name, email and password are required",
      });
    }

    if (!EMAIL_RE.test(email.trim())) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address",
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 6 characters",
      });
    }

    if (password !== password_confirmation) {
      return res.status(400).json({
        success: false,
        message: "Passwords do not match",
      });
    }

    const existing = await User.findOne({ email: email.toLowerCase().trim() });
    if (existing || isReservedAdminEmail(email)) {
      return res.status(400).json({
        success: false,
        message: "User with this email already exists",
      });
    }

    const user = await User.create({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      password,
      mobile: (mobile || "").toString().trim(),
      // Signup signs the user in (token below), so it counts as a login.
      lastLoginAt: new Date(),
    });

    // Fire-and-forget: a mail failure must never fail the signup.
    sendWelcomeEmail(user);

    // Prompt-9 Fix 1: surface the freshly-assigned Jumpstart ID in the
    // signup response so the frontend can show it on a welcome screen
    // without waiting for the first login round-trip.
    return res.status(201).json({
      success: true,
      message: "Signup successful!",
      data: {
        jumpstartId: user.jumpstartId || "",
        // Same shape as login. Without a session here, new users landed on
        // an empty login form and signed up again with a second email.
        user: user.toAuthJSON(),
        auth_token: signToken(user._id, user.jumpstartId || ""),
      },
    });
  } catch (err) {
    // Two signups for the same email at once: the unique index stops one.
    if (err?.code === 11000 && err?.keyPattern?.email) {
      return res.status(400).json({
        success: false,
        message: "User with this email already exists",
      });
    }
    console.error("Register error:", err);
    res.status(500).json({
      success: false,
      message: err.message || "Signup failed",
    });
  }
};

// POST /api/v1/user/auth/login
export const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!isText(email) || !isText(password)) {
      return res.status(400).json({
        success: false,
        msg: "Email and password are required",
      });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user) {
      return res.status(401).json({
        success: false,
        msg: "Invalid email or password",
      });
    }

    if (!user.password) {
      return res.status(401).json({
        success: false,
        msg: "Please sign in with Google",
      });
    }

    const match = await user.comparePassword(password);
    if (!match) {
      return res.status(401).json({
        success: false,
        msg: "Invalid email or password",
      });
    }

    if (user.isSuspended) {
      return res.status(403).json({
        success: false,
        msg: "Your account is suspended. Please contact support.",
      });
    }

    user.lastLoginAt = new Date();
    await user.save();

    const token = signToken(user._id, user.jumpstartId || "");
    const userObj = user.toAuthJSON();

    return res.status(200).json({
      success: true,
      data: {
        user: userObj,
        auth_token: token,
      },
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({
      success: false,
      msg: err.message || "Login failed",
    });
  }
};

// POST /api/v1/user/auth/social-login
export const socialLogin = async (req, res) => {
  try {
    const { provider, token: idToken } = req.body;

    if (provider !== "google" || !isText(idToken)) {
      return res.status(400).json({
        success: false,
        msg: "Provider and token are required",
      });
    }

    if (!googleClient) {
      return res.status(503).json({
        success: false,
        msg: "Google login is not configured",
      });
    }

    const ticket = await googleClient.verifyIdToken({
      idToken,
      audience: googleClientIds,
    });
    const payload = ticket.getPayload();
    const googleId = payload.sub;
    const email = (payload.email || "").toLowerCase();
    const name = payload.name || payload.email || "User";
    const avatar = payload.picture || null;

    if (!email) {
      return res.status(400).json({
        success: false,
        msg: "Google account must have an email",
      });
    }

    // An unverified address must not open someone else's account.
    if (payload.email_verified !== true) {
      return res.status(400).json({
        success: false,
        msg: "Please verify your Google email address first",
      });
    }

    // The linked account wins; an email match is only the fallback.
    let user =
      (await User.findOne({ googleId })) || (await User.findOne({ email }));

    if (user) {
      if (user.isSuspended) {
        return res.status(403).json({
          success: false,
          msg: "Your account is suspended. Please contact support.",
        });
      }

      const linked = user.googleId === googleId;
      // Already linked accounts are checked too: older versions linked Google
      // without clearing a password set by someone else.
      if (
        user.email === email &&
        !user.emailVerifiedAt &&
        (user.password || (user.googleId && !linked))
      ) {
        // Whoever created this account never proved they own the address;
        // the person signing in now has. Drop the old credentials and
        // sessions so the first one cannot keep access.
        user.password = null;
        user.googleId = null;
        user.passwordChangedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
      }
      if (!user.googleId) {
        user.googleId = googleId;
        user.avatar = avatar;
        if (!user.name) user.name = name;
      }
      if (user.email === email) user.emailVerifiedAt ||= new Date();
    } else {
      user = await User.create({
        name,
        email,
        googleId,
        avatar,
        password: null,
        emailVerifiedAt: new Date(),
      });

      // First Google sign-in is this user's signup.
      sendWelcomeEmail(user);
    }

    user.lastLoginAt = new Date();
    await user.save();

    const authToken = signToken(user._id, user.jumpstartId || "");
    const userObj = user.toAuthJSON();

    return res.status(200).json({
      success: true,
      data: {
        user: userObj,
        auth_token: authToken,
      },
    });
  } catch (err) {
    console.error("Social login error:", err);

    if (err.message?.includes("Wrong recipient")) {
      return res.status(401).json({
        success: false,
        msg: "Google client ID mismatch. Make sure the frontend and backend use the same Google client ID and that your current origin is allowed in Google Cloud Console.",
      });
    }

    res.status(500).json({
      success: false,
      msg: err.message || "Google login failed",
    });
  }
};

// POST /api/v1/user/auth/forgot-password   Body: { email }
//
// The reply is the same whether or not the account exists, so it cannot be
// used to find out who has one.
export const forgotPassword = async (req, res) => {
  const email = req.body?.email;
  if (!isText(email) || !EMAIL_RE.test(email.trim())) {
    return res
      .status(400)
      .json({ success: false, msg: "Please enter a valid email address" });
  }

  try {
    const token = crypto.randomBytes(32).toString("hex");
    // Google-only accounts are included: the link proves they own the inbox,
    // and it gives them a password as well.
    const user = await User.findOneAndUpdate(
      { email: email.trim().toLowerCase(), isSuspended: { $ne: true } },
      {
        $set: {
          passwordResetHash: hashResetToken(token),
          passwordResetExpiresAt: new Date(Date.now() + RESET_TTL_MS),
        },
      }
    )
      .select("name email")
      .lean();
    if (user) sendPasswordResetEmail(user, token);

    return res.status(200).json({
      success: true,
      msg: "If an account uses this email, a reset link is on its way.",
    });
  } catch (err) {
    return res.status(500).json({ success: false, msg: err.message });
  }
};

// POST /api/v1/user/auth/reset-password   Body: { token, password }
export const resetPassword = async (req, res) => {
  const { token, password } = req.body || {};
  if (!isText(password) || password.length < 6) {
    return res.status(400).json({
      success: false,
      msg: "Password must be at least 6 characters",
    });
  }

  try {
    // Clearing the hash in the same write makes the link single-use.
    const user = isText(token)
      ? await User.findOneAndUpdate(
          {
            passwordResetHash: hashResetToken(token),
            passwordResetExpiresAt: { $gt: new Date() },
            isSuspended: { $ne: true },
          },
          { $unset: { passwordResetHash: 1, passwordResetExpiresAt: 1 } },
          { returnDocument: "after" }
        )
      : null;
    if (!user) {
      return res.status(400).json({
        success: false,
        msg: "This reset link is invalid or has expired. Please request a new one.",
      });
    }

    // First proof of ownership: a Google login attached earlier may belong to
    // someone else. The owner's own is linked again when they next use it.
    if (!user.emailVerifiedAt) {
      user.googleId = null;
      user.emailVerifiedAt = new Date();
    }
    user.password = password; // the save hook also ends every older session
    user.lastLoginAt = new Date();
    await user.save();

    return res.status(200).json({
      success: true,
      data: {
        user: user.toAuthJSON(),
        auth_token: signToken(user._id, user.jumpstartId || ""),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, msg: err.message });
  }
};
