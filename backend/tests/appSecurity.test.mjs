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
let sendEmail;

before(async () => {
  if (skip) return;
  process.env.JWT_SECRET ||= "test-secret";
  process.env.RESEND_API_KEY = "test-key";
  process.env.RAZORPAY_KEY_ID = "rzp_test_x";
  process.env.RAZORPAY_KEY_SECRET = "test-secret";
  process.env.RAZORPAY_WEBHOOK_SECRET = "hook-secret";
  process.env.GOOGLE_CLIENT_ID = "google-test";
  process.env.ADMIN_EMAIL = "boss@example.com";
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
  app.use(
    "/api/v1/hook",
    express.raw({ type: "*/*" }),
    (await import("../controllers/paymentController.js")).handleWebhook
  );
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
  for (let i = 0; i < 15; i += 1) {
    await User.updateOne({ _id: s.id }, { $set: { "testProgress.completedSectionIds": [] } });
    await Promise.all([
      save({ sectionId: 1, answers: { "1-0": 3 }, completedSectionIds: [] }),
      save({ sectionId: 2, answers: { "1-0": 3 }, completedSectionIds: [1] }),
      save({ sectionId: 1, answers: { "1-0": 3 }, completedSectionIds: [] }),
    ]);
    const { testProgress } = await User.findById(s.id).lean();
    assert.deepEqual(testProgress.completedSectionIds, [1], `round ${i}`);
  }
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

test("booking: date only, right price, confirmed once, team sets the time", { skip }, async () => {
  const { getRazorpayClient } = await import("../config/razorpay.js");
  const { bookableRange } = await import("../config/counselling.js");
  const orders = [];
  getRazorpayClient().orders.create = async (o) => {
    orders.push(o);
    return { id: `bo_${orders.length}` };
  };
  const { minDate, maxDate } = bookableRange();
  const info = await call("GET", "/user/counselling/info");
  assert.deepEqual(info.body.data, {
    fee: 99900, durationMinutes: 45, bookingOpen: true, minDate, maxDate,
  });

  const s = await signup();
  const reserve = (body) =>
    call("POST", "/user/counselling/reserve", { token: s.token, body: { sessionType: "video", ...body } });
  assert.equal((await reserve({ slotDate: minDate })).body.error, "TEST_REQUIRED");
  await User.updateOne(
    { _id: s.id },
    { $set: { assessmentReports: [{ packageId: "x", publication: { status: "pending_approval" } }] } }
  );
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  for (const slotDate of [today, "2027-02-31", "2099-01-01", "x", { $ne: 1 }, undefined]) {
    assert.equal((await reserve({ slotDate })).status, 400, String(slotDate));
  }
  assert.equal((await reserve({ slotDate: minDate, sessionType: "other" })).status, 400);
  assert.equal(orders.length, 0);

  const held = await reserve({ slotDate: minDate });
  assert.equal(held.status, 201, JSON.stringify(held.body));
  assert.equal(orders[0].amount, 99900);
  const other = await reserve({ slotDate: minDate });
  assert.equal(other.status, 201, "an unpaid attempt must not block the date");

  const { orderId } = held.body.data;
  const sign = (id) => crypto.createHmac("sha256", "test-secret").update(`${orderId}|${id}`).digest("hex");
  const verify = (sig) =>
    call("POST", "/user/counselling/verify", {
      token: s.token,
      body: { razorpay_order_id: orderId, razorpay_payment_id: "bp_1", razorpay_signature: sig },
    });
  assert.equal((await verify("bad")).status, 400);
  const before = emails.length;
  const both = await Promise.all([verify(sign("bp_1")), verify(sign("bp_1"))]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  assert.deepEqual(both.map((r) => r.body.data.alreadyBooked).sort(), [false, true]);
  await until(() => emails.length > before);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(emails.filter((m) => m.subject.includes("booking is confirmed")).length, 1);
  assert.equal((await reserve({ slotDate: minDate })).body.error, "ALREADY_BOOKED");
  assert.equal((await call("GET", "/user/init", { token: s.token })).body.data.counselling_sessions, 1);

  const admin = await signup();
  await User.updateOne({ _id: admin.id }, { $set: { role: "admin" } });
  const { id } = (await call("GET", "/admin/bookings", { token: admin.token })).body.data.rows.find(
    (r) => r.email === s.email
  );
  const setTime = (token, time, who = id) =>
    call("PATCH", `/admin/bookings/${who}/time`, { token, body: { time } });
  assert.equal((await setTime(s.token, "15:00")).status, 403);
  assert.equal((await setTime(admin.token, "25:00")).status, 400);
  assert.equal((await setTime(admin.token, "15:00", "nope")).status, 404);
  const set = await setTime(admin.token, "15:00");
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.data.emailed, true);
  assert.equal(set.body.data.row.slotLabel, "03:00 PM");
  assert.equal(set.body.data.row.state, "upcoming");
  const stored = await Booking.findById(id).lean();
  assert.equal(stored.slotStart.toISOString(), `${minDate}T09:30:00.000Z`);
  assert.match(emails.at(-1).template.variables.MESSAGE, /03:00 PM \(India time\)/);
});

test("the old placeholder counselling price is replaced; a chosen one is kept", { skip }, async () => {
  const { default: AssessmentConfig } = await import("../models/AssessmentConfig.js");
  const col = mongoose.connection.collection("assessmentconfigs");
  const put = (fee, durationMinutes) =>
    col.updateOne({}, { $set: { "counselling.fee": fee, "counselling.durationMinutes": durationMinutes } });
  const read = async () => {
    const { fee, durationMinutes } = (await AssessmentConfig.getOrCreateDefault()).counselling;
    return [fee, durationMinutes];
  };
  await put(150000, 50);
  assert.deepEqual(await read(), [99900, 45]);
  await put(120000, 50);
  assert.deepEqual(await read(), [120000, 50]);
  await put(99900, 45);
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

// Google's verification is faked; everything after it is the real handler.
const googleLogin = async (payload) => {
  const { OAuth2Client } = await import("google-auth-library");
  const real = OAuth2Client.prototype.verifyIdToken;
  OAuth2Client.prototype.verifyIdToken = async () => ({
    getPayload: () => ({ email_verified: true, name: "G", ...payload }),
  });
  try {
    return await call("POST", "/user/auth/social-login", {
      body: { provider: "google", token: "t" },
    });
  } finally {
    OAuth2Client.prototype.verifyIdToken = real;
  }
};

test("Google sign-in shuts out whoever pre-registered the address", { skip }, async () => {
  const squatter = await signup();
  await new Promise((r) => setTimeout(r, 1100));
  const owner = await googleLogin({ sub: "g-owner", email: squatter.email });
  assert.equal(owner.status, 200, JSON.stringify(owner.body));
  assert.equal((await login(squatter.email, "secret123")).status, 401);
  assert.equal((await call("GET", "/user/profile", { token: squatter.token })).status, 401);
  const token = owner.body.data.auth_token;
  assert.equal((await call("GET", "/user/profile", { token })).status, 200);

  // A Google-only session cannot add a password by itself.
  const add = await call("PATCH", "/user/profile", { token, body: { newPassword: "stolen123" } });
  assert.equal(add.status, 400);

  // The reset link can, and that password survives the next Google sign-in.
  await call("POST", "/user/auth/forgot-password", { body: { email: squatter.email } });
  const reset = await call("POST", "/user/auth/reset-password", {
    body: { token: await resetTokenFor(squatter.email), password: "mine1234" },
  });
  assert.equal(reset.status, 200);
  assert.equal((await googleLogin({ sub: "g-owner", email: squatter.email })).status, 200);
  assert.equal((await login(squatter.email, "mine1234")).status, 200);
});

test("a Google login parked on someone's address stops working after a reset", { skip }, async () => {
  const s = await signup();
  await User.updateOne({ _id: s.id }, { $set: { googleId: "g-attacker" } });
  await call("POST", "/user/auth/forgot-password", { body: { email: s.email } });
  await call("POST", "/user/auth/reset-password", {
    body: { token: await resetTokenFor(s.email), password: "mine1234" },
  });
  const res = await googleLogin({ sub: "g-attacker", email: "attacker@example.com" });
  assert.notEqual(String(res.body.data.user.id), String(s.id));
});

test("admin address: reserved, never auto-promoted, default password replaced", { skip }, async () => {
  const { ensureAdminAccount } = await import("../utils/adminBootstrap.js");
  const grab = await call("POST", "/user/auth/register", {
    body: { name: "X", email: "Boss@example.com", password: "secret123", password_confirmation: "secret123" },
  });
  assert.equal(grab.status, 400);

  const saved = { uri: process.env.MONGODB_URI, pw: process.env.ADMIN_PASSWORD };
  process.env.MONGODB_URI = "mongodb+srv://cluster.example.net/app"; // only read as text
  delete process.env.ADMIN_PASSWORD;
  try {
    await User.create({ name: "X", email: "boss@example.com", password: "secret123" });
    assert.equal((await ensureAdminAccount()).skipped, true);
    assert.equal((await User.findOne({ email: "boss@example.com" })).role, "user");

    await User.deleteOne({ email: "boss@example.com" });
    assert.equal((await ensureAdminAccount()).skipped, true);
    assert.equal(await User.countDocuments({ email: "boss@example.com" }), 0);

    await User.create({ name: "X", email: "boss@example.com", password: "Admin@12345", role: "admin" });
    process.env.ADMIN_PASSWORD = "a-real-password";
    await ensureAdminAccount();
    assert.equal((await login("boss@example.com", "Admin@12345")).status, 401);
    assert.equal((await login("boss@example.com", "a-real-password")).status, 200);
  } finally {
    for (const [key, value] of [["MONGODB_URI", saved.uri], ["ADMIN_PASSWORD", saved.pw]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("each package keeps its own progress", { skip }, async () => {
  const s = await signup();
  const [a, b] = cfg.packages.filter((p) => p.active !== false).map((p) => p.id);
  const col = User.collection;
  await col.updateOne(
    { email: s.email },
    { $set: { purchasedPackages: [a, b], selectedPackageId: a } }
  );
  const save = (body) => call("PATCH", "/user/test-progress", { token: s.token, body });
  const progress = async () =>
    (await call("GET", "/user/test-progress", { token: s.token })).body.data;
  const { switchSelectedPackage } = await import("../services/progressService.js");
  const select = async (id) => {
    const user = await User.findById(s.id);
    switchSelectedPackage(user, id);
    await user.save();
  };

  await save({ packageId: a, sectionId: 2, answers: { "1-0": 3 }, completedSectionIds: [1] });
  await select(b);
  assert.deepEqual((await progress()).answers || {}, {});
  const stale = await save({ packageId: a, sectionId: 2, answers: { "1-0": 5 } });
  assert.equal(stale.status, 409);
  await save({ packageId: b, sectionId: 1, answers: { "1-0": 1 } });

  const dash = await call("GET", "/user/init", { token: s.token });
  assert.equal(dash.status, 200);
  await select(a);
  assert.deepEqual((await progress()).answers, { "1-0": 3 });
  assert.deepEqual((await progress()).completedSectionIds, [1]);
  await select(b);
  assert.deepEqual((await progress()).answers, { "1-0": 1 });
});

test("buying a second package mid-test leaves the running test alone", { skip }, async () => {
  const { grantPackageEntitlement } = await import("../services/entitlementService.js");
  const s = await signup();
  const [a, b] = cfg.packages.filter((p) => p.active !== false);
  const grant = async (pkg, id) =>
    grantPackageEntitlement({
      user: await User.findById(s.id), pkg, razorpayOrderId: `o_${id}`, razorpayPaymentId: `p_${id}`,
      originalAmount: 1, finalAmount: 1, appliedCouponCode: null, discountAmount: null,
      couponDoc: null, CouponModel: Coupon,
    });
  await grant(a, "a");
  assert.equal((await User.findById(s.id)).selectedPackageId, a.id);
  await call("PATCH", "/user/test-progress", { token: s.token, body: { sectionId: 1, answers: { "1-0": 3 } } });
  await grant(b, "b");
  const user = await User.findById(s.id).lean();
  assert.equal(user.selectedPackageId, a.id);
  assert.deepEqual(user.testProgress.answers, { "1-0": 3 });
  assert.deepEqual([...user.purchasedPackages].sort(), [a.id, b.id].sort());
});

test("webhook asks for a retry only when the database is unavailable", { skip }, async () => {
  const body = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_x", order_id: "order_x" } } },
  });
  const signature = crypto.createHmac("sha256", "hook-secret").update(body).digest("hex");
  const send = async () =>
    (await realFetch(`${base}/hook`, { method: "POST", body, headers: { "x-razorpay-signature": signature } })).status;
  assert.equal(await send(), 200);
  const real = Booking.findOne;
  try {
    const fail = (name) => async () => {
      throw Object.assign(new Error("x"), { name });
    };
    Booking.findOne = fail("MongoNetworkError");
    assert.equal(await send(), 503);
    Booking.findOne = fail("TypeError");
    assert.equal(await send(), 200);
  } finally {
    Booking.findOne = real;
  }
});

test("admin bookings: paid rows only, ones without a time first", { skip }, async () => {
  const s = await signup();
  assert.equal((await call("GET", "/admin/bookings", { token: s.token })).status, 403);
  const admin = await signup();
  await User.updateOne({ _id: admin.id }, { $set: { role: "admin" } });
  await Booking.deleteMany({});
  const make = (i, over) =>
    Booking.create({
      userId: s.id, slotStart: new Date(Date.now() + i * 86400000), slotDate: "2030-01-01",
      slotLabel: "10:00 AM", amount: 150000, durationMinutes: 50,
      razorpayOrderId: `bk_${i}`, ...over,
    });
  await make(1, { status: "booked", razorpayPaymentId: "pp1", slotLabel: "" });
  await make(2, { status: "booked", razorpayPaymentId: "pp2" });
  await make(-3, { status: "booked", razorpayPaymentId: "pp3" });
  await make(4, { status: "cancelled", razorpayPaymentId: "pp4", refundStatus: "processed", refundAmount: 150000 });
  await make(5, { status: "expired" });
  const res = await call("GET", "/admin/bookings", { token: admin.token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const rows = res.body.data.rows;
  assert.deepEqual(rows.map((r) => r.state), ["needs_time", "cancelled", "upcoming", "past"]);
  assert.equal(rows[0].email, s.email);
  assert.match(rows[1].refundedLabel, /1,500/);
  const notes = await call("GET", "/admin/notifications", { token: admin.token });
  assert.ok(notes.body.data.items.some((x) => x.message.endsWith("Set a time.")));
  const dash = await call("GET", "/admin/dashboard", { token: admin.token });
  assert.equal(dash.status, 200);
});

test("admin settings cannot lose questions, translations or the price", { skip }, async () => {
  const admin = await signup();
  await User.updateOne({ _id: admin.id }, { $set: { role: "admin" } });
  const token = admin.token;
  const { default: AssessmentConfig, PRIMARY_PACKAGE_ID } = await import("../models/AssessmentConfig.js");
  const load = async () =>
    (await AssessmentConfig.findOne().lean()).packages.find((p) => p.id === PRIMARY_PACKAGE_ID);
  const path = `/admin/packages/${PRIMARY_PACKAGE_ID}`;
  const first = await load();

  for (const amount of [0, "", -5, "abc"]) {
    assert.equal((await call("PUT", path, { token, body: { amount } })).status, 400, String(amount));
  }
  assert.equal((await call("PUT", path, { token, body: { amount: first.amount } })).status, 200);

  const meta = first.sections.map(({ questions, ...rest }) => rest);
  assert.equal((await call("PUT", `${path}/sections`, { token, body: { sections: meta.slice(1) } })).status, 409);
  assert.equal((await call("PUT", `${path}/sections`, { token, body: { sections: meta } })).status, 200);
  assert.equal((await load()).sections[0].questions.length, first.sections[0].questions.length);

  const [q1, q2] = first.sections[0].questions;
  await call("PUT", `/admin/questions/${q1.questionId}/translate`, { token, body: { language: "gu", text: "GU1" } });
  await call("PUT", `/admin/questions/${q2.questionId}/translate`, { token, body: { language: "gu", text: "GU2" } });
  const csv = `id,question\n${q1.questionId},"${q1.text.replace(/"/g, '""')}"\n${q2.questionId},Changed`;
  const faked = globalThis.fetch;
  globalThis.fetch = async () => new Response(csv);
  try {
    const sync = await call("POST", `${path}/sections/${first.sections[0].sectionId}/sync-google-sheet`, {
      token, body: { csvUrl: "https://docs.google.com/x" },
    });
    assert.equal(sync.status, 200, JSON.stringify(sync.body));
  } finally {
    globalThis.fetch = faked;
  }
  const after = (await load()).sections[0].questions;
  assert.deepEqual(after.map((q) => q.text_gu), ["GU1", ""]);
});

test("an account linked to Google before the fix loses its unproven password once", { skip }, async () => {
  const s = await signup();
  await User.updateOne({ _id: s.id }, { $set: { googleId: "g-old" } });
  await new Promise((r) => setTimeout(r, 1100));
  const google = () => googleLogin({ sub: "g-old", email: s.email });
  const first = await google();
  assert.equal(first.status, 200);
  assert.equal(String(first.body.data.user.id), String(s.id));
  assert.equal((await login(s.email, "secret123")).status, 401);
  assert.equal((await call("GET", "/user/profile", { token: s.token })).status, 401);
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await google()).status, 200);
  const token = first.body.data.auth_token;
  assert.equal((await call("GET", "/user/profile", { token })).status, 200);
});
