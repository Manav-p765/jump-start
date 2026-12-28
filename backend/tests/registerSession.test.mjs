// Regression test: form signup must sign the user in.
//
// Register used to return no session, so new users landed on an empty login
// form and signed up again with another email (first account: "Never" logged in).
//
// Needs a THROWAWAY MongoDB, see jumpstartId.test.mjs. Uses its own database
// name because node --test runs test files in parallel.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

const BASE = process.env.JUMPSTART_TEST_MONGODB_URI || "";
const isLocalUri = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(BASE);
const URI = BASE.replace(/^(mongodb:\/\/[^/]+\/)[^?]*/, "$1jumpstart_test_register");
const skip = !isLocalUri
  ? "set JUMPSTART_TEST_MONGODB_URI to a local throwaway mongodb:// URI"
  : false;

let User;
let register;

before(async () => {
  if (skip) return;
  process.env.JWT_SECRET ||= "test-secret";
  process.env.RESEND_API_KEY = ""; // never send real email from a test
  ({ default: User } = await import("../models/User.js"));
  ({ register } = await import("../controllers/authController.js"));
  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
  await User.init();
});

after(async () => {
  if (skip) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("register returns a session and records the login", { skip }, async () => {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await register(
    {
      body: {
        name: "New Student",
        email: "New.Student@example.com",
        mobile: "9000000000",
        password: "secret123",
        password_confirmation: "secret123",
      },
    },
    res
  );

  assert.equal(res.statusCode, 201);
  const { user, auth_token, jumpstartId } = res.body.data;
  const stored = await User.findOne({ email: "new.student@example.com" });
  assert.equal(jwt.verify(auth_token, process.env.JWT_SECRET).id, String(stored._id));
  assert.equal(user.email, "new.student@example.com");
  assert.equal(user.password, undefined);
  assert.equal(jumpstartId, stored.jumpstartId);
  assert.ok(stored.lastLoginAt, "lastLoginAt must be set, not 'Never'");
});
