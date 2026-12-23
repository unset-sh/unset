// What secrets.sh makes of the three values for mail to the outside (deploy/environments/k3s-staging/mail-relay.ts).
import { expect, test } from "bun:test";
import { relaySettings } from "../deploy/environments/k3s-staging/mail-relay.ts";

const given = {
  url: "smtps://user%40example.org:p%2Fss@smtp.example.org\n",
  from: "staging@example.org\n",
  recipients: "one@example.org\n\n  Two.Too+tag@example.com  \n",
};

test("the provider's address gives Mailpit's relay settings, with TLS that is checked", () => {
  expect(JSON.parse(relaySettings(given).relay)).toEqual({
    host: "smtp.example.org",
    port: 465,
    tls: true,
    starttls: false,
    "allow-insecure": false,
    auth: "plain",
    username: "user@example.org",
    password: "p/ss",
    "override-from": "staging@example.org",
    "subject-prefix": "[staging]",
  });
  expect(JSON.parse(relaySettings({ ...given, url: "smtp://u:p@smtp.example.org" }).relay)).toMatchObject({
    port: 587,
    tls: false,
    starttls: true,
  });
});

test("only the addresses on the list match, whole and in any case", () => {
  // Go's RE2 takes the flag inside the pattern; here it is given beside it.
  const { matching } = relaySettings(given);
  expect(matching.startsWith("(?i)^")).toBe(true);
  const listed = new RegExp(matching.slice(4), "i");
  for (const each of ["one@example.org", "ONE@example.org", "two.too+tag@example.com"])
    expect(listed.test(each), each).toBe(true);
  for (const each of [
    "someone@example.org",
    "one@example.org.example.net",
    "one@exampleXorg",
    "twoXtoo+tag@example.com",
    "probe@example.invalid",
  ])
    expect(listed.test(each), each).toBe(false);
});

test.each([
  ["no login", { url: "smtps://smtp.example.org" }],
  ["another protocol", { url: "https://u:p@smtp.example.org" }],
  ["a port the network rule keeps closed", { url: "smtp://u:p@smtp.example.org:25" }],
  ["more than a server", { url: "smtps://u:p@smtp.example.org/?tls=no" }],
  ["no sender", { from: "" }],
  ["a sender with a name", { from: "Unset <staging@example.org>" }],
  ["an empty list, which would match everyone or no one", { recipients: "\n" }],
  ["a pattern in the list", { recipients: ".*@example.org" }],
])("it refuses %s, and does not repeat what it was given", (_, wrong) => {
  let message = "";
  try {
    relaySettings({ ...given, ...wrong });
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toMatch(/^(url|from|recipients): /);
  expect(message).not.toContain("example.org");
});
