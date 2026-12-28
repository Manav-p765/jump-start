// End-to-end regression tests over the real routers.
//
// Needs a THROWAWAY MongoDB, see jumpstartId.test.mjs. Uses its own database
// name because node --test runs test files in parallel. Resend is faked.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";

const BASE = process.env.JUMPSTART_TEST_MONGODB_URI || "";
const isLocalUri = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(BASE);
const URI = BASE.replace(/^(mongodb:\/\/[^/]+\/)[^?]*/, "$1jumpstart_test_security");
const skip = !isLocalUri
  ? "set JUMPSTART_TEST_MONGODB_URI to a local throwaway mongodb:// URI"
  : false;

const realFetch = globalThis.fetch;
const emails = [];
let resendFailures = 0;
let resendCalls = 0;
let server;
let base;
let User;
let Booking;
let Coupon;
let Payment;
let cfg;
let confirmBookingPaid;
let sendEmail;

before(async () => {
  if (skip) return;
  process.env.JWT_SECRET ||= "test-secret";
  process.env.RESEND_API_KEY = "test-key";
  process.env.RAZORPAY_KEY_ID = "rzp_test_x";
  process.env.RAZORPAY_KEY_SECRET = "test-secret";
  process.env.ALLOW_FREE_PURCHASE = "false";
  process.env.FRONTEND_URL = "http://localhost:5173";
  globalThis.fetch = async (url, opts) => {
    if (!String(url).startsWith("https://api.resend.com")) return realFetch(url, opts);
    resendCalls += 1;
    if (resendFailures > 0) {
      resendFailures -= 1;
      return Response.json({ message: "down" }, { status: 500 });
    }
    emails.push(JSON.parse(opts.body));
    return Response.json({ id: "fake" });
  };

  const express = (await import("express")).default;
  const { hideServerErrors } = await import("../middleware/hideServerErrors.js");
  ({ default: User } = await import("../models/User.js"));
  ({ default: Booking } = await import("../models/Booking.js"));
  ({ default: Coupon } = await import("../models/Coupon.js"));
  ({ default: Payment } = await import("../models/Payment.js"));
  ({ confirmBookingPaid } = await import("../services/bookingService.js"));
  ({ sendEmail } = await import("../services/emailService.js"));
  const AssessmentConfig = (await import("../models/AssessmentConfig.js")).default;
  const routes = {
    "/api/v1/user/auth": "authRoutes",
    "/api/v1/user/payment": "paymentRoutes",
    "/api/v1/user/counselling": "counsellingRoutes",
    "/api/v1/user": "userRoutes",
    "/api/v1/admin": "adminRoutes",
    "/api/v1": "configRoutes",
  };
  const app = express();
  app.use(hideServerErrors, express.json());
  for (const [path, file] of Object.entries(routes)) {
    app.use(path, (await import(`../routes/${file}.js`)).default);
  }

  app.use((_req, res) => res.status(404).json({ success: false }));

  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Booking.init(), Coupon.init(), Payment.init()]);
  cfg = await AssessmentConfig.getOrCreateDefault();
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});

