// Booking lifecycle helpers shared by the counselling controller and the
// Razorpay webhook. Both can confirm the same payment, in either order, so
// every transition here is safe to repeat.
import Booking from "../models/Booking.js";
import User from "../models/User.js";
import { dateLabel } from "../config/counselling.js";
import { sendEmailInBackground } from "./emailService.js";

/**
 * Confirm a paid booking and email the student once.
 *
 * Returns { ok: true, alreadyBooked, booking } or { ok: false, reason }.
 */
export const confirmBookingPaid = async ({ booking, razorpayPaymentId }) => {
  if (!booking) return { ok: false, reason: "not_found" };

  // One conditional write, so only one of /verify and the webhook wins.
  const confirmed = await Booking.findOneAndUpdate(
    { _id: booking._id, status: { $nin: ["booked", "cancelled"] } },
    { $set: { status: "booked", razorpayPaymentId, failureReason: null } },
    { returnDocument: "after" }
  );
  if (!confirmed) {
    const current = await Booking.findById(booking._id);
    return current?.status === "booked"
      ? { ok: true, alreadyBooked: true, booking: current }
      : { ok: false, reason: "cancelled", booking: current };
  }

  const user = await User.findById(confirmed.userId).select("name email").lean();
  if (user?.email) {
    sendEmailInBackground({
      to: user.email,
      name: user.name,
      subject: "Your counselling booking is confirmed",
      heading: "Booking confirmed",
      message:
        `We received your payment for a ${confirmed.durationMinutes}-minute counselling session on ${dateLabel(confirmed.slotDate)}.\n\n` +
        "Our team will email you the time of your session.",
      ctaText: "Go to my dashboard",
      ctaUrl: "/dashboard",
      idempotencyKey: `booking-${confirmed._id}`,
    });
  }
  return { ok: true, alreadyBooked: false, booking: confirmed };
};

/**
 * Cancel a booking after a FULL refund. Idempotent, and a cancelled booking
 * stays cancelled when a late payment.captured arrives.
 *
 * @returns {Promise<boolean>} true when this call cancelled it
 */
export const cancelBookingForRefund = async (bookingId, now = new Date()) => {
  const res = await Booking.updateOne(
    { _id: bookingId, status: { $ne: "cancelled" } },
    { $set: { status: "cancelled", cancelledAt: now, cancelReason: "refunded" } }
  );
  return res.modifiedCount === 1;
};

/** Record a webhook event against a booking, deduped. Mirrors Payment. */
export const noteBookingEvent = (booking, eventName) => {
  if (!Array.isArray(booking.webhookEventsSeen)) {
    booking.webhookEventsSeen = [];
  }
  if (!booking.webhookEventsSeen.includes(eventName)) {
    booking.webhookEventsSeen.push(eventName);
  }
};
