# Media storage

Uploaded files, avatars, banners, custom emoji and sounds are stored either on the server's disk or in S3-compatible object storage. Pick one with `MEDIA_STORAGE` in the [environment](../configure/environment.md#storage-and-limits).

All media is served through the API, never straight from storage. Message attachments need a signed-in member who can see the conversation. Avatars and other public images are served without signing in. Either way the bucket or folder itself stays private.

## On disk

```sh
MEDIA_STORAGE=local
DATA_DIR=/data
```

Files are written to `<DATA_DIR>/uploads/`. In the Docker setup, `/data` is `docker/data/refract/` on the host, so uploads survive container rebuilds and are part of your [backups](docker.md#backups). Anything outside `/data` is lost when the container is recreated.

## S3 and S3-compatible storage

```sh
MEDIA_STORAGE=s3
S3_BUCKET=my-refract-media
S3_REGION=ap-southeast-2
S3_KEY_PREFIX=uploads
S3_PUBLIC_BASE_URL=https://my-refract-media.s3.ap-southeast-2.amazonaws.com
# S3_ENDPOINT=https://minio.example.com # MinIO or another S3-compatible API
# S3_FORCE_PATH_STYLE=true # if the provider wants path-style bucket URLs
```

- **Credentials** are `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (and `AWS_SESSION_TOKEN` for temporary ones), or the host's IAM role.
- **`S3_PUBLIC_BASE_URL`** is required: the bucket's own address. It's recorded with each file, but files are always served to people through the API.
- **`S3_KEY_PREFIX`** defaults to `uploads`.
- **Use a dedicated, private bucket.** The server checks that the bucket isn't public **before it starts listening**, and refuses to start if it can't confirm that:
  - **AWS S3**: turn on all four Block Public Access settings. The server also needs `s3:GetBucketPublicAccessBlock` to check them:

    ```sh
    aws s3api put-public-access-block --bucket my-refract-media \
      --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
    ```

  - **MinIO**: remove anonymous access with `mc anonymous set none ALIAS/my-refract-media`.
  - **Other providers** must let the server read the bucket policy, bucket and object ACLs, and list objects (`s3:ListBucketVersions`, `s3:GetObjectVersionAcl`). On these it scans every object's ACL at startup, so a large bucket takes longer to start.

Besides those checks, the server needs ordinary `GetObject`, `PutObject` and `DeleteObject` access.

## What people can upload

The file size limit is set in the app, under **Manage instance → Config**: 100 MB per file by default, up to the server's ceiling, `MEDIA_MAX_FILE_SIZE_MB` (600 MB unless you change it). Uploads are held in memory before they're stored, so a higher limit needs more memory per concurrent upload. Your [reverse proxy](reverse-proxy.md#upload-size) must allow the same size.

The accepted file types and the number of files per message are [instance settings](../configure/app-config.md#uploads) too.

Video avatars and banners (WebM) are re-encoded with ffmpeg, which the Docker image includes.

## Cleaning up

The cron worker deletes uploads that were never attached to anything, every 10 minutes. For uploads removed since, and files on disk no upload refers to, run `--prune-media`; see [Administration](administration.md#commands).
