import { createProductionWebsiteWorkHandler } from "../../../owner-view/aws-accounts/production-website-job.mjs";
import { createProductionWebsiteObserver } from "./production-website-observer.mjs";

const cluster = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/;
const credential = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:paige-cloud\/github-production-website-observer-[A-Za-z0-9]{6}$/;
const observer = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:paige-cloud-production-website-observer:[1-9][0-9]{0,9}$/;
const fieldLimit = 768 * 1024;

export function createProductionWebsiteObserverRuntime({ functionArn, clusterArn, credentialArn }, {
  executeStatement, cloudFormation, cloudFront, observePublicFiles,
}) {
  const account = cluster.exec(clusterArn)?.[1];
  if (!account || credential.exec(credentialArn)?.[1] !== account || observer.exec(functionArn)?.[1] !== account ||
      [executeStatement, cloudFormation, cloudFront].some(port => typeof port !== "function")) {
    throw new TypeError("Exact Ohio production website observer configuration required");
  }

  async function query(sql, params, signal) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
    const parameters = Object.entries(params).map(([name, value]) => {
      if (typeof value === "string" && Buffer.byteLength(value) <= 8192) return { name, value: { stringValue: value } };
      if (name === "attempt" && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647) {
        return { name, value: { longValue: value } };
      }
      throw new TypeError("Invalid website observer query parameter");
    });
    const response = await executeStatement({ database: "paige_cloud", resourceArn: clusterArn, secretArn: credentialArn,
      sql, parameters }, bounded);
    if (bounded.aborted || response?.records?.length !== 1 || response.records[0]?.length !== 1) {
      throw new Error("Invalid website observer readback");
    }
    const field = response.records[0][0];
    if (field?.isNull === true) return null;
    if (typeof field?.stringValue !== "string" || Buffer.byteLength(field.stringValue) > fieldLimit) {
      throw new Error("Invalid website observer result");
    }
    return JSON.parse(field.stringValue);
  }

  return createProductionWebsiteWorkHandler({ functionArn, mode: "observe", queryWork: query,
    openCarrier(target) {
      if (target?.stackId?.split(":")[4] !== account) throw new Error("Foreign website target");
      return createProductionWebsiteObserver({ target, cloudFormation, cloudFront, queryObserver: query, observePublicFiles });
    },
  });
}
