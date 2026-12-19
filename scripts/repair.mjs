import { applyTechnique, updatePlan } from "./history.mjs";
import { reviewMobile } from "./mobile-review.mjs";
import { loadProject } from "./projects.mjs";

export function applyRepairActions(plan, actions) {
  const next = structuredClone(plan);
  for (const action of actions) {
    if (!action.safeToAutoRun) continue;
    const scene = next.scenes[action.scene - 1];
    if (!scene) continue;
    if (action.code === "extend-scene" && Number.isSafeInteger(action.toFrames) && action.toFrames > scene.frames) {
      scene.frames = action.toFrames;
    } else if (action.code === "apply-camera" && action.technique) {
      applyTechnique(next, action.scene, {technique: action.technique});
    }
  }
  return next;
}

export function repairProject(project, {dryRun = false} = {}) {
  if (project.kind !== "prompt") throw new Error("프롬프트로 만든 프로젝트를 선택하세요.");
  const current = loadProject(project);
  const before = reviewMobile(current);
  const safe = before.actions.filter(action => action.safeToAutoRun);
  const skipped = before.actions.filter(action => !action.safeToAutoRun);
  if (!safe.length) {
    return {
      slug: project.slug,
      dryRun,
      changed: false,
      applied: [],
      skipped,
      beforeIssueCount: before.issues.length,
      afterIssueCount: before.issues.length,
      remainingIssues: before.issues,
    };
  }
  const previewPlan = applyRepairActions(current.plan, safe);
  if (!dryRun) {
    updatePlan(project, plan => applyRepairActions(plan, safe));
  }
  const after = reviewMobile(loadProject(project, previewPlan));
  return {
    slug: project.slug,
    dryRun,
    changed: !dryRun,
    applied: safe,
    skipped,
    beforeIssueCount: before.issues.length,
    afterIssueCount: after.issues.length,
    remainingIssues: after.issues,
  };
}
