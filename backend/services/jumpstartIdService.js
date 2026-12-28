// Jumpstart IDs (JS-<year>-<00001>) from an atomic counter.
//
// They used to be derived from the user COUNT, so deleting an account made
// the next signup reuse an existing person's ID (or, after three clashes,
// get a random one). The counter only ever moves forward.
import Counter, { nextSequence } from "../models/Counter.js";

const COUNTER_KEY = "jumpstart-id";

// Move the counter up to the highest number already issued. $max, so this is
// safe to run on every boot and from several workers at once.
export const syncJumpstartIdCounter = async (UserModel) => {
  const rows = await UserModel.find({ jumpstartId: /^JS-\d{4}-\d+$/ })
    .select("jumpstartId")
    .lean();
  const highest = rows.reduce(
    (max, row) => Math.max(max, Number(row.jumpstartId.split("-")[2])),
    0
  );
  await Counter.updateOne(
    { _id: COUNTER_KEY },
    { $max: { seq: highest } },
    { upsert: true }
  );
};

export const allocateJumpstartId = async (UserModel) => {
  if (!(await Counter.exists({ _id: COUNTER_KEY }))) {
    await syncJumpstartIdCounter(UserModel);
  }
  const year = new Date().getFullYear();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const seq = await nextSequence(COUNTER_KEY);
    const candidate = `JS-${year}-${String(seq).padStart(5, "0")}`;
    if (!(await UserModel.exists({ jumpstartId: candidate }))) return candidate;
  }
  throw new Error("Could not allocate a Jumpstart ID");
};
