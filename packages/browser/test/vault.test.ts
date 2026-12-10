import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secretStore } from "turno-core/secrets";
import { addIdentity, removeIdentity } from "../src/identities.js";
import { totp } from "../src/totp.js";
import {
  type PasskeyCredential,
  VaultError,
  originAllowed,
  readCredential,
  vaultAdd,
  vaultAddPasskey,
  vaultClear,
  vaultHasSites,
  vaultItem,
  vaultList,
  vaultOrigin,
  vaultPasskeys,
  vaultPath,
  vaultRemove,
  vaultRemovePasskeys,
  vaultSetSubmit,
  vaultSite,
  vaultUpdatePasskey,
  vaultValues,
  VaultRedaction,
} from "../src/vault.js";
import { Redactor } from "../src/redact.js";
import { type FakeSecretStore, fakeSecretStore } from "./helpers/fake-secret-store.js";
import { type Sandbox, sandbox, expectMode } from "./helpers/sandbox.js";

let sb: Sandbox;
let fake: FakeSecretStore;
beforeEach(() => {
  sb = sandbox();
  fake = fakeSecretStore(sb);
  addIdentity("work", sb.env);
});
afterEach(() => sb.cleanup());

const PASSWORD = 'c0rrect horse "battery" staple';
const TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const opts = () => ({ env: sb.env, store: secretStore(sb.env, "darwin")! });

