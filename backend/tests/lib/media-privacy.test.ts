import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { verifyMediaStoragePrivacy } from "../../src/services/mediaPrivacy";

const privateAcl = { Grants: [{ Grantee: { Type: "CanonicalUser", ID: "owner" }, Permission: "FULL_CONTROL" }] };
function client(replies: Record<string, any>) {
  return {
    send: async (command: any) => {
      const response = replies[command.constructor.name];
      if (response instanceof Error) throw response;
      if (typeof response === "function") return response(command.input);
      assert.ok(response, `unexpected ${command.constructor.name}`);
      return response;
    },
  } as any;
}
const namedError = (name: string) => Object.assign(new Error(name), { name });
const compatible = {
  GetPublicAccessBlockCommand: namedError("NotImplemented"),
  GetBucketPolicyCommand: namedError("NoSuchBucketPolicy"),
  GetBucketAclCommand: privateAcl,
  GetObjectAclCommand: privateAcl,
};

describe("S3 media privacy proof", () => {
  it("accepts complete AWS public-access blocks and rejects weakened blocks", async () => {
    const block = {
      BlockPublicAcls: true,
      IgnorePublicAcls: true,
      BlockPublicPolicy: true,
      RestrictPublicBuckets: true,
    };
    await verifyMediaStoragePrivacy(
      client({ GetPublicAccessBlockCommand: { PublicAccessBlockConfiguration: block } }),
      "test",
      false,
    );
    await assert.rejects(
      verifyMediaStoragePrivacy(
        client({
          GetPublicAccessBlockCommand: { PublicAccessBlockConfiguration: { ...block, IgnorePublicAcls: false } },
        }),
        "test",
        true,
      ),
      /privacy could not be verified/,
    );
  });
  it("supports private compatible bucket/object ACL responses and scans all existing pages", async () => {
    const checked: string[] = [];
    await verifyMediaStoragePrivacy(
      client({
        ...compatible,
        ListObjectVersionsCommand: ({ KeyMarker }: any) =>
          KeyMarker
            ? { Versions: [{ Key: "second", VersionId: "old" }] }
            : {
                Versions: [{ Key: "first", VersionId: "new" }],
                IsTruncated: true,
                NextKeyMarker: "next",
                NextVersionIdMarker: "v",
              },
        GetObjectAclCommand: ({ Key }: any) => {
          checked.push(Key);
          return privateAcl;
        },
      }),
      "test",
      true,
      { scanExisting: true },
    );
    assert.deepStrictEqual(checked, ["first", "second"]);
  });
  it("rejects public policies, public object ACLs and unverifiable APIs", async () => {
    for (const override of [
      {
        GetBucketPolicyCommand: {
          Policy: JSON.stringify({ Statement: [{ Effect: "Allow", Principal: "*", Action: "s3:GetObject" }] }),
        },
      },
      {
        GetObjectAclCommand: {
          Grants: [{ Grantee: { Type: "Group", URI: "http://acs.amazonaws.com/groups/global/AllUsers" } }],
        },
      },
      { GetBucketAclCommand: namedError("NotImplemented") },
      { GetBucketPolicyCommand: namedError("AccessDenied") },
    ])
      await assert.rejects(
        verifyMediaStoragePrivacy(client({ ...compatible, ...override }), "test", true, { objectKey: "private.txt" }),
        /privacy could not be verified/,
      );
    await assert.rejects(verifyMediaStoragePrivacy(client(compatible), "test", false), /privacy could not be verified/);
  });
});
