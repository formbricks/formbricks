// PROTOTYPE (ENG-8699), throwaway. The Better Auth mount with non-JSON bodies and several Set-Cookie
// headers.   tsx stress/auth-mount.ts <base-url> <client-ip>   (transcript to stdout, to diff between servers)
// Raw `node:http`, so Set-Cookie is counted as header lines on the wire, not after a client joined them.
import { request as httpRequest } from "node:http";
import { SEED_CREDENTIALS } from "../../../../packages/database/src/seed/constants";

const [base = "http://127.0.0.1:3242", clientIp = "203.0.113.50"] = process.argv.slice(2);
const { hostname, port, origin } = new URL(base);
const { email, password } = SEED_CREDENTIALS.ADMIN;

const cookieShape = (setCookie: string) => {
  const [pair, ...attributes] = setCookie.split(";").map((part) => part.trim());
  const name = pair.slice(0, pair.indexOf("="));
  return `${name}=<${pair.length - name.length - 1 > 0 ? "value" : "empty"}>; ${attributes.map((a) => a.replace(/^(Expires)=.*/i, "$1=<date>")).join("; ")}`;
};

let jar = "";
const call = (name: string, path: string, contentType: string | undefined, body: string | Buffer): Promise<void> =>
  new Promise((resolve) => {
    const req = httpRequest(
      {
        hostname,
        port,
        path,
        method: "POST",
        agent: false,
        headers: {
          origin,
          "x-formbricks-client-ip": clientIp,
          ...(contentType ? { "content-type": contentType } : {}),
          "content-length": Buffer.byteLength(body),
          ...(jar ? { cookie: jar } : {}),
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (text += d));
        res.on("end", () => {
          const cookies: string[] = [];
          for (let i = 0; i < res.rawHeaders.length; i += 2)
            if (res.rawHeaders[i].toLowerCase() === "set-cookie") cookies.push(res.rawHeaders[i + 1]);
          if (name.startsWith("sign-in") && res.statusCode === 200)
            jar = cookies.map((c) => c.split(";")[0]).join("; ");
          console.log(`## ${name}`);
          console.log(`status=${res.statusCode} content-type=${res.headers["content-type"]} location=${String(res.headers.location).replaceAll(origin, "<origin>")}`);
          console.log(`set-cookie header lines=${cookies.length}`);
          for (const cookie of cookies) console.log(`  ${cookieShape(cookie)}`);
          console.log(
            `body=${text
              .slice(0, 160)
              .replace(/"token":"[^"]+"/, '"token":"<token>"')
              .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
              .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
              .replace(/"id":"[a-z0-9]{20,}"/g, '"id":"<id>"')
              .replaceAll(origin, "<origin>")}\n`
          );
          resolve();
        });
      }
    );
    req.on("error", (error) => (console.log(`## ${name}\nERROR ${error.message}\n`), resolve()));
    req.end(body);
  });

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
const FORM = "application/x-www-form-urlencoded";
const boundary = "----proto8699";
const multipart = (fields: Record<string, string>) =>
  Object.entries(fields).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("") + `--${boundary}--\r\n`;

const main = async () => {
  await call("sign-in, JSON", "/api/auth/sign-in/email", "application/json", JSON.stringify({ email, password }));
  await call("sign-out, form content type, empty body", "/api/auth/sign-out", FORM, "");
  await call("sign-in, form-encoded", "/api/auth/sign-in/email", FORM, form({ email, password }));
  await call("sign-out, no content type", "/api/auth/sign-out", undefined, "");
  await call("wrong password, form-encoded", "/api/auth/sign-in/email", FORM, form({ email, password: "wrong-password-8699" }));
  await call("sign-in, multipart", "/api/auth/sign-in/email", `multipart/form-data; boundary=${boundary}`, multipart({ email, password }));
  await call("sign-in, text/plain", "/api/auth/sign-in/email", "text/plain", JSON.stringify({ email, password }));
  await call("malformed form body", "/api/auth/sign-in/email", FORM, "%%%=&&&=%zz");
  await call("SAML ACS form post", "/api/auth/sso/saml2/sp/acs/none", FORM, form({ SAMLResponse: Buffer.from("<x/>").toString("base64"), RelayState: "r" }));
  await call("OAuth form_post callback", "/api/auth/callback/google", FORM, form({ code: "c", state: "s" }));
  await call("form body of 2 MB", "/api/auth/sign-in/email", FORM, form({ email, password: "p".repeat(2 * 1024 * 1024) }));
  await call("binary body of 64 KB", "/api/auth/sign-in/email", "application/octet-stream", Buffer.alloc(65536, 0xff));
};
void main();
