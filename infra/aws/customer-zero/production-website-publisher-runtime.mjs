import { createProductionWebsiteWorkHandler } from "../../../owner-view/aws-accounts/production-website-job.mjs";
import { createProductionWebsiteCarrier, websiteStagedReceiptSql } from "./production-website-carrier.mjs";

const cluster = /^arn:aws:rds:us-east-2:([0-9]{12}):cluster:[A-Za-z][A-Za-z0-9-]{0,62}$/;
const credential = /^arn:aws:secretsmanager:us-east-2:([0-9]{12}):secret:paige-cloud\/github-production-website-publisher-[A-Za-z0-9]{6}$/;
const publisher = /^arn:aws:lambda:us-east-2:([0-9]{12}):function:paige-cloud-production-website-publisher:[1-9][0-9]{0,9}$/;
const findPublisherWork = `SELECT CAST(private.read_github_production_website_publisher_job_v1(
  CAST(:tenant AS uuid),:project,:application,CAST(:operation AS uuid),CAST(:work AS uuid)) AS text)`;
const fieldLimit = 768 * 1024;
const stagedVersionsLimit = 512 * 1024;

export function createProductionWebsitePublisherRuntime({ functionArn, clusterArn, credentialArn }, {
  executeStatement, cloudFormation, cloudFront, s3, releaseEvidence,
}) {
  const account = cluster.exec(clusterArn)?.[1];
  if (!account || credential.exec(credentialArn)?.[1] !== account || publisher.exec(functionArn)?.[1] !== account ||
      [executeStatement, cloudFormation, cloudFront, s3]
        .some(port => typeof port !== "function") ||
      [releaseEvidence?.readPolicy, releaseEvidence?.openEvidenceReader, releaseEvidence?.verifyAttemptUpload]
        .some(port => typeof port !== "function")) {
    throw new TypeError("Exact Ohio production website publisher configuration required");
  }

  async function query(sql, params, signal) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
    if (bounded.aborted) throw new Error("Production website publisher query expired");
    const staged = sql === websiteStagedReceiptSql;
    const parameters = Object.entries(params).map(([name, value]) => {
      if (staged && name === "versions" && value === null && params.mode === "read") {
        return { name, value: { isNull: true } };
      }
      const byteLimit = staged && name === "versions" ? stagedVersionsLimit
        : name === "arguments" || (staged && name === "selection") ? 12_288 : 8192;
      if (typeof value === "string" && Buffer.byteLength(value) <= byteLimit) {
        return { name, value: { stringValue: value } };
      }
      if (name === "attempt" && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647) {
        return { name, value: { longValue: value } };
      }
      throw new TypeError("Invalid website publisher query parameter");
    });
    // A standalone Data API statement commits before it acknowledges. An
    // uncertain response is reconciled by the carrier before another send.
    const response = await executeStatement({ database: "paige_cloud", resourceArn: clusterArn, secretArn: credentialArn,
      sql, parameters, ...(staged && { formatRecordsAs: "JSON" }) }, bounded);
    if (staged) {
      // JSON results support receipts larger than the binary result row limit.
      const formatted = response?.formattedRecords;
      if (bounded.aborted || typeof formatted !== "string" || Buffer.byteLength(formatted) > fieldLimit * 2) {
        throw new Error("Invalid website staged receipt readback");
      }
      const rows = JSON.parse(formatted);
      if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || Object.keys(rows[0]).length !== 1) {
        throw new Error("Invalid website staged receipt rows");
      }
      if (rows[0].receipt === null) return null;
      if (typeof rows[0].receipt !== "string" || Buffer.byteLength(rows[0].receipt) > fieldLimit) {
        throw new Error("Invalid website staged receipt");
      }
      return JSON.parse(rows[0].receipt);
    }
    if (bounded.aborted || response?.records?.length !== 1 || response.records[0]?.length !== 1) {
      throw new Error("Invalid website publisher readback");
    }
    const field = response.records[0][0];
    if (field?.isNull === true) return null;
    if (typeof field?.stringValue !== "string" || Buffer.byteLength(field.stringValue) > fieldLimit) {
      throw new Error("Invalid website publisher result");
    }
    return JSON.parse(field.stringValue);
  }

  return createProductionWebsiteWorkHandler({ functionArn, mode: "execute",
    queryWork: (_sql, parameters, signal) => query(findPublisherWork, parameters, signal),
    openCarrier(target, _signal, job) {
      if (target?.stackId?.split(":")[4] !== account) throw new Error("Foreign website target");
      return createProductionWebsiteCarrier({ target, job, queryPublisher: query, cloudFormation, cloudFront, s3,
        releaseEvidence });
    },
  });
}
