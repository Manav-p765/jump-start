// Test progress when a student owns several packages.
//
// `testProgress` belongs to the SELECTED package. Switching used to erase
// it, so the unfinished test is parked in `savedProgress` instead and comes
// back when that package is selected again.

export const createEmptyTestProgress = () => ({
  sectionId: 1,
  questionIndex: 0,
  answers: {},
  completedSectionIds: [],
  timeRemainingSeconds: null,
  updatedAt: null,
  startedAt: null,
  sectionTimings: [],
});

export const hasProgress = (progress) =>
  Object.keys(progress?.answers || {}).length > 0 ||
  (progress?.completedSectionIds || []).length > 0 ||
  Number(progress?.questionIndex || 0) > 0;

/**
 * Make `packageId` the selected package. Mutates `user` (a Mongoose doc with
 * selectedPackageId, testProgress, testsInProgress and savedProgress
 * loaded); the caller saves.
 */
export const switchSelectedPackage = (user, packageId) => {
  const next = String(packageId);
  const current = String(user.selectedPackageId || "");
  if (current === next) return;

  const plain = user.toObject();
  const saved = (plain.savedProgress || []).filter(
    (row) => row.packageId !== current
  );
  if (current && hasProgress(plain.testProgress)) {
    saved.push({ packageId: current, progress: plain.testProgress });
  }
  const restored = saved.find((row) => row.packageId === next)?.progress;

  // Fail rather than overwrite an autosave that lands at the same moment.
  user.increment();
  user.selectedPackageId = next;
  user.savedProgress = saved.filter((row) => row.packageId !== next);
  user.testProgress = restored || createEmptyTestProgress();
  user.testsInProgress = hasProgress(restored) ? 1 : 0;
};

/** Progress of any package, selected or parked. Works on lean users. */
export const getPackageProgress = (user, packageId) => {
  const id = String(packageId || "");
  if (id && id === String(user?.selectedPackageId || "")) {
    return user?.testProgress || {};
  }
  return (
    (user?.savedProgress || []).find((row) => row.packageId === id)?.progress || {}
  );
};
