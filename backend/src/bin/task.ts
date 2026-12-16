// used to start tasks that may need to be manually applied

import EmailUserAuthService from "../services/auth/email";
import UserService from "../services/user";
import EmojiPackImportService from "../services/emojiPackImport";
import MediaService from "../services/media";
import MessageSearchIndexService from "../services/messageSearchIndex";
import searchService from "../lib/search";
import InstanceOwnerService from "../services/instanceOwner";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// used to run tasks against db that exist after they are complete
export default async function runTask(taskName: string, args: string[] | undefined) {
  console.debug("Running Task:", taskName);

  if (taskName == null) {
    console.error("taskName is null");
    throw new Error("taskName is null");
  }

  switch (taskName) {
    // create an admin account. The password is read from stdin when it isn't given, so it never
    // shows in the process list.
    //
    //   printf '%s' "$PASSWORD" | yarn cli --create-admin <email>
    case "create-admin": {
      const email = args?.[0];
      if (!email) throw new Error("usage: --create-admin <email> [password], or the password on stdin");
      const password = args?.[1] ?? (await readStdin()).replace(/\r?\n$/, "");
      if (!password) throw new Error("--create-admin needs a password, as an argument or on stdin");
      const userRecord = await EmailUserAuthService.createEmailAuth(email, password);

      await UserService.setInstanceRole(userRecord.id, "ADMIN");
      await EmailUserAuthService.setEmailVerified(userRecord.id);
      break;
    }

    // set up a new instance for automated hosting: create its owner (user 1) as a verified admin, or
    // on a retried deploy finish and update it, then save the starting settings. Safe to run again.
    // Reads {"password": "…", "settings": {"<CONFIG_KEYS key>": value}} on stdin, so the password never
    // shows in the process list or on disk.
    //
    //   printf '%s' "$JSON" | yarn cli --bootstrap <email>
    case "bootstrap": {
      const email = args?.[0];
      if (!email) throw new Error('usage: --bootstrap <email>, with {"password":…,"settings":{…}} on stdin');
      let input: { password?: unknown; settings?: unknown };
      try {
        input = JSON.parse(await readStdin());
      } catch {
        throw new Error('--bootstrap reads {"password":…,"settings":{…}} on stdin');
      }
      if (typeof input?.password !== "string") throw new Error("--bootstrap needs a password");
      const settings = input.settings && typeof input.settings === "object" ? input.settings : {};
      const owner = await InstanceOwnerService.bootstrap(email, input.password, settings as Record<string, unknown>);
      console.log(JSON.stringify({ owner }));
      break;
    }

    // give the instance's first account (user 1, the owner) a new password and make sure it is an
    // admin. Fails if that account was deleted, since a new one would not be user 1. The password
    // is read from stdin so it never shows in the process list.
    //
    //   printf '%s' "$PASSWORD" | yarn cli --reset-owner <email>
    case "reset-owner": {
      const ownerEmail = args?.[0];
      if (!ownerEmail) throw new Error("usage: --reset-owner <email>, with the new password on stdin");
      const newPassword = (await readStdin()).replace(/\r?\n$/, "");
      if (!newPassword) throw new Error("--reset-owner reads the new password from stdin");
      const signsInAs = await InstanceOwnerService.resetPassword(ownerEmail, newPassword);
      console.log(`reset the owner account's password (user 1, ${signsInAs})`);
      break;
    }

    // remove copies of other instances' servers, conversations and people that
    // nothing here uses any more; the API server also does this once a day
    //
    //   yarn cli --prune-federation
    case "prune-federation": {
      const FederationMaintenance = (await import("../federation/maintenance")).default;
      console.log(await FederationMaintenance.prune());
      break;
    }

    // decide on another instance waiting for an admin: a new one (when approval is
    // required), or a new key one signs with. What it sent meanwhile is applied,
    // unless --discard-held; refusing always throws it away. The admin page does the same
    //
    //   yarn cli --federation-trust <domain> approve|reject|accept-key|reject-key [--discard-held]
    case "federation-trust": {
      const [domain, decision] = args ?? [];
      const held = args?.includes("--discard-held") ? "discard" : "process";
      const FederationTrust = (await import("../services/federationTrust")).default;
      if (decision === "approve") console.log(await FederationTrust.approve(domain, held));
      else if (decision === "reject") await FederationTrust.reject(domain);
      else if (decision === "accept-key") console.log(await FederationTrust.acceptKey(domain, held));
      else if (decision === "reject-key") await FederationTrust.rejectKey(domain);
      else throw new Error("usage: --federation-trust <domain> approve|reject|accept-key|reject-key [--discard-held]");
      break;
    }

    // rebuild the message search index from the database
    //
    //   yarn cli --reindex-search
    //
    // safe at any time: the index only mirrors the database. skipped when
    // another process is already rebuilding it.
    case "reindex-search": {
      await searchService.connect();
      const rebuilt = await MessageSearchIndexService.rebuild();
      if (!rebuilt) throw new Error("The search index is being updated by another process; try again shortly.");
      break;
    }

    // import a custom emoji pack from a .zip archive or a directory of images
    //
    //   yarn cli --import-emoji <path> [morePaths...] [--user=<id>] [--dry-run]
    //
    // pack files named `<id>-<name>.<ext>` register as `:name:`, so
    // `5450-pepe-dab.png` becomes `:pepe-dab:`.
    case "import-emoji": {
      const paths = (args ?? []).filter((arg) => !arg.startsWith("--"));
      if (paths.length === 0) {
        console.error("import-emoji requires at least one .zip or directory path");
        throw new Error("import-emoji requires at least one path");
      }

      const dryRun = (args ?? []).includes("--dry-run");
      const userArg = (args ?? []).find((arg) => arg.startsWith("--user="));

      let createdBy: number;
      if (userArg) {
        createdBy = Number.parseInt(userArg.split("=")[1], 10);
        if (!Number.isInteger(createdBy) || createdBy <= 0) {
          throw new Error(`invalid --user value: ${userArg}`);
        }
      } else {
        // default to the instance owner so the emoji have a real author
        const admin = await UserService.getFirstInstanceAdmin();
        if (!admin) {
          throw new Error("no ADMIN user found, pass --user=<id> explicitly");
        }
        createdBy = admin.id;
      }

      let totalImported = 0;
      let totalSkipped = 0;

      for (const targetPath of paths) {
        console.log(`
=== ${targetPath} ===`);

        const result = await EmojiPackImportService.import({ targetPath, createdBy, dryRun });

        totalImported += result.imported.length;
        totalSkipped += result.skippedExisting.length;

        console.log(`${dryRun ? "would import" : "imported"}: ${result.imported.length}`);
        if (result.imported.length > 0) {
          console.log(result.imported.map((name) => `:${name}:`).join(" "));
        }

        if (result.skippedExisting.length > 0) {
          console.log(`already present (${result.skippedExisting.length}): ${result.skippedExisting.join(", ")}`);
        }

        for (const skipped of result.skippedInvalid) {
          console.warn(`skipped ${skipped.source}: ${skipped.reason}`);
        }
      }

      console.log(
        `
${dryRun ? "dry run" : "import"} complete - ${totalImported} emoji${dryRun ? " would be added" : " added"}, ${totalSkipped} already present`,
      );
      break;
    }

    // delete removed/abandoned uploads and local files no Media row refers to
    //
    //   yarn cli --prune-media [--apply]
    //
    // reports only, unless --apply is passed.
    case "prune-media": {
      const apply = (args ?? []).includes("--apply");
      if (!MediaService.isLocalStorage()) throw new Error("Pruning only applies to local media storage.");

      if (apply) {
        const swept = await MediaService.cleanupUnlinkedMedia(30);
        console.log(`deleted ${swept} removed or abandoned upload(s)`);
      }

      const report = await MediaService.pruneLocalStorage(apply);
      console.log(`${apply ? "moved" : "would move"} ${report.moved.length} file(s) off their legacy name`);
      report.moved.forEach((file) => console.log(`  ${file}`));
      console.log(`${apply ? "deleted" : "would delete"} ${report.orphaned.length} unreferenced file(s)`);
      report.orphaned.forEach((file) => console.log(`  ${file}`));
      report.failed.forEach((file) => console.warn(`failed: ${file}`));
      if (report.failed.length)
        throw new Error("Some media files could not be reconciled; review the failures before retrying.");
      if (!apply) console.log("dry run - pass --apply to make these changes");
      break;
    }
  }

  console.debug("Task Complete:", taskName);
  return process.exit(0);
}
