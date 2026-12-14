import { createHostedEnrollmentLinks } from "./hosted-enrollment-link.mjs";

const enrollment = createHostedEnrollmentLinks({
  origins: process.env.CLOUD_HOSTED_ENROLLMENT_ORIGINS?.split(",") ?? [],
  key: process.env.CLOUD_HOSTED_ENROLLMENT_KEY,
  userPoolId: process.env.COGNITO_USER_POOL_ID,
  clientId: process.env.COGNITO_CLIENT_ID
});

export const handler = event => enrollment.customMessage(event);