describe("the credential vault", () => {
  it("keeps the values in the secret store and only names and origins in the index", async () => {
    const site = await vaultAdd(
      "work",
      "github",
      {
        urls: ["https://github.com/login", "https://github.com/session"],
        username: "alice@example.com",
        password: PASSWORD,
        totp: TOTP_SECRET,
      },
      opts(),
    );
    expect(site).toMatchObject({ site: "github", origins: ["https://github.com"], totp: true });
    const index = readFileSync(vaultPath("work", sb.env), "utf8");
    expect(index).not.toContain("alice");
    expect(index).not.toContain("battery");
    expect(index).not.toContain(TOTP_SECRET);
    expectMode(vaultPath("work", sb.env), 0o600);
    expect(fake.services()).toEqual([vaultItem("work", "github")]);
    expect(fake.read(vaultItem("work", "github"))).not.toContain("\n");
    const cred = await readCredential("work", "github", opts());
    expect(cred.username === "alice@example.com" && cred.password === PASSWORD).toBe(true);
    expect(cred.totp).toMatchObject({ algorithm: "SHA1", digits: 6, period: 30 });
    expect(totp(cred.totp!, 0)).toMatch(/^\d{6}$/);
  });

  it("keeps a site's extra named fields in the item, and only their names in the index", async () => {
    const site = await vaultAdd(
      "work",
      "app",
      {
        urls: ["https://app.example.com/login"],
        username: "alice",
        password: PASSWORD,
        fields: { pin: "4826-1937", profile: "Staff profile" },
        choices: ["profile"],
      },
      opts(),
    );
    expect(site.fields).toEqual(["pin", "profile"]);
    expect(site.choices).toEqual(["profile"]);
    const index = readFileSync(vaultPath("work", sb.env), "utf8");
    expect(index).not.toContain("4826");
    expect(index).not.toContain("Staff profile");
    const cred = await readCredential("work", "app", opts());
    expect(cred.fields?.pin === "4826-1937" && cred.fields?.profile === "Staff profile").toBe(true);
    expect((await vaultList("work", opts())).sites[0]!.fields).toEqual(["pin", "profile"]);
    // A passkey added later keeps them.
    await vaultAddPasskey("work", "app", passkey({ rpId: "app.example.com" }), opts());
    expect((await readCredential("work", "app", opts())).fields?.pin === "4826-1937").toBe(true);
    expect((await vaultList("work", opts())).sites[0]).toMatchObject({
      fields: ["pin", "profile"],
      choices: ["profile"],
    });
    // And the redactor of a recording, or of a server, hides them: a secret anywhere, like a
    // password; a choice as a whole word, like a username.
    const values = await vaultValues("work", opts());
    expect(values.text("pin 4826-1937, Staff profile, x4826-1937, Staff profiles")).toBe(
      "pin [vault: app secret pin], [vault: app profile], x[vault: app secret pin], Staff profiles",
    );
    expect(values.holds("4826-1937")).toBe(true);
  });

  it("refuses a field named like a built-in value, a bad name, an empty value and a ninth field", async () => {
    const add = (fields: Record<string, string>) =>
      vaultAdd("work", "app", { urls: ["https://app.example.com"], username: "a", password: PASSWORD, fields }, opts());
    await expect(add({ password: "x" })).rejects.toThrow(/"password" is a built-in value/);
    await expect(add({ "Account Code": "x" })).rejects.toThrow(/field name "Account Code"/);
    await expect(add({ pin: "" })).rejects.toThrow(/the field pin is empty/);
    await expect(add({ pin: "a\nb" })).rejects.toThrow(/the field pin has a line break/);
    // A secret the redactor could not hide is refused; a short choice is not a secret.
    await expect(add({ pin: "123" })).rejects.toThrow(/the field pin is a secret of fewer than 4 characters/);
    await expect(
      vaultAdd(
        "work",
        "app",
        {
          urls: ["https://app.example.com"],
          username: "a",
          password: PASSWORD,
          fields: { pin: "1234" },
          choices: ["x"],
        },
        opts(),
      ),
    ).rejects.toThrow(/the choice x is not one of the site's fields/);
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, "value"]));
    await expect(add(nine)).rejects.toThrow(/at most 8 fields/);
    expect(fake.services()).toEqual([]);
  });

  it("lists sites without reading a value, and says when an item went missing", async () => {
    await vaultAdd(
      "work",
      "github",
      { urls: ["https://github.com/login"], username: "alice", password: PASSWORD },
      opts(),
    );
    await vaultAdd(
      "work",
      "mail",
      { urls: ["https://mail.example.com"], username: "alice", password: PASSWORD },
      opts(),
    );
    let info = await vaultList("work", opts());
    expect(info.submit).toBe("auto");
    expect(info.sites.map((s) => [s.site, s.stored, s.totp])).toEqual([
      ["github", true, false],
      ["mail", true, false],
    ]);
    fake.remove(vaultItem("work", "mail"));
    info = await vaultList("work", opts());
    expect(info.sites.find((s) => s.site === "mail")?.stored).toBe(false);
    await expect(readCredential("work", "mail", opts())).rejects.toThrow(/missing from the secret store/);
  });

  it("replaces a site's credentials by deleting the item first, keeping its creation date", async () => {
    const first = await vaultAdd(
      "work",
      "github",
      { urls: ["https://github.com"], username: "alice", password: "first-pass" },
      { ...opts(), now: new Date("2026-01-01T00:00:00Z") },
    );
    const second = await vaultAdd(
      "work",
      "github",
      { urls: ["https://github.com"], username: "alice", password: "second-pass" },
      { ...opts(), now: new Date("2026-02-01T00:00:00Z") },
    );
    expect(second.created).toBe(first.created);
    expect(second.updated).toBe("2026-02-01T00:00:00.000Z");
    expect((await readCredential("work", "github", opts())).password === "second-pass").toBe(true);
  });

  it("removes one site, then everything, and refuses to remove an identity that still has credentials", async () => {
    await vaultAdd("work", "github", { urls: ["https://github.com"], username: "alice", password: PASSWORD }, opts());
    await vaultAdd(
      "work",
      "mail",
      { urls: ["https://mail.example.com"], username: "alice", password: PASSWORD },
      opts(),
    );
    expect(await vaultRemove("work", "github", opts())).toBe(true);
    expect(await vaultRemove("work", "github", opts())).toBe(false);
    expect(vaultHasSites("work", sb.env)).toBe(true);
    expect(() => removeIdentity("work", sb.env)).toThrow(/still has vault credentials/);
    expect(await vaultClear("work", opts())).toBe(1);
    expect(fake.services()).toEqual([]);
    removeIdentity("work", sb.env);
  });

  it("binds credentials to https origins (http only on this machine)", async () => {
    expect(vaultOrigin("https://github.com/login?x=1")).toBe("https://github.com");
    expect(vaultOrigin("http://127.0.0.1:8080/login")).toBe("http://127.0.0.1:8080");
    expect(() => vaultOrigin("http://github.com/login")).toThrow(/only https/);
    expect(() => vaultOrigin("javascript:alert(1)")).toThrow(VaultError);
    expect(() => vaultOrigin("not a url")).toThrow(/not a URL/);
    const site = { origins: ["https://github.com"] };
    expect(originAllowed(site, "https://github.com/login")).toBe(true);
    expect(originAllowed(site, "https://github.com.evil.example/login")).toBe(false);
    expect(originAllowed(site, "https://gist.github.com/")).toBe(false);
    expect(originAllowed(site, "about:blank")).toBe(false);
  });

  it("validates input without echoing a value", async () => {
    const add = (over: object) =>
      vaultAdd(
        "work",
        "github",
        { urls: ["https://github.com"], username: "alice", password: PASSWORD, ...over },
        opts(),
      );
    await expect(add({ password: "" })).rejects.toThrow(/password is empty/);
    await expect(add({ urls: [] })).rejects.toThrow(/--url/);
    const err = await add({ totp: "not-a-secret!" }).catch((e: unknown) => e);
    expect(String(err)).not.toContain("not-a-secret");
    await expect(
      vaultAdd("work", "Bad Site", { urls: ["https://x.example"], username: "a", password: "b" }, opts()),
    ).rejects.toThrow(/invalid site key/);
    await expect(
      vaultAdd("nobody", "github", { urls: ["https://github.com"], username: "a", password: "b" }, opts()),
    ).rejects.toThrow(/does not exist/);
    expect(fake.services()).toEqual([]);
  });

  it("submits by default, and keeps confirm only when the person chose it", async () => {
    await vaultAdd("work", "github", { urls: ["https://github.com"], username: "alice", password: PASSWORD }, opts());
    expect(vaultSite("work", "github", sb.env)?.submit).toBe("auto");
    // An index from before the default changed: its "confirm" was nobody's choice.
    const file = ".local/share/turno/browser/identities/work.vault.json";
    const index = JSON.parse(readFileSync(vaultPath("work", sb.env), "utf8"));
    sb.write(file, JSON.stringify({ ...index, submit: "confirm" }));
    expect(vaultSite("work", "github", sb.env)?.submit).toBe("auto");
    expect(vaultSetSubmit("work", "confirm", { env: sb.env })).toBe("confirm");
    expect(vaultSite("work", "github", sb.env)?.submit).toBe("confirm");
    expect(JSON.parse(readFileSync(vaultPath("work", sb.env), "utf8"))).toMatchObject({
      submit: "confirm",
      submitChosen: true,
    });
    expect(() => vaultSetSubmit("work", "always" as never, { env: sb.env })).toThrow(/confirm/);
  });

  it("refuses an index written by a newer turno-browser", async () => {
    sb.write(
      ".local/share/turno/browser/identities/work.vault.json",
      JSON.stringify({ version: 3, submit: "confirm", sites: {} }),
    );
    await expect(vaultList("work", opts())).rejects.toThrow(/newer turno-browser; update turno-browser/);
  });
});

