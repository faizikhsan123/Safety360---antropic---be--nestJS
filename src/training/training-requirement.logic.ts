/** K135: the labels of the requirement matrices. */
export const LEGEND = { M: 'Mandatory', '-': 'Not required' } as const;

/**
 * Required trainings (TRN-02), port of `TrainingRequirementService::resolve` (prototype calc.js reqCourseIds()):
 * start with the trainings required for the worker's position, then apply the worker's own exceptions, where "required"
 * adds a training and "not required" removes it. A worker exception always beats the position rule.
 *
 * @param positionTrainingIds trainings required for the position
 * @param workerOverrides training_id => is_required (worker exceptions, in the order they were written)
 */
export function resolveRequired(
  positionTrainingIds: readonly (number | bigint)[],
  workerOverrides: ReadonlyMap<number, boolean>,
): number[] {
  let ids = [...new Set(positionTrainingIds.map(Number))];
  for (const [trainingId, required] of workerOverrides) {
    if (required && !ids.includes(trainingId)) ids.push(trainingId);
    if (!required) ids = ids.filter((id) => id !== trainingId);
  }
  return ids;
}
