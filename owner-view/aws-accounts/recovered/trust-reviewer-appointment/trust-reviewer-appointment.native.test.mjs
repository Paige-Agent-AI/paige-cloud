import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import { createAccountHandler } from "./handler.mjs";
import { createSourceReviewerAppointment, createSourceReviewerAppointmentWorker } from "./source-reviewer-appointment.mjs";

const database = "paige_trust_source_review_fixture";
const port = Number(process.env.PAIGE_TRUST_PROOF_PORT);
assert(Number.isInteger(port) && port >= 1024 && port <= 65535, "disposable appointment database port required");
const origin = "https://cloud.example.test";
const edgeKey = randomBytes(32).toString("hex");
const ids = {
  owner: "20000000-0000-4000-8000-000000000001",
  reviewer: "20000000-0000-4000-8000-000000000002",
  organization: "20000000-0000-4000-8000-000000000010"
};
const accounts = "paige_accounts_appointment_fixture";
const appointment = "paige_trust_appointment_fixture";
const observer = "paige_trust_observer_fixture";
const roles = {
  [accounts]: "paige_cloud_account_runtime",
  [appointment]: "paige_cloud_trust_appointment_runtime",
  [observer]: "paige_cloud_trust_appointment_observer"
};
const passwords = Object.fromEntries(Object.keys(roles).map(login => [login, randomBytes(24).toString("base64url")]));
const cleanEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
const psqlArgs = ["-XqAtw", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
  "-h", "127.0.0.1", "-p", String(port), "-d", database];

const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
function sql(user, statement, expectedError) {
  const env = { ...cleanEnvironment, PGSSLMODE: "disable", PGCONNECT_TIMEOUT: "3" };
  if (passwords[user]) env.PGPASSWORD = passwords[user];
  const result = spawnSync("psql", [...psqlArgs, "-U", user], {
    env, input: statement, timeout: 8000, encoding: "utf8", windowsHide: true
  });
  assert.ifError(result.error);
  if (expectedError) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expectedError);
  } else {
    assert.equal(result.status, 0, user + " SQL failed (" + (result.stderr.match(/\b[A-Z0-9]{5}: /)?.[0] ?? "no SQLSTATE") + ")");
  }
  return result.stdout.trim();
}

function setAppointment({ actor, scope, reviewer, action, expectedVersion }, user = appointment, expectedError) {
  const parameters = [actor, scope.organization, scope.project, scope.application, scope.environment,
    reviewer, action, expectedVersion].map(literal);
  const returned = sql(user, "select cloud_accounts.change_source_reviewer_appointment(" + parameters.join(",") + ");", expectedError);
  return returned ? JSON.parse(returned) : null;
}
const eligible = () => sql("postgres", `
  set role paige_trust_review_reader;
  select delegation_version from paige_trust.read_source_reviewer_delegation(
    '10000000-0000-4000-8000-000000000001','workspace:app','preview','github','42',
    '10000000-0000-4000-8000-000000000003','321');
`);
const currentAppointment = (user = observer, expectedError) => {
  const json = sql(user, `
    select cloud_accounts.read_current_source_reviewer_appointment(
      '${ids.organization}', 'workspace', 'app', 'preview', '${ids.reviewer}');
  `, expectedError);
  return json ? JSON.parse(json) : null;
};
const environment = scope => "/api/cloud/v1/organizations/" + ids.organization
  + "/projects/workspace/applications/app/environments/" + scope + "/source-reviewers";

async function rejectExpiryBehindTrustLock(postAppointment) {
  const statement = `
    begin;
    select id from paige_trust.source_review_scopes where application_id = 'workspace:app' for update;
    select 'scope-locked';
    select pg_sleep(4);
    commit;
  `;
  const lock = spawn("psql", [...psqlArgs, "-U", "postgres"], {
    env: { ...cleanEnvironment, PGSSLMODE: "disable", PGCONNECT_TIMEOUT: "3" },
    stdio: ["pipe", "pipe", "inherit"], windowsHide: true
  });
  const finished = once(lock, "exit");
  const lines = createInterface({ input: lock.stdout });
  const acquired = (async () => {
    for await (const line of lines) {
      if (line === "scope-locked") return;
    }
    throw new Error("Trust scope lock was not acquired");
  })();
  lock.stdin.end(statement);
  try {
    await acquired;
    sql("postgres", "update cloud_accounts.trust_appointment_bindings"
      + " set verified_until=clock_timestamp()+interval '1.5 seconds';");
    const startedAt = performance.now();
    assert.equal((await postAppointment()).status, 404);
    assert(performance.now() - startedAt >= 1800, "request did not wait behind the Trust scope lock");
    assert.equal(sql("postgres", `
      select count(*) from paige_trust.source_reviewer_delegation d
      join paige_trust.source_review_scopes s on s.id=d.scope_id where s.application_id='workspace:app';
    `), "0");
  } finally {
    const [code] = await finished;
    assert.equal(code, 0);
    sql("postgres", "update cloud_accounts.trust_appointment_bindings"
      + " set verified_until=clock_timestamp()+interval '14 days';");
  }
}

