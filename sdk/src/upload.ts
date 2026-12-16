export const BINARY_UPLOAD_CONTENT_TYPE = "application/octet-stream";

/** Axios's Node adapter derives Content-Type from Blob.type, even with an explicit header. */
export function binaryUploadBody(file: Blob): Blob {
  return file.type === BINARY_UPLOAD_CONTENT_TYPE ? file : file.slice(0, file.size, BINARY_UPLOAD_CONTENT_TYPE);
}
