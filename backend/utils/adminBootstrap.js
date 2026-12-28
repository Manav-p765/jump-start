import User from "../models/User.js";

// This password is in the repository, so it is only ever acceptable for a
// database on the developer's own machine.
const DEFAULT_PASSWORD = "Admin@12345";
const isLocalDatabase = () =>
  /^mongodb:\/\/(localhost|127\.0\.0\.1|\[::1\]|mongo)(:|\/|$)/i.test(
    process.env.MONGODB_URI || ""
  );

const getAdminConfig = () => ({
  name: process.env.ADMIN_NAME || "Jumpstart Admin",
  email: (process.env.ADMIN_EMAIL || "admin@jumpstart.local")
    .toLowerCase()
    .trim(),
  password: String(process.env.ADMIN_PASSWORD || "").trim() || DEFAULT_PASSWORD,
});

// Nobody may take the admin address through signup or a profile edit.
export const isReservedAdminEmail = (email) =>
  String(email || "").toLowerCase().trim() === getAdminConfig().email;

export const ensureAdminAccount = async ({
  resetExistingPassword = false,
} = {}) => {
  const admin = getAdminConfig();

  let user = await User.findOne({ email: admin.email });
  const unsafePassword =
    admin.password === DEFAULT_PASSWORD && !isLocalDatabase();
  if (unsafePassword && (!user || resetExistingPassword)) {
    console.error(
      "[admin] ADMIN_PASSWORD is not set (or is the default) — refusing to " +
        "use the default password on a non-local database."
    );
    return { created: false, skipped: true, email: admin.email };
  }

  if (!user) {
    user = new User({
      name: admin.name,
      email: admin.email,
      password: admin.password,
      role: "admin",
      isSuspended: false,
    });

    await user.save();

    return {
      created: true,
      email: admin.email,
      role: user.role,
    };
  }

  // Someone may have signed up with this address before it became the admin
  // address, so starting the server must never promote them. seedAdmin.mjs
  // (resetExistingPassword) may: it is run by hand and replaces the password.
  if (user.role !== "admin" && !resetExistingPassword) {
    console.error(
      "[admin] SECURITY: ADMIN_EMAIL belongs to a normal account; not " +
        "promoting it. If it is yours, run scripts/seedAdmin.mjs."
    );
    return { created: false, skipped: true, email: admin.email };
  }

  let shouldSave = false;

  // An account created before ADMIN_PASSWORD was set still has the published
  // default. Move it to the configured one; without one, say so loudly (not
  // locking it, because the admin address may not receive reset emails).
  if (!isLocalDatabase() && (await user.comparePassword(DEFAULT_PASSWORD))) {
    if (admin.password !== DEFAULT_PASSWORD) {
      user.password = admin.password;
      shouldSave = true;
      console.warn("[admin] default password replaced with ADMIN_PASSWORD");
    } else {
      console.error(
        "[admin] SECURITY: the admin account still has the public default " +
          "password. Set ADMIN_PASSWORD and restart."
      );
    }
  }

  if (user.role !== "admin") {
    user.role = "admin";
    shouldSave = true;
  }

  if (user.isSuspended) {
    user.isSuspended = false;
    shouldSave = true;
  }

  if (!String(user.name || "").trim()) {
    user.name = admin.name;
    shouldSave = true;
  }

  if (resetExistingPassword) {
    user.name = admin.name;
    user.password = admin.password;
    user.googleId = null;
    shouldSave = true;
  }

  if (shouldSave) {
    await user.save();
  }

  return {
    created: false,
    email: admin.email,
    role: user.role,
  };
};
