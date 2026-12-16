import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { api, MediaType, type IMedia } from "@refract-chat/sdk";
import { MessageAttachment } from "../../src/components/MessageAttachment";
import { uploadMediaFile } from "../../src/lib/media";
import { FALLBACK_UPLOAD_LIMITS } from "../../src/lib/attachments";
import "./styles.css";

api.setBaseURL("/api/v1");
api.setToken("test-media-session");
const revoked: string[] = [];
const originalRevoke = URL.revokeObjectURL;
URL.revokeObjectURL = (url) => {
  revoked.push(url);
  originalRevoke(url);
};
(window as any).mediaProbe = {
  revoked,
  upload: (file: File, maxFileSizeBytes = FALLBACK_UPLOAD_LIMITS.maxFileSizeBytes) =>
    uploadMediaFile(MediaType.MESSAGE_ATTACHMENT, file, { ...FALLBACK_UPLOAD_LIMITS, maxFileSizeBytes }),
};
// a spec can set its own list before the page loads (page.addInitScript)
const attachments: IMedia[] = (window as any).mediaAttachments ?? [
  {
    url: "/api/v1/media/message_attachment/media:dev.refract.chat:73868a7a-9818-4b29-a731-118054bd5248",
    filename: "notes.txt",
    extension: "txt",
    size: 6,
    createdAt: null,
  },
  {
    url: "/api/v1/media/message_attachment/media:dev.refract.chat:8778:73868a7a-9818-4b29-a731-118054bd5249",
    filename: "image.png",
    extension: "png",
    size: 68,
    createdAt: null,
  },
];
const grid = (window as any).mediaAttachmentGrid as { width: number; height: number } | undefined;
function Probe() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button onClick={() => setShown(false)}>Remove attachments</button>
      {shown &&
        (grid ? (
          <div
            data-message-scroll
            style={{ width: grid.width, maxWidth: "100%", height: grid.height, overflowY: "auto" }}>
            <div className="flex flex-wrap gap-4" data-media-grid>
              {attachments.map((attachment) => (
                <div key={attachment.url} data-media-attachment={attachment.filename} className="contents">
                  <MessageAttachment attachment={attachment} />
                </div>
              ))}
            </div>
            <div aria-hidden style={{ height: 800 }} />
          </div>
        ) : (
          attachments.map((attachment) => (
            <div key={attachment.url} data-media-attachment={attachment.filename}>
              <MessageAttachment attachment={attachment} />
            </div>
          ))
        ))}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Probe />);
