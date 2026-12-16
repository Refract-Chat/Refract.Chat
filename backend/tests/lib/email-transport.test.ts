import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "mocha";

function runMailScenario(script: string): any {
  const result = spawnSync(process.execPath, ["--require", "tsx/cjs", "--eval", script], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, LOG_LEVEL: "error" },
  });
  assert.equal(result.error, undefined, result.error?.message ?? "Mail transport child process failed");
  assert.equal(result.status, 0, result.stderr);
  const payload = result.stdout.split("mail-result:")[1];
  assert.ok(payload, "the real mail adapter must finish its delivery");
  return JSON.parse(payload);
}

describe("email transport compatibility", () => {
  it("sends a real SMTP MIME message with the expected envelope and both body formats", () => {
    const result = runMailScenario(`
      const { createServer } = require("node:net");
      const sockets = new Set();
      const captured = { from: "", to: [], message: "" };
      const server = createServer(socket => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        socket.write("220 fixture.example.test ESMTP\\r\\n");
        let pending = "";
        let inData = false;
        socket.on("data", chunk => {
          pending += chunk.toString();
          for (;;) {
            const end = pending.indexOf("\\r\\n");
            if (end < 0) break;
            const line = pending.slice(0, end);
            pending = pending.slice(end + 2);
            if (inData) {
              if (line === ".") {
                inData = false;
                socket.write("250 message accepted\\r\\n");
              } else captured.message += line.replace(/^\\.\\./, ".") + "\\r\\n";
            } else if (/^EHLO|^HELO/.test(line)) socket.write("250 fixture.example.test\\r\\n");
            else if (line.startsWith("MAIL FROM:")) {
              captured.from = line;
              socket.write("250 sender accepted\\r\\n");
            } else if (line.startsWith("RCPT TO:")) {
              captured.to.push(line);
              socket.write("250 recipient accepted\\r\\n");
            } else if (line === "DATA") {
              inData = true;
              socket.write("354 end with dot\\r\\n");
            } else if (line === "QUIT") socket.end("221 bye\\r\\n");
            else socket.write("250 OK\\r\\n");
          }
        });
      });
      server.listen(0, "127.0.0.1", async () => {
        try {
          Object.assign(process.env, {
            EMAIL_PROVIDER: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(server.address().port),
            SMTP_USER: "", SMTP_PASSWORD: "",
          });
          const EmailService = require("./src/lib/email").default;
          const info = await EmailService.sendMail({
            from: { name: "Account Support", address: "support@example.test" },
            to: { name: "Recipient", address: "recipient@example.test" },
            subject: "Reset your account", text: "Reset code 123456", html: "<p>Reset code 123456</p>",
          }, "transport-test");
          process.stdout.write("mail-result:" + JSON.stringify({ ...captured, accepted: info.accepted }));
        } catch (error) {
          process.stderr.write(String(error.stack || error));
          process.exitCode = 1;
        } finally {
          for (const socket of sockets) socket.destroy();
          server.close();
        }
      });
    `);
    assert.equal(result.from, "MAIL FROM:<support@example.test>");
    assert.deepEqual(result.to, ["RCPT TO:<recipient@example.test>"]);
    assert.deepEqual(result.accepted, ["recipient@example.test"]);
    assert.match(result.message, /^From: Account Support <support@example.test>/m);
    assert.match(result.message, /^To: Recipient <recipient@example.test>/m);
    assert.match(result.message, /^Subject: Reset your account/m);
    assert.match(result.message, /Content-Type: multipart\/alternative/);
    assert.match(result.message, /Content-Type: text\/plain/);
    assert.match(result.message, /Content-Type: text\/html/);
    assert.match(result.message, /Reset code 123456/);
    assert.match(result.message, /<p>Reset code 123456<\/p>/);
  });

  it("maps the same mail fields through the actual SES command without contacting a provider", () => {
    const result = runMailScenario(`
      process.env.EMAIL_PROVIDER = "ses";
      const { SESClient } = require("@aws-sdk/client-ses");
      let captured;
      SESClient.prototype.send = async function (command) {
        captured = command.input;
        return { MessageId: "fixture-message-id" };
      };
      const EmailService = require("./src/lib/email").default;
      EmailService.sendMail({
        from: { name: "Account Support", address: "support@example.test" },
        to: ["recipient@example.test", { name: "Other", address: "other@example.test" }],
        subject: "Reset your account", text: Buffer.from("Reset code 123456"), html: "<p>Reset code 123456</p>",
      }, "transport-test").then(info => {
        process.stdout.write("mail-result:" + JSON.stringify({ captured, messageId: info.messageId }));
      }).catch(error => {
        process.stderr.write(String(error.stack || error));
        process.exitCode = 1;
      });
    `);
    assert.equal(result.messageId, "fixture-message-id");
    assert.equal(result.captured.Source, "support@example.test");
    assert.deepEqual(result.captured.Destination.ToAddresses, ["recipient@example.test", "other@example.test"]);
    assert.deepEqual(result.captured.Message.Subject, { Data: "Reset your account", Charset: "UTF-8" });
    assert.deepEqual(result.captured.Message.Body.Text, { Data: "Reset code 123456", Charset: "UTF-8" });
    assert.deepEqual(result.captured.Message.Body.Html, { Data: "<p>Reset code 123456</p>", Charset: "UTF-8" });
  });
});
