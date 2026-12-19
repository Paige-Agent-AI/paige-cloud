// STAGING-ONLY Cognito custom email sender for the isolated PAIGE Cloud
// staging user pool (us-east-2_jXAjAdTj5). Cognito encrypts the genuine
// confirmation/recovery code with the pool KMS key and hands it to this
// function; production-grade deployments decrypt it and send the customer
// email through their own SES identity. Staging has no readable mailbox, so
// this sender records the decrypted code to its CloudWatch log as the
// authorized qualification channel and performs no outbound delivery.
// Cognito still generates the code and enforces the real ConfirmSignUp /
// AdminSetUserPassword / InitiateAuth flow with the code the customer types.
// Never attach this function to a production pool: production customers must
// receive codes only in their own mailboxes, and no production path may log
// them.
// Cognito wraps the genuine code with the AWS Encryption SDK (KMS keyring)
// before handing it to a custom email sender. The SDK ships with the deploy
// package, and is imported lazily to keep local tests dependency-free.
let cryptoModule;
async function decryptCode(ciphertext, keyId, keyArn) {
  cryptoModule ??= await import("@aws-crypto/client-node");
  const { decrypt } = cryptoModule.buildClient(cryptoModule.CommitmentPolicy.REQUIRE_ENCRYPT_ALLOW_DECRYPT);
  const keyring = new cryptoModule.KmsKeyringNode({ generatorKeyId: keyId, keyIds: [keyArn] });
  const { plaintext } = await decrypt(keyring, Buffer.from(ciphertext, "base64"));
  return Buffer.from(plaintext).toString("utf8");
}

export const handler = async event => {
  const ciphertext = event?.request?.code;
  const email = event?.request?.userAttributes?.email;
  const { KEY_ID: keyId, KEY_ARN: keyArn } = process.env;
  if (typeof ciphertext === "string" && typeof email === "string" && keyId && keyArn) {
    try {
      const code = await decryptCode(ciphertext, keyId, keyArn);
      // One structured line per delivery; codes are single-use and short-lived.
      console.log(JSON.stringify({ stagingVerificationCode: { trigger: event.triggerSource, email, code } }));
    } catch (error) {
      // Name only: never log messages, tokens, codes or customer values.
      console.error("staging email sender failed", error?.name ?? "UnknownError");
    }
  }
  // The custom sender owns delivery; staging intentionally delivers nothing.
  return {};
};