/** A passkey with a fresh test-only P-256 key, as Chrome's virtual authenticator reports one. */
function passkey(over: Partial<PasskeyCredential> = {}): PasskeyCredential {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    credentialId: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
    rpId: "github.com",
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    userHandle: "dXNlcg==",
    discoverable: true,
    signCount: 1,
    userName: "alice",
    backup: { eligible: false, state: false },
    origin: "registered",
    label: "turno work@laptop",
    created: "2026-12-04T00:00:00.000Z",
    ...over,
  };
}

describe("passkeys in the vault", () => {
  it("keeps them in the site's item, counts them in a version 2 index, and keeps them when the password changes", async () => {
    await vaultAdd(
      "work",
      "github",
      { urls: ["https://github.com/login"], username: "alice", password: PASSWORD },
      opts(),
    );
    // Version 1 while no site holds a passkey: turno-browser 0.14 reads it as before.
    expect(JSON.parse(readFileSync(vaultPath("work", sb.env), "utf8")).version).toBe(1);
    const key = passkey();
    expect((await vaultAddPasskey("work", "github", key, opts())).passkeys).toBe(1);
    const raw = readFileSync(vaultPath("work", sb.env), "utf8");
    // turno-browser 0.14 refuses any version above 1 with "update turno-browser".
    expect(JSON.parse(raw)).toMatchObject({ version: 2, sites: { github: { passkeys: 1, totp: false } } });
    expect(raw).not.toContain(key.privateKey);
    await vaultAdd(
      "work",
      "github",
      { urls: ["https://github.com/login"], username: "alice", password: "changed" },
      opts(),
    );
    const cred = await readCredential("work", "github", opts());
    expect(cred.password === "changed").toBe(true);
    expect(cred.passkeys?.map((p) => p.privateKey === key.privateKey)).toEqual([true]);
    expect(vaultSite("work", "github", sb.env)?.site.passkeys).toBe(1);

    // A site with passkeys only, created from its sign-in page.
    await vaultAddPasskey("work", "local", passkey({ rpId: "localhost" }), {
      ...opts(),
      urls: ["http://localhost:3000/"],
    });
    const local = await readCredential("work", "local", opts());
    expect([local.username, local.password, local.passkeys?.length]).toEqual([undefined, undefined, 1]);
    // Its key is hidden like a password once the vault's values are read for a recording.
    const values = await vaultValues("work", opts());
    expect(values.text(`key ${local.passkeys![0]!.privateKey}`)).toBe("key [vault: local passkey]");
  });

  it("loads every value of the vault into a server's redactor, and the new ones once the vault changes", async () => {
    await vaultAdd(
      "work",
      "github",
      { urls: ["https://github.com"], username: "alice.vault", password: PASSWORD },
      opts(),
    );
    const redactor = new Redactor();
    const preload = new VaultRedaction({ id: "work", env: sb.env }, redactor, opts().store);
    await preload.refresh();
    expect(redactor.text(`Welcome alice.vault (${PASSWORD})`)).toBe(
      "Welcome [vault: github username] ([vault: github password])",
    );
    // Nothing changed: the secret store is not read again.
    fake.remove(vaultItem("work", "github"));
    await preload.refresh();
    expect(redactor.text("alice.vault")).toBe("[vault: github username]");
    await vaultAdd(
      "work",
      "mail",
      { urls: ["https://mail.example.com"], username: "bob.mail", password: "another-one" },
      opts(),
    );
    expect(redactor.text("bob.mail")).toBe("bob.mail");
    await preload.refresh();
    expect(redactor.text("bob.mail another-one")).toBe("[vault: mail username] [vault: mail password]");
    expect(redactor.text("alice.vault")).toBe("[vault: github username]");
  });

  it("hides a user name as a whole word in any case, never inside a longer word", async () => {
    await vaultAdd(
      "work",
      "intranet",
      { urls: ["https://intranet.example.com"], username: "admin", password: PASSWORD },
      opts(),
    );
    const redactor = new Redactor();
    await new VaultRedaction({ id: "work", env: sb.env }, redactor, opts().store).refresh();
    expect(redactor.text("Contact the Admin team or the administrator; signed in as admin.")).toBe(
      "Contact the [vault: intranet username] team or the administrator; signed in as [vault: intranet username].",
    );
    // An escape right before it ends in a letter or a digit, and is a boundary all the same.
    for (const [text, hidden] of [
      ["?next=%2Fusers%2Fadmin", "?next=%2Fusers%2F[vault: intranet username]"],
      ["?next=%252Fusers%252Fadmin", "?next=%252Fusers%252F[vault: intranet username]"],
      ["q=%22admin%22&x=%20admin", "q=%22[vault: intranet username]%22&x=%20[vault: intranet username]"],
      ['{"note":"hello\\nadmin"}', '{"note":"hello\\n[vault: intranet username]"}'],
      ['{"note":"\\u0022admin\\tadmin"}', '{"note":"\\u0022[vault: intranet username]\\t[vault: intranet username]"}'],
      ["%2Fadministrator xadmin admin2", "%2Fadministrator xadmin admin2"],
    ] as const)
      expect(redactor.text(text), text).toBe(hidden);
    // browser_act refuses an instruction that holds a value: a longer word is not one.
    expect(redactor.covers("click the administrator link")).toBe(false);
    expect(redactor.covers("type ADMIN in the box")).toBe(true);
    // A password is hidden anywhere, inside other text too.
    expect(redactor.text(`x${PASSWORD}y`)).toBe("x[vault: intranet password]y");
  });

  it("says in stderr and in every result's note when the secret store cannot be read", async () => {
    await vaultAdd(
      "work",
      "github",
      { urls: ["https://github.com"], username: "alice.vault", password: PASSWORD },
      opts(),
    );
    const locked = { get: async () => Promise.reject(new Error("the keychain is locked")) } as unknown as ReturnType<
      typeof secretStore
    >;
    const lines: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      let now = 0;
      const preload = new VaultRedaction({ id: "work", env: sb.env }, new Redactor(), locked!, () => now);
      await preload.refresh();
      expect(preload.problem).toMatch(/the secret store item of "github": the keychain is locked/);
      now += 60_000;
      await preload.refresh();
      // Once per cause, not on every read.
      expect(lines.filter((l) => l.includes('vault values of "work" could not be read'))).toHaveLength(1);
      const reads = new VaultRedaction({ id: "work", env: sb.env }, new Redactor(), opts().store, () => now);
      await reads.refresh();
      expect(reads.problem).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses a key other than P-256, a relying party that covers none of the site's origins, and a ninth passkey", async () => {
    await vaultAdd("work", "github", { urls: ["https://github.com"], username: "alice", password: PASSWORD }, opts());
    const ed = generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    const err = await vaultAddPasskey("work", "github", passkey({ privateKey: ed }), opts()).catch((e: unknown) => e);
    expect(String(err)).toMatch(/only ECDSA P-256 \(ES256\) passkeys/);
    expect(String(err)).not.toContain(ed);
    await expect(vaultAddPasskey("work", "github", passkey({ rpId: "gitlab.com" }), opts())).rejects.toThrow(
      /covers none of the origins/,
    );
    for (let i = 0; i < 8; i++) await vaultAddPasskey("work", "github", passkey(), opts());
    await expect(vaultAddPasskey("work", "github", passkey(), opts())).rejects.toThrow(/8 passkeys already/);
  });

  it("stores what a sign-in changes in the index only, never lower, and a revoked passkey is not counted", async () => {
    await vaultAdd("work", "github", { urls: ["https://github.com"], username: "alice", password: PASSWORD }, opts());
    const key = passkey();
    await vaultAddPasskey("work", "github", key, opts());
    const item = fake.read(vaultItem("work", "github"));
    // A sign-in never writes the secret store item, so it cannot lose the password or the keys.
    fake.failWrites(true);
    for (const signCount of [7, 3, 5]) vaultUpdatePasskey("work", "github", key.credentialId, { signCount }, opts());
    expect(vaultUpdatePasskey("work", "github", key.credentialId, { userName: "alice\nbob" }, opts())).toBe(true);
    fake.failWrites(false);
    expect(fake.read(vaultItem("work", "github"))).toBe(item);
    const read = (await readCredential("work", "github", opts())).passkeys?.[0];
    expect([read?.signCount, read?.userName, read?.privateKey === key.privateKey]).toEqual([7, "alice", true]);
    expect(readFileSync(vaultPath("work", sb.env), "utf8")).not.toContain(key.privateKey);
    expect(vaultUpdatePasskey("work", "github", key.credentialId, { revoked: true }, opts())).toBe(true);
    expect((await readCredential("work", "github", opts())).passkeys?.[0]?.revoked).toBe(true);
    expect(vaultSite("work", "github", sb.env)?.site.passkeys).toBe(0);
    // No passkey left that the site offers: version 1 again, which turno-browser 0.14 reads, the
    // revocation kept in the index.
    expect(JSON.parse(readFileSync(vaultPath("work", sb.env), "utf8"))).toMatchObject({
      version: 1,
      sites: { github: { passkeyState: { [key.credentialId]: { revoked: true } } } },
    });
    // A site with no password stays version 2 with its passkeys revoked: 0.14 cannot read its item.
    const only = passkey({ rpId: "localhost" });
    await vaultAddPasskey("work", "local", only, { ...opts(), urls: ["http://localhost:3000/"] });
    vaultUpdatePasskey("work", "local", only.credentialId, { revoked: true }, opts());
    expect(JSON.parse(readFileSync(vaultPath("work", sb.env), "utf8")).version).toBe(2);
    expect(vaultUpdatePasskey("work", "github", "bm9uZQ==", { signCount: 9 }, opts())).toBe(false);
    // The password changed again: the sign count and the revocation stay.
    await vaultAdd("work", "github", { urls: ["https://github.com"], username: "alice", password: "changed" }, opts());
    const after = (await readCredential("work", "github", opts())).passkeys?.[0];
    expect([after?.signCount, after?.revoked]).toEqual([7, true]);
  });

  it("lists passkeys without their keys, replaces one by label, and removes them by label or all", async () => {
    await vaultAdd("work", "github", { urls: ["https://github.com"], username: "alice", password: PASSWORD }, opts());
    const old = passkey({ label: "turno work@laptop" });
    const renewed = passkey({ label: "turno work@laptop" });
    await vaultAddPasskey("work", "github", old, opts());
    await vaultAddPasskey("work", "github", renewed, { ...opts(), replaceLabel: true });
    await vaultAddPasskey("work", "github", passkey({ label: "Bitwarden import", origin: "imported" }), opts());
    const listed = await vaultPasskeys("work", "github", opts());
    expect(listed.map((k) => [k.label, k.credentialId === renewed.credentialId])).toEqual([
      ["turno work@laptop", true],
      ["Bitwarden import", false],
    ]);
    expect(JSON.stringify(listed)).not.toContain(renewed.privateKey);
    expect(await vaultRemovePasskeys("work", "github", { label: "turno work@laptop" }, opts())).toEqual({
      removed: ["turno work@laptop"],
      siteRemoved: false,
    });
    expect(vaultSite("work", "github", sb.env)?.site).toMatchObject({ passkeys: 1, password: true });

    // A site with passkeys only goes with its last one.
    await vaultAddPasskey("work", "local", passkey({ rpId: "localhost" }), {
      ...opts(),
      urls: ["http://localhost:3000/"],
    });
    expect(vaultSite("work", "local", sb.env)?.site).toMatchObject({ passkeys: 1, password: false });
    expect((await vaultRemovePasskeys("work", "local", { all: true }, opts())).siteRemoved).toBe(true);
    expect(vaultSite("work", "local", sb.env)).toBeUndefined();
    expect(fake.read(vaultItem("work", "local"))).toBeUndefined();
  });
});
