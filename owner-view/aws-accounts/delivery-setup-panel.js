function deliverySetupPanel(app, applicationsPath, scope, isCurrent) {
  const panel = document.createElement("details");
  panel.className = "environment-settings guided-delivery-setup";
  panel.innerHTML = `
    <summary>Connect a repository</summary>
    <p role="status"></p>
    <p data-delivery-repository hidden></p>
    <button type="button" class="plain-button" data-delivery-authorize hidden>Authorize GitHub</button>
    <label class="organization-picker" data-delivery-ref hidden>Eligible branch <select></select></label>
    <button type="button" class="plain-button" data-delivery-connect hidden>Connect branch</button>
    <label data-delivery-workflow hidden>GitHub workflow <textarea rows="6" readonly></textarea></label>
    <button type="button" class="plain-button" data-delivery-copy hidden>Copy workflow</button>
    <a class="mission-link" data-delivery-pr hidden>Open GitHub review</a>
    <p data-delivery-release hidden></p>
    <a class="mission-link" data-delivery-open hidden>Open private Preview</a>
    <button type="button" class="plain-button" data-delivery-rollback hidden>Review rollback</button>
    <button type="button" class="plain-button" data-delivery-refresh hidden>Refresh status</button>`;
  const status = panel.querySelector("[role=status]");
  const repository = panel.querySelector("[data-delivery-repository]");
  const authorize = panel.querySelector("[data-delivery-authorize]");
  const branch = panel.querySelector("[data-delivery-ref]");
  const refs = branch.querySelector("select");
  const connect = panel.querySelector("[data-delivery-connect]");
  const workflow = panel.querySelector("[data-delivery-workflow]");
  const content = workflow.querySelector("textarea");
  const copy = panel.querySelector("[data-delivery-copy]");
  const pull = panel.querySelector("[data-delivery-pr]");
  const release = panel.querySelector("[data-delivery-release]");
  const open = panel.querySelector("[data-delivery-open]");
  const rollback = panel.querySelector("[data-delivery-rollback]");
  const refresh = panel.querySelector("[data-delivery-refresh]");
  const path = `/api/cloud/v1${applicationsPath}/${encodeURIComponent(app.id)}/environments/preview/delivery/setup`;
  const sameScope = value => value?.organization === scope.organization && value.project === scope.project &&
    value.application === app.id && value.environment === "preview";
  const current = () => panel.open && panel.isConnected && isCurrent();
  let check = 0;
  let state;
  let rollbackTarget;
  let pendingConnection;
  const phases = {
    authorization_required: "Authorize the repository in GitHub once to start private Preview setup.",
    choose_ref: "Choose an authorized branch for this Preview.",
    workflow_required: "Add the generated workflow to your repository to start the first deployment.",
    awaiting_build: "Waiting for the next eligible GitHub build.",
    building: "GitHub is building the approved revision.",
    checking: "Cloud is verifying the build and release.",
    serving: "Private Preview is serving the verified release.",
    failed: "Deployment could not finish. Check the GitHub run and refresh the release status.",
  };

  function validLink(value, host, matcher) {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password ||
          (host && url.hostname !== host) || (matcher && !matcher.test(url.pathname))) return null;
      return url;
    } catch { return null; }
  }

  function render(setup) {
    state = setup;
    if (setup && setup.phase !== "choose_ref") pendingConnection = null;
    rollbackTarget = null;
    for (const control of [repository, authorize, branch, connect, workflow, copy, pull, release, open, rollback]) {
      control.hidden = true;
    }
    for (const anchor of [open, pull]) anchor.removeAttribute("href");
    status.textContent = setup ? phases[setup.phase] : "Repository setup is unavailable for this Preview.";
    refresh.hidden = false;
    if (!setup) {
      content.value = "";
      return;
    }
    if (typeof setup.repository?.name === "string") {
      repository.textContent = setup.repository.name;
      repository.hidden = false;
    }
    authorize.hidden = !setup.actions?.authorize;
    const branches = Array.isArray(setup.eligibleRefs) ? setup.eligibleRefs.filter(
      ref => typeof ref === "string" && /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(ref)) : [];
    refs.replaceChildren(...branches.map(ref => new Option(ref.slice("refs/heads/".length), ref)));
    branch.hidden = connect.hidden = !setup.actions?.connect || !branches.length ||
      !/^[1-9][0-9]{0,19}$/.test(setup.repository?.id ?? "");
    if (typeof setup.workflow?.yaml === "string" && setup.workflow.yaml.length <= 16_384) {
      content.value = setup.workflow.yaml;
      workflow.hidden = copy.hidden = false;
      const review = validLink(setup.workflow.reviewUrl, "github.com", /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/);
      if (review) {
        pull.href = review.href;
        pull.hidden = false;
      }
    } else {
      content.value = "";
    }
    const serving = setup.serving;
    const url = validLink(serving?.url);
    if (setup.phase === "serving" && /^[a-f0-9]{40}$/.test(serving?.commit ?? "")) {
      release.textContent = `Deployed commit · ${serving.commit}`;
      release.hidden = false;
      if (url) {
        open.href = url.href;
        open.hidden = false;
      }
      const previous = setup.rollback;
      if (setup.actions?.rollback && previous &&
          /^[a-f0-9]{40}$/.test(previous.commit ?? "") && typeof previous.operationId === "string" &&
          typeof serving.operationId === "string") {
        rollbackTarget = { commit: previous.commit, targetOperationId: previous.operationId, expectedOperation: serving.operationId };
        rollback.textContent = "Review rollback";
        rollback.hidden = false;
      }
    }
  }

  async function read() {
    if (!current()) return;
    const attempt = ++check;
    render(null);
    status.textContent = "Checking repository and deployment…";
    try {
      const setup = await requestJson(path, "GET");
      if (!current() || check !== attempt) return;
      if (!sameScope(setup?.scope) || setup.contract !== "paige.cloud.delivery.setup.v1" ||
          !Object.hasOwn(phases, setup.phase)) throw new Error("Invalid scoped delivery setup");
      render(setup);
    } catch (error) {
      if (!current() || check !== attempt) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
        return;
      }
      render(null);
      if (![403, 404].includes(error.status)) status.textContent = "Deployment status could not be verified. Refresh to retry.";
    }
  }

  let performing = false;
  async function submit(intent) {
    if (!current() || performing) return;
    performing = true;
    const attempt = ++check;
    for (const button of [authorize, connect, rollback, refresh]) button.disabled = true;
    try {
      const result = await requestJson(path, "POST", intent);
      if (!current() || check !== attempt) return;
      if (intent.action === "authorize") {
        const url = validLink(result.authorizationUrl, "github.com", /^(?:\/apps\/[A-Za-z0-9_-]+\/installations\/new|\/login\/oauth\/authorize)$/);
        if (!sameScope(result.scope) || !url) throw new Error("Invalid GitHub authorization");
        location.assign(url.href);
        return;
      }
      await read();
    } catch (error) {
      if (!current() || check !== attempt) return;
      if (error.status === 401) {
        clearWorkspace();
        location.replace("/sign-in");
        return;
      }
      status.textContent = "The change could not be confirmed. Refresh status before trying again.";
    } finally {
      performing = false;
      for (const button of [authorize, connect, rollback, refresh]) button.disabled = false;
    }
  }

  authorize.addEventListener("click", () => void submit({ action: "authorize" }));
  connect.addEventListener("click", () => {
    if (!state?.actions?.connect || !refs.value) return;
    if (pendingConnection?.repositoryId !== state.repository.id || pendingConnection?.ref !== refs.value) {
      pendingConnection = { action: "connect", operationId: crypto.randomUUID(), repositoryId: state.repository.id, ref: refs.value };
    }
    void submit(pendingConnection);
  });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(content.value);
      if (current()) status.textContent = "Workflow copied.";
    } catch {
      if (current()) {
        content.focus();
        content.select();
        status.textContent = "Copy the selected workflow.";
      }
    }
  });
  rollback.addEventListener("click", () => {
    if (!rollbackTarget || !current()) return;
    if (!rollbackTarget.operationId) {
      rollbackTarget.operationId = crypto.randomUUID();
      rollback.textContent = `Confirm rollback to ${rollbackTarget.commit.slice(0, 12)}`;
      return;
    }
    const { operationId, expectedOperation, targetOperationId } = rollbackTarget;
    void submit({ action: "rollback", operationId, expectedOperation, targetOperationId });
  });
  panel.addEventListener("toggle", read);
  refresh.addEventListener("click", read);
  return panel;
}

