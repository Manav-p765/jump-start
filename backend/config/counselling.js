// Counselling dates. A student books a DATE only; the team sets the time
// afterwards (Admin > Counselling Bookings) and the student is emailed.

// India Standard Time, in minutes ahead of UTC. Fixed: IST has no DST.
export const IST_OFFSET_MINUTES = 330;

// The team needs time to arrange the session, so today is not bookable.
export const MIN_DAYS_AHEAD = 1;
export const MAX_DAYS_AHEAD = 90;

export const SESSION_TYPES = ["video", "phone", "inperson"];

// Marker written into Razorpay order `notes`.
export const COUNSELLING_NOTE_TYPE = "counselling";

const DAY_MS = 24 * 60 * 60 * 1000;
const OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;

/** "YYYY-MM-DD" (IST) plus an optional "HH:MM" -> UTC instant, or null. */
export const istInstant = (date, time = "00:00") => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return null;
  }
  const asUtc = new Date(`${date}T${time}:00Z`);
  // Rejects dates that do not exist, such as 2027-02-31.
  if (Number.isNaN(asUtc.getTime()) || asUtc.toISOString().slice(0, 10) !== date) return null;
  return new Date(asUtc.getTime() - OFFSET_MS);
};

/** First and last bookable IST dates, as "YYYY-MM-DD". */
export const bookableRange = (now = Date.now()) => {
  const day = (n) => new Date(now + OFFSET_MS + n * DAY_MS).toISOString().slice(0, 10);
  return { minDate: day(MIN_DAYS_AHEAD), maxDate: day(MAX_DAYS_AHEAD) };
};

/** "15:00" -> "03:00 PM" */
export const timeLabel = (time) => {
  const [h, m] = time.split(":");
  return `${String(Number(h) % 12 || 12).padStart(2, "0")}:${m} ${Number(h) < 12 ? "AM" : "PM"}`;
};

/** "2027-01-05" -> "5 January 2027" */
export const dateLabel = (date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
