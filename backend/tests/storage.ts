import { promises as fs } from "fs";
import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  DeleteBucketPolicyCommand,
  DeleteBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3";

import ConfigLibrary from "../src/lib/config";

// MinIO: the compose service locally, the minio service in CI. Each test worker has its own bucket.
const S3_TEST_ENDPOINT =
  process.env.TEST_S3_ENDPOINT || (process.env.GITLAB_CI === "true" ? "http://minio:9000" : "http://127.0.0.1:9000");
const S3_TEST_BUCKET = process.env.TEST_MEDIA_BUCKET || "refract-media-test";

/** The environment that stores media in the test MinIO, for withEnvironment(). */
export const S3_TEST_ENVIRONMENT = {
  MEDIA_STORAGE: "s3",
  S3_BUCKET: S3_TEST_BUCKET,
  S3_REGION: process.env.GITLAB_CI === "true" ? "local" : "us-east-1",
  S3_ENDPOINT: S3_TEST_ENDPOINT,
  S3_FORCE_PATH_STYLE: "true",
  S3_KEY_PREFIX: "uploads",
  S3_PUBLIC_BASE_URL: `${S3_TEST_ENDPOINT}/${S3_TEST_BUCKET}`,
};

const preparedS3Buckets = new Set<string>();
const isolatedS3Buckets = new Map<string, NonNullable<ReturnType<typeof getS3TestConfig>>>();

function trimSlashes(value: string): string {
  return value.replace(/^\/+|\/+$/g, "");
}

function joinPathSegments(...segments: Array<string | undefined>): string {
  return segments
    .map((segment) => (segment ? trimSlashes(segment) : ""))
    .filter((segment) => segment.length > 0)
    .join("/");
}

function getS3TestConfig() {
  const mediaConfig = ConfigLibrary.getMediaConfig();
  if (mediaConfig.storage !== "s3") {
    return null;
  }

  const bucketValue = mediaConfig.s3.bucket.trim().replace(/^s3:\/\//, "");
  const bucketParts = bucketValue.split("/").filter((part) => part.length > 0);
  const [bucketName, ...bucketPathParts] = bucketParts;

  if (!bucketName) {
    throw new Error("config.media.s3.bucket must include a bucket name");
  }

  return {
    bucketName,
    bucketPath: bucketPathParts.join("/"),

    keyPrefix: mediaConfig.s3.keyPrefix,

    region: mediaConfig.s3.region,
    endpoint: mediaConfig.s3.endpoint,

    forcePathStyle: mediaConfig.s3.forcePathStyle === true,
  };
}

function getS3Client(config: NonNullable<ReturnType<typeof getS3TestConfig>>): S3Client {
  console.log(`Creating S3 client for bucket "${config.bucketName}" at endpoint "${config.endpoint}"`);
  return new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
  });
}

export async function ensureS3BucketReady() {
  const config = getS3TestConfig();
  if (!config || preparedS3Buckets.has(config.bucketName)) {
    return;
  }

  const client = getS3Client(config);

  try {
    await client.send(new HeadBucketCommand({ Bucket: config.bucketName }));
  } catch (error: any) {
    try {
      await client.send(new CreateBucketCommand({ Bucket: config.bucketName }));
    } catch (createError: any) {
      // say what the store answered: a refused key and a stopped MinIO need different fixes
      throw new Error(
        `Failed to prepare S3 test bucket "${config.bucketName}" at ${config.endpoint} (${createError?.name}: ${createError?.message}). Start MinIO with \`docker compose up -d minio minio_setup\` in backend/.`,
        { cause: createError },
      );
    }
  }

  await client.send(new DeleteBucketPolicyCommand({ Bucket: config.bucketName }));

  preparedS3Buckets.add(config.bucketName);
  if (config.bucketName === process.env.TEST_MEDIA_BUCKET) isolatedS3Buckets.set(config.bucketName, config);
}

export async function clearS3BucketObjects(config = getS3TestConfig()) {
  if (!config) {
    return;
  }

  const client = getS3Client(config);
  const prefix = joinPathSegments(config.bucketPath, config.keyPrefix);

  let continuationToken: string | undefined;
  do {
    const listResponse = await client.send(
      new ListObjectsV2Command({
        Bucket: config.bucketName,
        Prefix: prefix.length > 0 ? `${prefix}/` : undefined,
        ContinuationToken: continuationToken,
      }),
    );

    if (listResponse.Contents && listResponse.Contents.length > 0) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: config.bucketName,
          Delete: {
            Objects: listResponse.Contents.filter((item) => item.Key).map((item) => ({
              Key: item.Key!,
            })),
          },
        }),
      );
    }

    continuationToken = listResponse.IsTruncated ? listResponse.NextContinuationToken : undefined;
  } while (continuationToken);
}

export async function prepareConfiguredMediaStorage() {
  const mediaConfig = ConfigLibrary.getMediaConfig();

  if (mediaConfig.storage === "local") {
    await fs.mkdir(mediaConfig.local.dataDir, { recursive: true });
    return;
  }

  await ensureS3BucketReady();
  await clearS3BucketObjects();
}

export async function cleanupConfiguredMediaStorage() {
  const mediaConfig = ConfigLibrary.getMediaConfig();

  if (mediaConfig.storage === "s3") {
    await clearS3BucketObjects();
  }
}

/** Only the runner's disposable bucket is deleted, never a configured shared bucket. */
export async function cleanupIsolatedMediaBuckets() {
  for (const [bucketName, config] of isolatedS3Buckets) {
    await clearS3BucketObjects(config);
    const client = getS3Client(config);
    try {
      await client.send(new DeleteBucketCommand({ Bucket: bucketName }));
    } finally {
      client.destroy();
    }
    isolatedS3Buckets.delete(bucketName);
    preparedS3Buckets.delete(bucketName);
  }
}
