// Counselling booking: the student pays for a date, the team sets the time.
//
// Same Razorpay client, signature check and webhook as package purchases,
// but a paid order gives a session here, so this never touches
// grantPackageEntitlement or the Payment ledger.
import crypto from "crypto";
import { validatePaymentVerification } from "razorpay/dist/utils/razorpay-utils.js";

import { RESULT_PUBLICATION_STATUS } from "../utils/resultApproval.js";

import AssessmentConfig from "../models/AssessmentConfig.js";
import Booking from "../models/Booking.js";
import { getRazorpayClient, getRazorpayKeyId } from "../config/razorpay.js";
import {
  COUNSELLING_NOTE_TYPE,
  SESSION_TYPES,
  bookableRange,
  istInstant,
} from "../config/counselling.js";
import { confirmBookingPaid } from "../services/bookingService.js";

// Same receipt shape as paymentController.buildReceipt — Razorpay caps this
// at 40 chars and requires uniqueness.
const buildReceipt = () =>
  `jc_${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`.slice(
    0,
    40
  );

const getCounsellingConfig = async () => {
  const cfg = await AssessmentConfig.getOrCreateDefault();
  const c = cfg?.counselling || {};
  return {
    fee: Number(c.fee ?? 0), // paise
    durationMinutes: Number(c.durationMinutes ?? 45),
    active: c.active !== false,
  };
};

/**
 * Has this student completed the test?
 *
 * Client-confirmed booking rule: a session may only be booked once the
 * student has actually submitted an assessment. "Submitted" means at least
 * one report has left the not_submitted state — so both a report awaiting
 * admin approval and an already-approved one qualify.
 *
 * Verified against the schema rather than assumed:
 *   path : User.assessmentReports[].publication.status
 *          (models/User.js:584 -> :460 -> resultPublicationSchema :315)
 *   enum : "not_submitted" | "pending_approval" | "approved"
 *          (utils/resultApproval.js RESULT_PUBLICATION_STATUS)
 *   default: "not_submitted"
 *
 * Written as explicit membership in the two qualifying states rather than
 * `!== NOT_SUBMITTED`. Identical today — the enum has exactly three values —
 * but if a fourth ever lands (a "rejected", say), the negative form would
 * silently grant booking rights to it and this form will not.
 *
 * This is the ONE line to change when the rule tightens.
 */
const BOOKING_QUALIFYING_STATUSES = [
  RESULT_PUBLICATION_STATUS.PENDING_APPROVAL,
  RESULT_PUBLICATION_STATUS.APPROVED,
];

export const hasCompletedTest = (user) =>
  Array.isArray(user?.assessmentReports) &&
  user.assessmentReports.some((report) =>
    BOOKING_QUALIFYING_STATUSES.includes(
      // publication defaults to {} on the subdocument, and very old rows may
      // predate it entirely — treat a missing status as not_submitted.
      report?.publication?.status || RESULT_PUBLICATION_STATUS.NOT_SUBMITTED
    )
  );

/**
 * The booking gate. Every booking entry point must call this — today that is
 * POST /reserve, and it runs before anything is swept, ordered, or inserted.
 *
 * @returns {{ allowed: boolean, msg?: string }}
 */
const checkBookingEligibility = (user) => {
  if (!hasCompletedTest(user)) {
    return {
      allowed: false,
      msg: "Complete your test before booking a counselling session.",
    };
  }
  return { allowed: true };
};

/**
 * GET /api/v1/user/counselling/info   (public)
 *
 * Price, length and bookable dates. The booking page shows exactly this, so
 * it can never quote something different from what is charged.
 */
export const getCounsellingInfo = async (_req, res) => {
  try {
    const { fee, durationMinutes, active } = await getCounsellingConfig();
    res.set("Cache-Control", "no-store");
    return res.status(200).json({
      success: true,
      data: { fee, durationMinutes, bookingOpen: active && fee > 0, ...bookableRange() },
    });
  } catch (err) {
    return res.status(500).json({ success: false, msg: err.message });
  }
};

/**
 * POST /api/v1/user/counselling/reserve
 * Body: { slotDate: "YYYY-MM-DD", sessionType }
 */
