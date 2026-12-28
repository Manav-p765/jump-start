// Booking model — one document per paid (or attempted) counselling session.
//
// The student picks a date. slotLabel stays empty until the team sets the
// time in the admin; slotStart is the start of that IST day until then, and
// the exact start of the session afterwards.
import mongoose from "mongoose";

const bookingSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    slotStart: { type: Date, required: true, index: true },
    slotDate: { type: String, default: "" }, // "YYYY-MM-DD", IST
    slotLabel: { type: String, default: "" }, // "03:00 PM"; "" = not set yet

    status: {
      type: String,
      enum: ["reserved", "booked", "expired", "cancelled"],
      default: "reserved",
      index: true,
    },

    reservedAt: { type: Date, default: Date.now },

    // --- Gateway ------------------------------------------------------
    // orderId is assigned when the reservation is created; paymentId only
    // once a payment succeeds. Both sparse-unique so unpaid reservations'
    // nulls do not collide.
    razorpayOrderId: {
      type: String,
      default: null,
      unique: true,
      sparse: true,
      index: true,
    },
    // Deliberately NO `default: null`. A sparse index skips documents where
    // the field is ABSENT, but an explicit null is a value and IS indexed —
    // so a default made every unpaid reservation insert null, and the second
    // one collided with E11000 on the duplicate null. That surfaced as a 500
    // and masked the real slot-conflict 409. Left unset here; only assigned
    // once a real payment id exists (bookingService.confirmBookingPaid).
    razorpayPaymentId: {
      type: String,
      unique: true,
      sparse: true,
    },
    receipt: { type: String, default: null },
    amount: { type: Number, required: true }, // paise
    currency: { type: String, default: "INR" },
    notes: { type: mongoose.Schema.Types.Mixed, default: {} },

    // --- Session ------------------------------------------------------
    // One type today; the field exists so adding phone/in-person later is a
    // data change rather than a migration.
    sessionType: { type: String, default: "video" },
    // Snapshotted from config at reservation time, so editing the configured
    // duration never rewrites history.
    durationMinutes: { type: Number, required: true },

    // --- Webhook audit trail -------------------------------------------
    // Mirrors Payment. A FULL processed refund cancels the booking and
    // frees the slot (bookingService.cancelBookingForRefund); a partial
    // one is recorded only.
    refundId: { type: String, default: null },
    refundStatus: { type: String, default: null },
    refundedAt: { type: Date, default: null },
    // PAISE, running total of processed refunds. Same rules as Payment.
    refundAmount: { type: Number, default: null },
    processedRefundIds: { type: [String], default: [] },
    // Set when the booking is cancelled. cancelReason "refunded" marks a
    // cancellation caused by a full refund.
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: null },
    webhookEventsSeen: { type: [String], default: [] },
    failureReason: { type: String, default: null },
  },
  { timestamps: true }
);

export default mongoose.model("Booking", bookingSchema);
