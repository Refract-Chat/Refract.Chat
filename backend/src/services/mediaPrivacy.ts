import {
  GetBucketAclCommand,
  GetBucketPolicyCommand,
  GetObjectAclCommand,
  GetPublicAccessBlockCommand,
  ListObjectVersionsCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const PRIVACY_ERROR =
  "Media storage privacy could not be verified. Make the media bucket private and follow https://refract.chat/docs/install/storage before starting the server.";

function containsWildcard(value: unknown): boolean {
  if (typeof value === "string") return value.includes("*");
  if (Array.isArray(value)) return value.some(containsWildcard);
  return !!value && typeof value === "object" && Object.values(value).some(containsWildcard);
}

function assertPrivateAcl(acl: { Grants?: Array<{ Grantee?: { Type?: string; URI?: string } }> }) {
  if (
    !Array.isArray(acl.Grants) ||
    acl.Grants.some(
      ({ Grantee }) =>
        !Grantee || !["CanonicalUser", "AmazonCustomerByEmail"].includes(Grantee.Type ?? "") || Grantee.URI,
    )
  ) {
    throw new Error(PRIVACY_ERROR);
  }
}

/** AWS's block protects old object ACLs too. Compatible providers must prove each ACL. */
export async function verifyMediaStoragePrivacy(
  client: S3Client,
  bucket: string,
  compatibleEndpoint: boolean,
  options: { objectKey?: string; scanExisting?: boolean } = {},
): Promise<void> {
  try {
    try {
      const result = await client.send(new GetPublicAccessBlockCommand({ Bucket: bucket }));
      const block = result.PublicAccessBlockConfiguration;
      if (block?.BlockPublicAcls && block.IgnorePublicAcls && block.BlockPublicPolicy && block.RestrictPublicBuckets)
        return;
      // A supported but weakened block is never silently accepted.
      throw new Error(PRIVACY_ERROR);
    } catch (error: any) {
      const compatible =
        compatibleEndpoint && ["NotImplemented", "NoSuchPublicAccessBlockConfiguration"].includes(error?.name);
      if (!compatible) throw error;
    }

    try {
      const response = await client.send(new GetBucketPolicyCommand({ Bucket: bucket }));
      const policy = JSON.parse(response.Policy ?? "null");
      if (!policy || !Array.isArray(policy.Statement)) throw new Error(PRIVACY_ERROR);
      for (const statement of policy.Statement) {
        // Fail closed even for conditional public grants or NotPrincipal policies.
        if (
          statement.Effect === "Allow" &&
          (!statement.Principal || statement.NotPrincipal || containsWildcard(statement.Principal))
        ) {
          throw new Error(PRIVACY_ERROR);
        }
      }
    } catch (error: any) {
      if (error?.name !== "NoSuchBucketPolicy") throw error;
    }
    assertPrivateAcl(await client.send(new GetBucketAclCommand({ Bucket: bucket })));
    if (options.objectKey) {
      assertPrivateAcl(await client.send(new GetObjectAclCommand({ Bucket: bucket, Key: options.objectKey })));
    }
    if (options.scanExisting) {
      let keyMarker: string | undefined;
      let versionMarker: string | undefined;
      do {
        // Include old prefixes and versions: previously copied version URLs must
        // not keep working just because the current application no longer lists them.
        const page = await client.send(
          new ListObjectVersionsCommand({ Bucket: bucket, KeyMarker: keyMarker, VersionIdMarker: versionMarker }),
        );
        for (const object of page.Versions ?? []) {
          if (object.Key)
            assertPrivateAcl(
              await client.send(
                new GetObjectAclCommand({ Bucket: bucket, Key: object.Key, VersionId: object.VersionId }),
              ),
            );
        }
        if (page.IsTruncated && !page.NextKeyMarker) throw new Error(PRIVACY_ERROR);
        keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
        versionMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
      } while (keyMarker);
    }
  } catch {
    // Never leak bucket policies, account IDs, signed requests or credentials in errors.
    throw new Error(PRIVACY_ERROR);
  }
}
