import { readFileSync } from "node:fs";

function interval(start, end) {
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return { status: "unavailable" };
  if (to < from) throw new Error("GitHub receipt timestamps are out of order");
  return { status: to === from ? "same-reported-timestamp" : "measured", milliseconds: to - from };
}

function summarizeJob(job) {
  const jobStart = Date.parse(job.started);
  const jobEnd = Date.parse(job.completed);
  const stepNumbers = new Set();
  const steps = job.steps.map(step => {
    if (!Number.isSafeInteger(step.number) || step.number < 1 || stepNumbers.has(step.number)) {
      throw new Error("GitHub job step numbers must be unique and positive");
    }
    stepNumbers.add(step.number);
    if (Date.parse(step.start) < jobStart || Date.parse(step.end) > jobEnd) {
      throw new Error("GitHub step lies outside its job receipt");
    }
    return { number: step.number, name: step.name, interval: interval(step.start, step.end) };
  });
  return { jobId: job.id, name: job.name, interval: interval(job.started, job.completed), steps };
}

function summarize(receipt) {
  if (![receipt.id, receipt.workflow, receipt.attempt].every(value => Number.isSafeInteger(value) && value > 0) ||
      !/^(?!0{40}$)[a-f0-9]{40}$/.test(receipt.source ?? "") || receipt.event !== "push" || !Array.isArray(receipt.jobs) ||
      !Number.isSafeInteger(receipt.expectedJobCount) || receipt.expectedJobCount < 1 ||
      receipt.jobs.length !== receipt.expectedJobCount ||
      receipt.jobs.some(job => !Number.isSafeInteger(job?.id) || job.id < 1 || !Array.isArray(job.steps)) ||
      new Set(receipt.jobs.map(job => job.id)).size !== receipt.jobs.length) {
    throw new Error("Expected an exact GitHub push run and attempt receipt");
  }

  const sortedJobs = [...receipt.jobs].sort((left, right) => Date.parse(left.started) - Date.parse(right.started));
  const first = sortedJobs[0];
  const jobEndTimes = receipt.jobs.map(job => Date.parse(job.completed));
  const lastEndedAt = jobEndTimes.every(Number.isFinite) ? Math.max(...jobEndTimes) : null;
  // Jobs can overlap. The wall clock from receipt creation to the last job is
  // a separate measure from either job duration or consumed runner time.
  return {
    runId: receipt.id, workflowId: receipt.workflow, attempt: receipt.attempt, sourceCommit: receipt.source,
    outcome: receipt.conclusion,
    creationToFirstJob: sortedJobs.every(job => Number.isFinite(Date.parse(job.started)))
      ? interval(receipt.created, first.started) : { status: "unavailable" },
    creationToLastJob: Number.isFinite(lastEndedAt)
      ? interval(receipt.created, new Date(lastEndedAt).toISOString()) : { status: "unavailable" },
    jobs: sortedJobs.map(summarizeJob),
  };
}

const [input] = process.argv.slice(2);
const receipts = JSON.parse(readFileSync(input ?? 0, "utf8"));
if (!Array.isArray(receipts) || receipts.length === 0) throw new Error("At least one GitHub receipt is required");
console.log(JSON.stringify(receipts.map(summarize), null, 2));
