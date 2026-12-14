import { isDeepStrictEqual } from "node:util";
import { createProductionStaticWebsiteServingCheck } from "./production-static-website-publisher.mjs";
import { createProductionWebsiteAwsPorts } from "./production-website-aws.mjs";
import { createProductionWebsiteHttpsObserver } from "./production-website-observation.mjs";

const scopedWork = "CAST(:work AS uuid),CAST(:attempt AS integer),CAST(:tenant AS uuid),:project,:application";
const readEffect = `SELECT CAST(private.read_github_production_website_observer_effect_v1(${scopedWork}) AS text)`;
const settleEffect = `SELECT CAST(to_jsonb(private.record_github_production_website_observer_serving_v1(
  ${scopedWork},CAST(:receipt AS jsonb))) AS text)`;

// The serving worker has no GitHub, object storage or release execution
// credentials. Its only write is the original Work's serving receipt.
export function createProductionWebsiteObserver({ target, cloudFormation, cloudFront, queryObserver,
  observePublicFiles = createProductionWebsiteHttpsObserver() }) {
  if (typeof queryObserver !== "function") throw new TypeError("Protected website observation transport required");
  const bound = structuredClone(target);
  const { readCurrent, observeExecution } = createProductionWebsiteAwsPorts({ target: bound, cloudFormation, cloudFront,
    s3: async () => { throw new Error("Website observer has no storage access"); }, requireCurrentRelease: async () => false });
  const { organization: tenant, project, application } = bound.scope;
  const pointer = ({ workId: work, attempt }) => ({ work, attempt, tenant, project, application });
  return Object.freeze({ observe: createProductionStaticWebsiteServingCheck({ readCurrent, observeExecution, observePublicFiles,
    readRetainedRelease: (work, signal) => queryObserver(readEffect, pointer(work), signal),
    recordServing: (selection, receipt, signal) => isDeepStrictEqual(selection.target, bound) && queryObserver(settleEffect,
      { ...pointer(selection), receipt: JSON.stringify(receipt) }, signal),
  }) });
}