export const reserveSlot = async (req, res) => {
  try {
    // First, so an ineligible user never causes a Razorpay order to exist.
    const eligibility = checkBookingEligibility(req.user);
    if (!eligibility.allowed) {
      return res.status(403).json({
        success: false,
        error: "TEST_REQUIRED",
        msg: eligibility.msg,
      });
    }

    const { slotDate, sessionType } = req.body || {};
    const slotStart = typeof slotDate === "string" ? istInstant(slotDate) : null;
    const { minDate, maxDate } = bookableRange();
    if (!slotStart || slotDate < minDate || slotDate > maxDate) {
      return res.status(400).json({
        success: false,
        error: "DATE_UNAVAILABLE",
        msg: "Please choose another date.",
      });
    }
    if (!SESSION_TYPES.includes(sessionType)) {
      return res.status(400).json({ success: false, msg: "Please choose a session type." });
    }

    const { fee, durationMinutes, active } = await getCounsellingConfig();
    if (!active || !Number.isFinite(fee) || fee <= 0) {
      return res.status(503).json({
        success: false,
        msg: "Counselling bookings are currently closed.",
      });
    }

    // Guards against paying twice for the same day by mistake.
    if (await Booking.exists({ userId: req.user._id, slotDate, status: "booked" })) {
      return res.status(409).json({
        success: false,
        error: "ALREADY_BOOKED",
        msg: "You already have a session booked on this date.",
      });
    }

    const receipt = buildReceipt();
    const notes = {
      type: COUNSELLING_NOTE_TYPE, // the shared webhook branches on this
      userId: String(req.user.id),
      slotDate,
    };
    const order = await getRazorpayClient().orders.create({
      amount: fee,
      currency: "INR",
      receipt,
      notes,
    });
    const booking = await Booking.create({
      userId: req.user.id,
      slotStart,
      slotDate,
      status: "reserved",
      razorpayOrderId: order.id,
      receipt,
      amount: fee,
      currency: "INR",
      notes,
      sessionType,
      durationMinutes,
    });

    return res.status(201).json({
      success: true,
      data: {
        bookingId: String(booking._id),
        orderId: order.id,
        amount: fee,
        currency: "INR",
        keyId: getRazorpayKeyId(),
        durationMinutes,
        slotDate,
      },
    });
  } catch (err) {
    console.error("[counselling] reserve failed", err?.error?.description || err?.message || err);
    if (String(err.message || "").includes("RAZORPAY_KEY_ID")) {
      return res.status(503).json({ success: false, msg: "Payments are temporarily unavailable." });
    }
    return res.status(500).json({ success: false, msg: err.message || "Failed to start booking" });
  }
};

/**
 * POST /api/v1/user/counselling/verify
 * Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature, bookingId? }
 *
 * bookingId is accepted for symmetry with the client payload but is NOT
 * trusted — the booking is always resolved from the order id.
 */
export const verifyBookingPayment = async (req, res) => {
  const {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature,
  } = req.body || {};

  try {
    if (![orderId, paymentId, signature].every((v) => typeof v === "string" && v)) {
      return res.status(400).json({
        success: false,
        msg: "razorpay_order_id, razorpay_payment_id and razorpay_signature are required",
      });
    }

    // Resolve from OUR row, never from the client — same trust anchor as the
    // package flow's Payment lookup.
    const booking = await Booking.findOne({ razorpayOrderId: orderId });
    if (!booking) {
      return res
        .status(404)
        .json({ success: false, msg: "Booking not found for this order" });
    }
    if (String(booking.userId) !== String(req.user.id)) {
      return res.status(403).json({
        success: false,
        msg: "This booking belongs to another account",
      });
    }

    const secret = String(process.env.RAZORPAY_KEY_SECRET || "").trim();
    if (!secret) {
      return res.status(503).json({
        success: false,
        msg: "RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not set",
      });
    }

    const validSignature = validatePaymentVerification(
      { order_id: orderId, payment_id: paymentId },
      signature,
      secret
    );

    if (!validSignature) {
      booking.failureReason = "signature_verification_failed";
      await booking.save();
      return res
        .status(400)
        .json({ success: false, msg: "Payment signature verification failed" });
    }

    const result = await confirmBookingPaid({
      booking,
      razorpayPaymentId: paymentId,
    });

    if (!result.ok) {
      return res.status(409).json({
        success: false,
        msg:
          result.reason === "cancelled"
            ? "This booking was cancelled."
            : "Booking could not be confirmed.",
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        booked: true,
        alreadyBooked: result.alreadyBooked,
        bookingId: String(booking._id),
        slotDate: booking.slotDate,
        durationMinutes: booking.durationMinutes,
      },
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      msg: err.message || "Failed to verify booking payment",
    });
  }
};
