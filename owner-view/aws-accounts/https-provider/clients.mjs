import { ACMClient, DescribeCertificateCommand } from "@aws-sdk/client-acm";
import { CloudFrontClient, GetDistributionCommand } from "@aws-sdk/client-cloudfront";

export function createHttpsProviderClients() {
  const acm = new ACMClient({ region: "us-east-1", maxAttempts: 1 });
  const edge = new CloudFrontClient({ region: "us-east-1", maxAttempts: 1 });
  return {
    readCertificate: async (arn, abortSignal) =>
      (await acm.send(new DescribeCertificateCommand({ CertificateArn: arn }), { abortSignal })).Certificate,
    readDistribution: async (id, abortSignal) =>
      (await edge.send(new GetDistributionCommand({ Id: id }), { abortSignal })).Distribution,
  };
}