after(async () => {
  globalThis.fetch = realFetch;
  if (skip) return;
  server.closeAllConnections();
  server.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const call = async (method, path, { token, body } = {}) => {
  const res = await realFetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

let n = 0;
const signup = async (extra = {}) => {
  n += 1;
  const email = `s${n}@example.com`;
  const res = await call("POST", "/user/auth/register", {
    body: {
      name: "Student",
      email,
      password: "secret123",
      password_confirmation: "secret123",
      ...extra,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { email, token: res.body.data.auth_token, id: res.body.data.user.id };
};
const login = (email, password) =>
  call("POST", "/user/auth/login", { body: { email, password } });
const until = async (check) => {
  for (let i = 0; i < 100; i += 1) {
    const value = check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out");
};
const resetTokenFor = async (email) => {
  const mail = await until(() =>
    emails.findLast((m) => m.to[0] === email && m.subject.startsWith("Reset"))
  );
  return mail.template.variables.CTA_URL.split("#token=")[1];
};
const ownPackage = (id) => {
  const pkg = cfg.packages.find(
    (p) => p.active !== false && p.sections.some((s) => s.questions.length)
  );
  return User.updateOne(
    { _id: id },
    { $set: { purchasedPackages: [pkg.id], selectedPackageId: pkg.id } }
  ).then(() => pkg);
};

test("forgot password: reset works once, signs in, ends old sessions", { skip }, async () => {
  const s = await signup();
  await new Promise((r) => setTimeout(r, 1100)); // JWT iat is in whole seconds
  assert.equal(
    (await call("POST", "/user/auth/forgot-password", { body: { email: s.email } })).status,
    200
  );
  const token = await resetTokenFor(s.email);
  const stored = await User.findById(s.id).select("+passwordResetHash");
  assert.notEqual(stored.passwordResetHash, token, "token must be stored hashed");

  const short = await call("POST", "/user/auth/reset-password", { body: { token, password: "123" } });
  assert.equal(short.status, 400);
  const ok = await call("POST", "/user/auth/reset-password", { body: { token, password: "newsecret" } });
  assert.equal(ok.status, 200);
  assert.equal((await call("GET", "/user/profile", { token: ok.body.data.auth_token })).status, 200);
  assert.equal((await call("GET", "/user/profile", { token: s.token })).status, 401);
  assert.equal((await login(s.email, "secret123")).status, 401);
  assert.equal((await login(s.email, "newsecret")).status, 200);
  const again = await call("POST", "/user/auth/reset-password", { body: { token, password: "another1" } });
  assert.equal(again.status, 400);
});

test("forgot password: expired and forged tokens fail, unknown email looks the same", { skip }, async () => {
  const s = await signup();
  const known = await call("POST", "/user/auth/forgot-password", { body: { email: s.email } });
  const unknown = await call("POST", "/user/auth/forgot-password", { body: { email: "nobody@example.com" } });
  assert.deepEqual(known, unknown);
  const token = await resetTokenFor(s.email);
  await User.updateOne({ _id: s.id }, { $set: { passwordResetExpiresAt: new Date(0) } });
  for (const bad of [token, "x", { $ne: null }, undefined]) {
    const res = await call("POST", "/user/auth/reset-password", { body: { token: bad, password: "newsecret" } });
    assert.equal(res.status, 400);
  }
});

test("auth rejects non-text and invalid input without a 500", { skip }, async () => {
  for (const email of [{ $ne: null }, ["a@b.co"], "not-an-email"]) {
    const res = await call("POST", "/user/auth/register", {
      body: { name: "X", email, password: "secret123", password_confirmation: "secret123" },
    });
    assert.equal(res.status, 400);
  }
  assert.equal((await login({ $ne: null }, "x")).status, 400);
});

test("a suspended user loses access immediately", { skip }, async () => {
  const s = await signup();
  await User.updateOne({ _id: s.id }, { $set: { isSuspended: true } });
  assert.equal((await call("GET", "/user/profile", { token: s.token })).status, 401);
});

test("changing the email needs the current password", { skip }, async () => {
  const s = await signup();
  const change = (body) => call("PATCH", "/user/profile", { token: s.token, body });
  assert.equal((await change({ email: "moved@example.com" })).status, 400);
  assert.equal((await change({ email: "moved@example.com", currentPassword: "nope" })).status, 400);
  assert.equal((await change({ email: s.email, name: "Renamed" })).status, 200);
  assert.equal((await change({ email: "moved@example.com", currentPassword: "secret123" })).status, 200);
});

test("changing the password returns a working session", { skip }, async () => {
  const s = await signup();
  await new Promise((r) => setTimeout(r, 1100));
  const res = await call("PATCH", "/user/profile", {
    token: s.token,
    body: { currentPassword: "secret123", newPassword: "changed123" },
  });
  assert.equal(res.status, 200);
  assert.equal((await call("GET", "/user/profile", { token: s.token })).status, 401);
  assert.equal((await call("GET", "/user/profile", { token: res.body.data.auth_token })).status, 200);
});

test("students cannot write their own results", { skip }, async () => {
  const s = await signup();
  const res = await call("PATCH", "/user/results", { token: s.token, body: { overallScore: 100 } });
  assert.equal(res.status, 404);
  assert.equal((await User.findById(s.id).lean()).resultProfile?.overallScore ?? null, null);
});

test("overlapping autosaves all succeed and never un-complete a section", { skip }, async () => {
  const s = await signup();
  await ownPackage(s.id);
  const save = (body) => call("PATCH", "/user/test-progress", { token: s.token, body });
  await save({ sectionId: 1, answers: { "1-0": 3 } });
  const results = await Promise.all([
    save({ sectionId: 2, answers: { "1-0": 3 }, completedSectionIds: [1] }),
    save({ sectionId: 1, answers: { "1-0": 3 }, completedSectionIds: [] }),
    save({ sectionId: 1, answers: { "1-0": 3 }, completedSectionIds: [] }),
  ]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
  await save({ sectionId: 1, answers: { "1-0": 3 }, completedSectionIds: [] });
  const user = await User.findById(s.id).lean();
  assert.deepEqual(user.testProgress.completedSectionIds, [1]);
  assert.equal((await save({ answers: "junk" })).status, 400);
});

test("submit hides the unapproved result and blocks a second attempt", { skip }, async () => {
  const s = await signup();
  const pkg = await ownPackage(s.id);
  const sections = pkg.sections.filter((x) => x.enabled !== false);
  const answers = {};
  sections.forEach((x) =>
    x.questions.forEach((q, i) => {
      answers[`${x.sectionId}-${i}`] = q.type === "single" ? "A" : 3;
    })
  );
  const progress = {
    sectionId: 1,
    answers,
    completedSectionIds: sections.map((x) => x.sectionId),
  };
  await call("PATCH", "/user/test-progress", { token: s.token, body: progress });
  const first = await call("POST", "/user/test-submit", { token: s.token, body: {} });
  assert.equal(first.status, 200, JSON.stringify(first.body).slice(0, 300));
  assert.equal(first.body.data.resultProfile, undefined);
  await call("PATCH", "/user/test-progress", { token: s.token, body: progress });
  const second = await call("POST", "/user/test-submit", { token: s.token, body: {} });
  assert.equal(second.status, 409);
});

test("Jumpstart IDs are never reused after a deletion", { skip }, async () => {
  const a = await signup();
  const idOf = async (x) => (await User.findById(x.id).lean()).jumpstartId;
  const oldId = await idOf(a);
  await User.deleteOne({ _id: a.id });
  const many = await Promise.all(Array.from({ length: 6 }, () => signup()));
  const ids = await Promise.all(many.map(idOf));
  assert.equal(new Set([oldId, ...ids]).size, 7);
  ids.forEach((id) => assert.ok(id > oldId, `${id} should follow ${oldId}`));
});

test("a paid order is honoured after its package is switched off", { skip }, async () => {
  const s = await signup();
  const pkg = cfg.packages.find((p) => Number(p.amount) > 0);
  assert.ok(pkg, "a paid package is needed");
  await Payment.create({
    userId: s.id, packageId: pkg.id, packageTitle: pkg.title, razorpayOrderId: "order_1",
    amount: 100, currency: "INR", status: "created", receipt: "r1", paymentMethod: "upi",
  });
  const col = mongoose.connection.collection("assessmentconfigs");
  await col.updateOne({ "packages.id": pkg.id }, { $set: { "packages.$.active": false } });
  const { default: AssessmentConfig } = await import("../models/AssessmentConfig.js");
  assert.ok(await AssessmentConfig.findOne({ "packages.id": pkg.id }));
  const signature = crypto.createHmac("sha256", "test-secret").update("order_1|pay_1").digest("hex");
  const res = await call("POST", "/user/payment/verify", {
    token: s.token,
    body: { razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: signature },
  });
  await col.updateOne({ "packages.id": pkg.id }, { $set: { "packages.$.active": true } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok((await User.findById(s.id).lean()).purchasedPackages.includes(pkg.id));
});

test("a paid booking gets its slot when the other hold has lapsed", { skip }, async () => {
  const s = await signup();
  const slotStart = new Date(Date.now() + 86400000);
  const make = (over) =>
    Booking.create({
      userId: s.id, slotStart, slotDate: "2030-01-01", slotLabel: "10:00 AM",
      amount: 100, currency: "INR", durationMinutes: 50, reservedAt: new Date(),
      reservationExpiresAt: new Date(Date.now() - 1000), ...over,
    });
  const mine = await make({ status: "expired", activeSlotKey: null, razorpayOrderId: "o1", receipt: "b1" });
  await make({ status: "reserved", activeSlotKey: slotStart.toISOString(), razorpayOrderId: "o2", receipt: "b2" });
  const result = await confirmBookingPaid({ booking: mine, razorpayPaymentId: "p1" });
  assert.equal(result.ok, true);
  const dash = await call("GET", "/user/init", { token: s.token });
  assert.equal(dash.body.data.counselling_sessions, 1);
});

test("email is retried after a temporary failure", { skip }, async () => {
  await until(() => emails.length >= n); // let earlier welcome mails finish
  resendFailures = 1;
  resendCalls = 0;
  const res = await sendEmail({ to: "a@example.com", subject: "T", heading: "T", idempotencyKey: "k" });
  assert.equal(res.id, "fake");
  assert.equal(resendCalls, 2);
});

test("admin sheet sync refuses non-Google addresses; students stay out", { skip }, async () => {
  const s = await signup();
  const path = "/admin/packages/x/sections/1/sync-google-sheet";
  const body = { csvUrl: "http://127.0.0.1:27017/" };
  assert.equal((await call("POST", path, { token: s.token, body })).status, 403);
  await User.updateOne({ _id: s.id }, { $set: { role: "admin" } });
  assert.equal((await call("POST", path, { token: s.token, body })).status, 400);
  const bad = await call("PATCH", "/admin/users/not-an-id", { token: s.token, body: { name: "X" } });
  assert.equal(bad.status, 404);
});
