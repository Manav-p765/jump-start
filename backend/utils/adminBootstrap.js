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

  let shouldSave = false;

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