test("a signed-in Cloud project owner changes the original Trust appointment through its dedicated connection", async () => {
  assert.equal(sql("postgres", `
    select current_database() where exists (select 1 from cloud_accounts.organizations where id = '${ids.organization}')
      and (select count(*) from pg_database where not datistemplate and datname <> 'postgres') = 1;
  `), database);
  sql("postgres", Object.entries(roles).map(([login, role]) => `
    create role ${login} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password ${literal(passwords[login])};
    grant ${role} to ${login} with inherit true, set false, admin false;
  `).join("\n"));
  for (const login of [accounts, appointment, observer]) {
    assert.equal(sql(login, "select session_user;"), login);
    sql(login, "select * from cloud_accounts.trust_appointment_bindings;", /42501/);
  }
  const attempt = { actor: ids.owner, reviewer: ids.reviewer, action: "appoint", expectedVersion: 0,
    scope: { organization: ids.organization, project: "workspace", application: "app", environment: "preview" } };
  setAppointment(attempt, accounts, /42501/);
  setAppointment(attempt, observer, /42501/);
  currentAppointment(accounts, /42501/);
  currentAppointment(appointment, /42501/);

  // Credential issuance is synthetic. Session verification, account linkage,
  // origin checks, the route and its transaction are the existing Cloud path.
  const subjects = ["owner", "reviewer", "foreign"];
  const identity = {
    signIn(email) { return { token: "fixture." + email.split("@")[0] + ".signature", lifetimeSeconds: 900 }; },
    verify(token) {
      const subject = token.split(".")[1];
      return subjects.includes(subject) ? { issuer: "fixture-cloud", subject, email: subject + "@example.test" } : null;
    }
  };
  const records = {
    reserveAccountEmail: () => true,
    recordIdentity: user => sql(accounts, "select cloud_accounts.record_verified_identity("
      + [user.issuer, user.subject, user.email].map(literal).join(",") + ");"),
    findIdentity: user => sql(accounts, "select cloud_accounts.find_verified_identity("
      + [user.issuer, user.subject].map(literal).join(",") + ");")
  };
  const worker = createSourceReviewerAppointmentWorker(({ sql: statement, parameters }) => {
    const bindings = Object.fromEntries(parameters.map(p => [p.name, literal(p.value.stringValue)]));
    const result = sql(appointment, statement.replace(/(?<!:):([a-z]+)\b/g, (_, key) => {
      assert(Object.hasOwn(bindings, key), "unbound worker SQL parameter");
      return bindings[key];
    }));
    return { records: [[result ? { stringValue: result } : { isNull: true }]] };
  });
  const functionArn = "arn:aws:lambda:us-east-2:111111111111:function:synthetic-trust-appointment:17";
  let loseNextWorkerReply = false;
  const transport = createSourceReviewerAppointment({
    functionArn, async invoke(invocation) {
      assert.equal(invocation.functionArn, functionArn);
      const result = await worker(invocation.event);
      if (loseNextWorkerReply) {
        loseNextWorkerReply = false;
        throw new Error("Synthetic lost managed response");
      }
      return { StatusCode: 200, ExecutedVersion: "17",
        Payload: Buffer.from(JSON.stringify(result)) };
    }
  });
  const handler = createAccountHandler({ origin, edgeKey, identity, records, enrollmentMode: "members",
    sourceReviewerAppointment: transport });
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const result = await handler({
      rawPath: new URL(request.url, origin).pathname,
      requestContext: { http: { method: request.method } },
      headers: { ...request.headers, "x-paige-cloud-edge": edgeKey },
      cookies: request.headers.cookie ? [request.headers.cookie] : [],
      body: Buffer.concat(chunks).toString()
    });
    response.writeHead(result.statusCode, { ...result.headers, ...(result.cookies && { "set-cookie": result.cookies }) });
    response.end(result.body);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = "http://127.0.0.1:" + server.address().port;
  const post = (path, value, headers = {}) => fetch(address + path, {
    method: "POST", body: JSON.stringify(value), headers: { origin, "content-type": "application/json", ...headers }
  });
  const signIn = async subject => {
    const response = await post("/api/cloud/auth/sign-in", { email: subject + "@example.test", password: "fixture" });
    assert.equal(response.status, 204);
    return response.headers.getSetCookie()[0].split(";")[0];
  };
  try {
    const [owner, member, foreign] = await Promise.all(subjects.map(signIn));
    const route = environment("preview");
    const appoint = { reviewer: ids.reviewer, action: "appoint", expectedVersion: 0 };
    assert.equal((await post(route, appoint)).status, 401);
    assert.equal((await post(route, appoint, { cookie: owner, origin: "https://foreign.example.test" })).status, 403);
    assert.equal((await post(route, appoint, { cookie: owner, "x-paige-engineering-agent": "fixture" })).status, 401);
    assert.equal((await post(route, { ...appoint, providerReviewerId: "999" }, { cookie: owner })).status, 400);
    assert.equal((await post(route, { ...appoint, reviewer: ids.owner }, { cookie: owner })).status, 400);
    assert.equal((await post(route, appoint, { cookie: member })).status, 400);
    assert.equal((await post(route, { ...appoint, reviewer: ids.owner }, { cookie: member })).status, 404);
    assert.equal((await post(route, appoint, { cookie: foreign })).status, 404);
    assert.equal((await post(environment("production"), appoint, { cookie: owner })).status, 404);
    assert.equal(eligible(), "");
    assert.equal(currentAppointment(), null);
    await rejectExpiryBehindTrustLock(() => post(route, appoint, { cookie: owner }));
    const success = await post(route, appoint, { cookie: owner });
    assert.equal(success.status, 200);
    assert.deepEqual(await success.json(), { action: "appoint", reviewer: ids.reviewer, version: 1 });
    assert.equal(eligible(), "1");
    assert.equal(currentAppointment().version, 1);
    assert.equal((await post(route, appoint, { cookie: owner })).status, 409);
    sql("postgres", "update cloud_accounts.memberships set revoked_at=clock_timestamp() where account_id=" + literal(ids.owner) + ";");
    assert.equal(currentAppointment(), null);
    assert.equal(eligible(), "1");
    sql("postgres", "update cloud_accounts.memberships set revoked_at=null where account_id=" + literal(ids.owner) + ";");
    assert.equal(currentAppointment(), null);
    loseNextWorkerReply = true;
    const unresolved = await post(route, { ...appoint, expectedVersion: 1 }, { cookie: owner });
    assert.equal(unresolved.status, 503);
    assert.deepEqual(await unresolved.json(), { error: "reviewer_appointment_outcome_unknown" });
    assert.equal(currentAppointment().version, 2);
    sql("postgres", "update cloud_accounts.trust_appointment_bindings set revoked_at=clock_timestamp();");
    assert.equal(currentAppointment(), null);
    assert.equal(eligible(), "2");
    assert.equal((await post(route, { ...appoint, expectedVersion: 2 }, { cookie: owner })).status, 404);
    sql("postgres", "update cloud_accounts.trust_appointment_bindings set revoked_at=null;");
    assert.equal(currentAppointment(), null);
    assert.equal((await post(route, { ...appoint, expectedVersion: 2 }, { cookie: owner })).status, 200);
    assert.equal(currentAppointment().version, 3);
    sql("postgres", "update cloud_accounts.trust_appointment_bindings set provider_reviewer_id='322';");
    assert.equal(currentAppointment(), null);
    sql("postgres", "update cloud_accounts.trust_appointment_bindings set provider_reviewer_id='321';");
    assert.equal(currentAppointment(), null);
    assert.equal((await post(route, { ...appoint, expectedVersion: 3 }, { cookie: owner })).status, 200);
    assert.equal(currentAppointment().version, 4);
    sql("postgres", `delete from cloud_accounts.registry_grants where account_id='${ids.reviewer}';`);
    assert.equal(currentAppointment(), null);
    sql("postgres", `insert into cloud_accounts.registry_grants values ('${ids.organization}','workspace','${ids.reviewer}','member');`);
    assert.equal(currentAppointment(), null);
    assert.equal((await post(route, { ...appoint, expectedVersion: 4 }, { cookie: owner })).status, 200);
    assert.equal(currentAppointment().version, 5);
    sql("postgres", `update cloud_accounts.memberships set revoked_at=clock_timestamp() where account_id='${ids.reviewer}';`);
    assert.equal(currentAppointment(), null);
    sql("postgres", `update cloud_accounts.memberships set revoked_at=null where account_id='${ids.reviewer}';`);
    assert.equal(currentAppointment(), null);
    assert.equal((await post(route, { ...appoint, expectedVersion: 5 }, { cookie: owner })).status, 200);
    assert.equal(currentAppointment().version, 6);
    sql("postgres", "update cloud_accounts.repository_bindings set revoked_at=clock_timestamp();");
    assert.equal(currentAppointment(), null);
    assert.equal(eligible(), "6");
    assert.equal((await post(route, { ...appoint, expectedVersion: 6 }, { cookie: owner })).status, 404);
    const withdrawal = await post(route, { ...appoint, action: "withdraw", expectedVersion: 6 }, { cookie: owner });
    assert.equal(withdrawal.status, 200);
    assert.deepEqual(await withdrawal.json(), { action: "withdraw", reviewer: ids.reviewer, version: 7 });
    assert.equal(eligible(), "");
    sql("postgres", "update cloud_accounts.memberships set revoked_at=clock_timestamp() where account_id=" + literal(ids.owner) + ";");
    assert.equal((await post(route, { ...appoint, action: "withdraw", expectedVersion: 7 }, { cookie: owner })).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
