import { readFile } from "node:fs/promises";

const returnPath = /^\/app\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*(?:\?entry=[a-zA-Z0-9_-]+)?$/;
const pageBody = '<body class="account-surface account-entry-page">';
const accountSource = new URL("../../../site/", import.meta.url);
const accountAssets = ["account.js", "account.css", "site.css", "instrument-sans.woff2", "instrument-sans-OFL.txt"];

// The release builder supplies a fixed application route. Query parameters
// from the customer never determine the destination of an account session.
export async function readHostedAccountAssets(applicationReturnPath) {
  if (typeof applicationReturnPath !== "string" ||
      (applicationReturnPath !== "/account.html" && !returnPath.test(applicationReturnPath))) {
    throw new TypeError("Expected an approved same-origin application return");
  }
  const page = await readFile(new URL("account-entry.html", accountSource), "utf8");
  if (!page.includes(pageBody)) throw new Error("Hosted account page template changed");
  const hostedPage = page.replace(pageBody, pageBody.slice(0, -1) + ' data-hosted-account-return="' + applicationReturnPath + '">')
    .replace('aria-label="PAIGE Cloud home"', 'aria-label="Home"')
    .replace("Back to PAIGE Cloud", "Back to site");
  const assets = await Promise.all(accountAssets.map(async name => [
    "account-assets/" + name, await readFile(new URL(name, accountSource)),
  ]));
  return new Map([
    ["account-entry.html", Buffer.from(hostedPage.replace(/(?:src|href)="\/(?:site\.css|account\.css|account\.js)"/g,
      attribute => attribute.replace('="/', '="/account-assets/')))],
    ...assets,
  ]);
}
