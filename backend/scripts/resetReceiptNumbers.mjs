// One-off: restart receipt numbering for the current year from 00001.
//
// Asked for on 2026-12-16 so invoices "start fresh" from the next day.
//
// receiptNumber has a UNIQUE index, so zeroing the counter alone would
// make the next payment draw JS-RCPT-<year>-00001, collide with the
// receipt already holding that number, and leave the payment stuck on a
// PENDING- placeholder. So this script first moves every existing receipt
// of the year out of the way by appending "-OLD" (JS-RCPT-2026-00004 ->
// JS-RCPT-2026-00004-OLD), then sets the year's counter back to 0. The old
// receipts stay downloadable under their renamed number.
//
// Run it when no payment is in flight (late night): a payment captured
// between the rename and the counter reset would draw a number that the
// reset then hands out again.
//
// Run with:
//   node scripts/resetReceiptNumbers.mjs            # dry run (default)
//   node scripts/resetReceiptNumbers.mjs --write    # apply

import "dotenv/config";
import mongoose from "mongoose";
import { ensureRequiredEnv } from "../config/env.js";
import Payment from "../models/Payment.js";
import Counter from "../models/Counter.js";
import { RECEIPT_PREFIX, istYear } from "../services/receiptService.js";

const WRITE = process.argv.includes("--write");
const SUFFIX = "-OLD";

const run = async () => {
  ensureRequiredEnv();
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(WRITE ? "MODE: --write (changes WILL be saved)" : "MODE: dry run (no changes)");

  const year = istYear(new Date());
  const counterKey = `receipt-${year}`;
  const counter = await Counter.findById(counterKey).lean();
  console.log(`Counter ${counterKey}: seq = ${counter ? counter.seq : "(none)"}`);

  // Current-format numbers only (JS-RCPT-2026-00004), not ones already
  // suffixed by an earlier run, so re-running is safe.
  const pattern = new RegExp(`^${RECEIPT_PREFIX}-${year}-\\d+$`);
  const existing = await Payment.find({ receiptNumber: { $regex: pattern } })
    .select("_id receiptNumber paidAt amount status billing.fullName billing.email")
    .sort({ receiptNumber: 1 })
    .lean();

  console.log(`Receipts to move aside: ${existing.length}`);
  for (const p of existing) {
    console.log(
      `  ${p.receiptNumber} -> ${p.receiptNumber}${SUFFIX}  ` +
        `${p.status}  ₹${(p.amount / 100).toFixed(2)}  ` +
        `${p.paidAt ? p.paidAt.toISOString() : "-"}  ` +
        `${p.billing?.fullName || ""} <${p.billing?.email || ""}>`
    );
  }

  if (!WRITE) {
    console.log("Dry run only. Re-run with --write to apply.");
    await mongoose.disconnect();
    return;
  }

  for (const p of existing) {
    await Payment.updateOne(
      { _id: p._id, receiptNumber: p.receiptNumber },
      { $set: { receiptNumber: `${p.receiptNumber}${SUFFIX}` } }
    );
  }
  await Counter.updateOne({ _id: counterKey }, { $set: { seq: 0 } }, { upsert: true });

  const after = await Counter.findById(counterKey).lean();
  console.log(`Done. ${counterKey} seq = ${after.seq}; next receipt is ${RECEIPT_PREFIX}-${year}-00001.`);
  await mongoose.disconnect();
};

run().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
