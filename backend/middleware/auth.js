import jwt from "jsonwebtoken";
import User from "../models/User.js";

export const protect = async (req, res, next) => {
  let token = null;
  const auth = req.headers.authorization;
  if (auth && auth.startsWith("Bearer ")) {
    token = auth.slice(7);
  }

  if (!token) {
    return res.status(401).json({ success: false, msg: "Not authorized" });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select("-password");
    if (!user) {
      return res.status(401).json({ success: false, msg: "User not found" });
    }
    // Same 401 as an expired token, so the frontend signs them out.
    if (user.isSuspended) {
      return res.status(401).json({
        success: false,
        msg: "Your account is suspended. Please contact support.",
      });
    }
    if (user.passwordChangedAt && decoded.iat * 1000 < user.passwordChangedAt.getTime()) {
      return res.status(401).json({
        success: false,
        msg: "Your password was changed. Please sign in again.",
      });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, msg: "Invalid or expired token" });
  }
};

export const adminOnly = (req, res, next) => {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ success: false, msg: "Admin access required" });
  }
  next();
};
