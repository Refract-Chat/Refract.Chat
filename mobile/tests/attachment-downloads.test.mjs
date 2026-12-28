import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

// Saving a sent attachment (src/lib/attachmentDownloads.ts), over a pretend phone.
const sourceUrl = new URL("../src/lib/attachmentDownloads.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(sourceUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: sourceUrl.pathname });

const instanceUrl = "https://chat.example.com";
const iCloudFolder = "file:///private/var/mobile/Library/Mobile%20Documents/com~apple~CloudDocs/Work";
const androidFolder = "content://com.android.externalstorage.documents/tree/primary%3ADownload%2FRefract";
const tick = () => new Promise((resolve) => setImmediate(resolve));

const report = {
  guid: "8c1e-report",
  url: "/api/v1/media/message_attachment/8c1e-report",
  filename: "Q3 report.pdf",
  extension: "pdf",
  size: 3000,
  createdAt: null,
};

/** The module over a pretend phone: its files, folder picker and downloads. */
function downloads({ pick, cancelSettles = true } = {}) {
  const phone = { files: new Map(), picked: 0, tasks: [], created: [] };
  class File {
    constructor(...parts) {
      this.uri = parts.map((part) => part.uri ?? part).join("/");
    }
    get exists() {
      return phone.files.has(this.uri);
    }
    delete() {
      phone.files.delete(this.uri);
    }
    static createDownloadTask(url, target, options) {
      let settle;
      const done = new Promise((resolve, reject) => (settle = { resolve, reject }));
      const task = {
        url,
        target,
        headers: options.headers,
        downloadAsync() {
          phone.files.set(target.uri, "");
          return done;
        },
        cancel() {
          if (cancelSettles) settle.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        },
        progress: (bytesWritten, totalBytes) => options.onProgress({ bytesWritten, totalBytes }),
        finish(bytes) {
          phone.files.set(target.uri, bytes);
          settle.resolve(new File(target.uri));
        },
        fail(message) {
          phone.files.set(target.uri, "half");
          settle.reject(new Error(message));
        },
      };
      phone.tasks.push(task);
      return task;
    }
  }
  class Directory {
    constructor(...parts) {
      this.uri = parts.map((part) => part.uri ?? part).join("/");
    }
    // the storage access framework numbers a name that is taken
    createFile(name, mimeType) {
      phone.created.push({ name, mimeType });
      const id = (taken) => `${this.uri}/document/primary%3ADownload%2FRefract%2F${encodeURIComponent(taken)}`;
      let taken = name;
      for (let copy = 1; phone.files.has(id(taken)); copy++) taken = name.replace(/(\.[^.]+)?$/, ` (${copy})$1`);
      const file = new File(id(taken));
      phone.files.set(file.uri, "");
      return file;
    }
    static async pickDirectoryAsync() {
      phone.picked += 1;
      return pick ? pick() : new Directory(iCloudFolder);
    }
  }
  const modules = {
    "expo-file-system": { Directory, File },
    "./media": {
      formatBytes: (bytes) => (bytes ? `${bytes} B` : ""),
      resolveMediaUrl: (base, url) => (url && url.startsWith("/") ? `${base}${url}` : url || null),
    },
  };
  const exports = {};
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return { ...exports, phone, Directory };
}

test("an attachment is saved under the name it was sent with, made safe for a file system", () => {
  const { attachmentFilename } = downloads();
  assert.equal(attachmentFilename({ filename: "Q3 report.pdf", extension: "pdf" }), "Q3 report.pdf");
  assert.equal(attachmentFilename({ filename: "notes", extension: "txt" }), "notes.txt");
  assert.equal(attachmentFilename({ filename: null, extension: "zip" }), "attachment.zip");
  assert.equal(attachmentFilename({ filename: null, extension: null }), "attachment");
  // nothing in a name can step outside the folder it is written to
  assert.equal(attachmentFilename({ filename: "../../etc/passwd", extension: null }), "_.._etc_passwd");
  assert.equal(attachmentFilename({ filename: 'a/b\\c:d*e?"<f>|g\n.txt', extension: "txt" }), "a_b_c_d_e_f_g_.txt");
  // a mark that would show "exe" reversed as the end of the name
  assert.equal(attachmentFilename({ filename: "photo\u202Egnp.exe", extension: "exe" }), "photo_gnp.exe");
});

test("a name in any language is kept, within the bytes a file system allows", () => {
  const { attachmentFilename } = downloads();
  for (const filename of ["отчёт.pdf", "報告書.pdf", "résumé (final).pdf", "100% & more #1.pdf", "🎉 party.pdf"]) {
    assert.equal(attachmentFilename({ filename, extension: "pdf" }), filename);
  }
  assert.equal(attachmentFilename({ filename: `${"long".repeat(80)}.tar`, extension: "tar" }).length, 204);
  assert.equal(attachmentFilename({ filename: `${"報".repeat(200)}.pdf`, extension: "pdf" }), `${"報".repeat(66)}.pdf`);
  assert.equal(attachmentFilename({ filename: `${"🎉".repeat(200)}.pdf`, extension: "pdf" }), `${"🎉".repeat(50)}.pdf`);
});

test("where a file went is named as the person would know it, or not at all", () => {
  const { displayName } = downloads();
  assert.equal(displayName(androidFolder), "Refract");
  assert.equal(
    displayName(`${androidFolder}/document/primary%3ADownload%2FRefract%2FQ3%20report%20(1).pdf`),
    "Q3 report (1).pdf",
  );
  assert.equal(displayName("content://com.android.externalstorage.documents/tree/primary%3ADocuments"), "Documents");
  assert.equal(displayName(`${iCloudFolder}/`), "Work");
  assert.equal(
    displayName("file:///private/var/mobile/Library/Mobile%20Documents/com~apple~CloudDocs"),
    "iCloud Drive",
  );
  // a storage provider's own ids, or the top of On My iPhone, say nothing
  assert.equal(displayName("content://com.google.android.apps.docs.storage/tree/acc%3D1%3Bdoc%3Dencoded%3DAbc"), null);
  assert.equal(displayName("content://com.android.providers.downloads.documents/tree/msf%3A1234"), null);
  assert.equal(
    displayName("file:///private/var/mobile/Containers/Shared/AppGroup/AB12/File%20Provider%20Storage"),
    null,
  );
  assert.equal(displayName("content://com.android.externalstorage.documents/tree/primary%3A"), null);
});

test("saving asks where first, then downloads straight there with the session, showing how far it has got", async () => {
  const { saveAttachment, attachmentDownload, downloadProgress, subscribeDownloads, phone } = downloads();
  let updates = 0;
  const unsubscribe = subscribeDownloads(() => (updates += 1));
  const saving = saveAttachment(instanceUrl, "session", report);
  await tick();
  assert.equal(phone.picked, 1);
  const [task] = phone.tasks;
  assert.equal(task.url, `${instanceUrl}${report.url}`);
  assert.deepEqual(task.headers, { Authorization: "Bearer session" });
  assert.equal(task.target.uri, `${iCloudFolder}/Q3 report.pdf`);
  // known from the message until the instance says
  assert.deepEqual(attachmentDownload(report.guid), { received: 0, total: 3000 });

  task.progress(1200, 3000);
  assert.deepEqual(attachmentDownload(report.guid), { received: 1200, total: 3000 });
  assert.equal(downloadProgress(attachmentDownload(report.guid)), "Downloading 1200 B of 3000 B");
  task.progress(1500, -1);
  assert.equal(attachmentDownload(report.guid).total, 3000);

  task.finish("pdf bytes");
  assert.deepEqual(await saving, { name: "Q3 report.pdf", folder: "Work" });
  assert.equal(phone.files.get(`${iCloudFolder}/Q3 report.pdf`), "pdf bytes");
  assert.equal(attachmentDownload(report.guid), null);
  assert.ok(updates >= 4);
  unsubscribe();
});

test("a name already taken in the folder is numbered rather than written over", async () => {
  const { saveAttachment, phone } = downloads();
  phone.files.set(`${iCloudFolder}/Q3 report.pdf`, "older report");
  phone.files.set(`${iCloudFolder}/Q3 report (1).pdf`, "another");
  const saving = saveAttachment(instanceUrl, "session", report);
  await tick();
  phone.tasks[0].finish("new report");
  assert.deepEqual(await saving, { name: "Q3 report (2).pdf", folder: "Work" });
  assert.equal(phone.files.get(`${iCloudFolder}/Q3 report.pdf`), "older report");

  // Android's storage numbers the document itself; any other type would add its own extension
  const android = downloads({ pick: () => new android.Directory(androidFolder) });
  android.phone.files.set(`${androidFolder}/document/primary%3ADownload%2FRefract%2FQ3%20report.pdf`, "older");
  const onAndroid = android.saveAttachment(instanceUrl, "session", report);
  await tick();
  assert.deepEqual(android.phone.created, [{ name: "Q3 report.pdf", mimeType: "application/octet-stream" }]);
  android.phone.tasks[0].finish("new report");
  assert.deepEqual(await onAndroid, { name: "Q3 report (1).pdf", folder: "Refract" });
});

test("closing the folder picker downloads nothing, and says nothing", async () => {
  for (const code of ["ERR_PICKER_CANCELLED", "ERR_FILE_PICKING_CANCELLED"]) {
    const { saveAttachment, phone } = downloads({
      pick: () => {
        throw Object.assign(new Error("cancelled"), { code });
      },
    });
    assert.equal(await saveAttachment(instanceUrl, "session", report), null);
    assert.deepEqual(phone.tasks, []);
  }
  const broken = downloads({
    pick: () => {
      throw Object.assign(new Error("No activity found"), { code: "ERR_UNEXPECTED" });
    },
  });
  await assert.rejects(broken.saveAttachment(instanceUrl, "session", report), /No activity found/);
});

test("stopping a download removes the part written, and a failed one says why", async () => {
  const { saveAttachment, cancelAttachmentDownload, attachmentDownload, phone } = downloads();
  const saving = saveAttachment(instanceUrl, "session", report);
  await tick();
  phone.tasks[0].progress(800, 3000);
  cancelAttachmentDownload(report.guid);
  assert.equal(await saving, null);
  assert.equal(phone.files.has(`${iCloudFolder}/Q3 report.pdf`), false);
  assert.equal(attachmentDownload(report.guid), null);

  const failing = saveAttachment(instanceUrl, "session", report);
  await tick();
  phone.tasks[1].fail("UnableToDownloadException: HTTP 403");
  await assert.rejects(failing, /HTTP 403/);
  assert.equal(phone.files.has(`${iCloudFolder}/Q3 report.pdf`), false);
  assert.equal(attachmentDownload(report.guid), null);
});

test("a stopped download that never reports back is cleared all the same, and can be saved again", async () => {
  const { saveAttachment, cancelAttachmentDownload, attachmentDownload, phone } = downloads({ cancelSettles: false });
  const saving = saveAttachment(instanceUrl, "session", report);
  await tick();
  cancelAttachmentDownload(report.guid);
  await tick();
  assert.equal(attachmentDownload(report.guid), null);
  assert.equal(phone.files.has(`${iCloudFolder}/Q3 report.pdf`), false);
  assert.equal(await saving, null);

  const again = saveAttachment(instanceUrl, "session", report);
  await tick();
  phone.tasks[1].finish("pdf bytes");
  assert.deepEqual(await again, { name: "Q3 report.pdf", folder: "Work" });
});

test("one download runs per attachment, and signing out stops them all", async () => {
  const { saveAttachment, cancelAttachmentDownloads, attachmentDownload, phone } = downloads();
  const first = saveAttachment(instanceUrl, "session", report);
  // a second tap while the picker is open opens no other
  assert.equal(await saveAttachment(instanceUrl, "session", report), null);
  await tick();
  assert.equal(await saveAttachment(instanceUrl, "session", report), null);
  assert.equal(phone.picked, 1);
  assert.equal(phone.tasks.length, 1);

  const other = { ...report, guid: "77aa-photo", filename: "clip.mov", extension: "mov" };
  const second = saveAttachment(instanceUrl, "session", other);
  await tick();
  assert.equal(phone.tasks.length, 2);
  cancelAttachmentDownloads();
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
  assert.equal(attachmentDownload(report.guid), null);
  assert.equal(attachmentDownload(other.guid), null);
});

test("a file not sent yet, or hosted elsewhere, is never fetched with the session", async () => {
  const { saveAttachment, phone } = downloads();
  await assert.rejects(
    saveAttachment(instanceUrl, "session", { ...report, url: "file:///cache/picked/Q3 report.pdf" }),
    /hasn't been sent yet/,
  );
  assert.equal(phone.picked, 0);

  const saving = saveAttachment(instanceUrl, "session", { ...report, url: "https://files.example.org/q3.pdf" });
  await tick();
  assert.equal(phone.tasks[0].headers, undefined);
  phone.tasks[0].finish("pdf bytes");
  await saving;
});
