import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Update, checkChannel, createKeyPair, publishUpdate } from "../src/index.js";
import { linkApp } from "../src/link.js";
import { createParts, readPublicKey, signRelease } from "../src/sign.js";

const ITEM = "import QtQuick 2.15\nItem {}\n";

// The first test key of RFC 8032, section 7.1. Everyone knows it.
const TEST_SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";

const PUBLIC_KEY = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";

const PKCS8_START = "302e020100300506032b657004220420";

const PRIVATE_KEY = `-----BEGIN ${"PRIVATE KEY"}-----\n${Buffer.from(PKCS8_START + TEST_SEED, "hex").toString("base64")}\n-----END ${"PRIVATE KEY"}-----\n`;

type Nacl = {
  readonly sign: {
    readonly detached: {
      readonly verify: (message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array) => boolean;
    };
  };
};

const importSigned = (name: string) =>
  import(join(import.meta.dir, "../qml/signed", name)) as Promise<{ default: unknown }>;

const link = (files: Readonly<Record<string, string>>) => {
  const bytes = Object.entries(files).map(([path, text]) => ({ path, bytes: new TextEncoder().encode(text) }));

  return linkApp(bytes, "Root.qml");
};

const readLinked = (files: Readonly<Record<string, string>>) =>
  link(files).files.at(-1)?.text.replaceAll("\u0001", "|") ?? "";

/** A root file with these lines in its object. */
const root = (...lines: string[]) => `import QtQuick 2.15\nItem {\n${lines.join("\n")}\n}\n`;

describe("a linked file", () => {
  const wrapped = (value: string) => `OtaFiles.resolve("",${value})`;

  const assigned = (object: string, name: string) =>
    `OtaFiles.set("",${object},"${name}","a.png",(o,v)=>{o.${name}=v})`;

  test.each([
    ["an image", 'Image { source: "a.png" }', `source:${wrapped('"a.png"')}`],
    ["a choice", 'Image { source: on ? "a.png" : "b.png" }', `source:${wrapped('on?"a.png":"b.png"')}`],
    [
      "a choice on two lines",
      'Image {\nsource: on\n? "a.png"\n: "b.png"\nwidth: 1 }',
      `source:${wrapped('on\n?"a.png":"b.png"')}\nwidth:1`,
    ],
    ["an address property", 'property url icon: "a.png"', `property url icon:${wrapped('"a.png"')}`],
    [
      "an alias",
      'property alias icon: image.source\nfunction set() { root.icon = "a.png" }\nImage { id: image }',
      assigned("root", "icon"),
    ],
    ["an assignment", 'function set() { image.source = "a.png"; go() }', `${assigned("image", "source")};go()`],
    ["resolvedUrl", 'property var icon: Qt.resolvedUrl("a.png")', `property var icon:OtaFiles.from("")("a.png")`],
    [
      "createComponent",
      'property var page: Qt.createComponent("Page.qml", item)',
      `Qt.createComponent(${wrapped('"Page.qml"')},item)`,
    ],
    [
      "setSource",
      'function set() { page.setSource("Page.qml", { a: 1 }) }',
      `page.setSource(${wrapped('"Page.qml"')},{a:1})`,
    ],
    [
      "a block",
      'Image { source: { if (on) return "a.png"; return "b.png" } }',
      `if(on)return ${wrapped('"a.png"')};return ${wrapped('"b.png"')}`,
    ],
    ["a default property", 'default property url icon: "a.png"', `default property url icon:${wrapped('"a.png"')}`],
    ["a name in brackets", 'function set() { image["source"] = "a.png" }', "OtaFiles.set("],
    [
      "a binding in code",
      'function set() { image.source = Qt.binding(function () { return "a.png" }) }',
      "{o.source=Qt.binding(v)})",
    ],
  ])("gives the address of %s to the launcher", (_, line, expected) => {
    expect(readLinked({ "Root.qml": root(line) })).toContain(expected);
  });

  test.each([
    ["a comparison", 'property var all: list.filter(function (a) { return a.source == "a.png" })'],
    ["a strict comparison", 'property bool on: image.source === "a.png"'],
    ["an inequality", 'property bool on: image.source !== "a.png"'],
    ["a list element", 'ListModel { ListElement { source: "a.png" } }'],
    ["a key of an object", 'property var all: ({ source: "a.png" })'],
    ["a text", 'property string text: "source: a.png"'],
    ["an alias", "property alias source: image.source"],
    ["a group", "source { width: 1 }"],
  ])("does not change %s", (_, line) => {
    expect(readLinked({ "Root.qml": root(line) })).not.toContain("resolve(");
  });

  test("keeps texts, regular expressions and templates, and loses comments", () => {
    const lines = [
      'property var all: ["/* a  b", /[/*]  "/g, `a  ${ 1 + 2 }  /* b */`] /* c */',
      "/* d */ property int b: 8 / 2 / 1",
    ];

    expect(readLinked({ "Root.qml": root(...lines) })).toContain(
      '["/* a  b",/[/*]  "/g,`a  ${1+2}  /* b */`]\nproperty int b:8/2/1',
    );
  });

  test("names itself at the end, because Qt shows the end of an address before the line of an error", () => {
    expect(readLinked({ "Root.qml": ITEM })).toEndWith("//Root.qml");
  });

  test.each([
    ["a text in quotes with two million characters", `property string text: "${"a".repeat(2_000_000)}"`],
    ["a cast and types", "function grow(item: var, size: int): int { return (item as Item).width + size }"],
  ])("can have %s", (_, line) => {
    expect(readLinked({ "Root.qml": root(line) }).length).toBeGreaterThan(line.length / 2);
  });

  test("can have the words of Qt 6", () => {
    const text = [
      "pragma ComponentBehavior: Bound",
      "pragma ValueTypeBehavior: Addressable, Inaddressable",
      'pragma Translator: "Clock"',
      "import QtQuick",
      '@Deprecated { reason: "old" }',
      "Item {",
      '@Since { version: "2" } property int a',
      "final property int b: 1",
      "virtual readonly property int c: 2_000",
      "required property int d",
      "component Part: Item {}",
      "}",
    ].join("\n");

    expect(readLinked({ "Root.qml": text })).toContain(
      "final property int b:1\nvirtual readonly property int c:2_000\nrequired property int d\n",
    );
  });

  test("finds the files of its own folder without an import", () => {
    const text = readLinked({
      "Root.qml": "import QtQuick 2.15\nTitle {}\n",
      "Title.qml": ITEM,
      qmldir: "Title 1.0 Title.qml\n",
    });

    expect(text.replace(/\|\d+\|/g, "|0|")).toStartWith(",/* x\nTitle 1.0 |0|\n#|/|*/");
  });

  test.each([
    [
      "a property of its type that is required",
      "required width; required property int a",
      "required width;required property int a",
    ],
    ["a semicolon after an object", "property var a: QtObject {};", "property var a:QtObject{};"],
    ["a binding with try", "property int a: try { 1 } catch (e) { 2 }", "property int a:try{1}catch(e){2}"],
  ])("can have %s", (_, line, expected) => {
    expect(readLinked({ "Root.qml": root(line) })).toContain(expected);
  });

  test("keeps the modules that a qmldir imports for its users", () => {
    const qmldir =
      "module Parts\r\nimport QtQuick.Layouts 1.15\r\n  import QtQuick.Window auto # size\r\noptional import QtQuick.Controls\r\nHand 1.0 Hand.qml\r\n";
    const own = readLinked({ "Root.qml": "import QtQuick 2.15\nRowLayout {}\n", qmldir });

    expect(own).toContain("\nimport QtQuick.Layouts 1.15\nimport QtQuick.Window\nimport QtQuick 2.15\n");

    const folder = { "parts/qmldir": qmldir, "parts/Hand.qml": ITEM };
    const named = readLinked({ "Root.qml": 'import QtQuick 2.15\nimport "parts" as P\nP.RowLayout {}\n', ...folder });

    expect(named).toContain("import QtQuick 2.15\nimport QtQuick.Layouts 1.15 as P\nimport QtQuick.Window as P\n");
  });

  test("finds a type that the qmldir of a named import leaves out, as Qt does", () => {
    const { files, warnings } = link({
      "Root.qml": 'import QtQuick 2.15\nimport "shared" as Shared\nShared.Label { icon: "a.png" }\n',
      "shared/Label.qml": root("property url icon"),
      "shared/qmldir": "Button 1.0 Button.qml\n",
      "shared/Button.qml": ITEM,
      "a.png": "x",
    });

    expect(files.map(({ name }) => name)).toContain("shared/Label.qml");
    expect(files.at(-1)?.text).toContain('OtaFiles.resolve("","a.png")');
    expect(warnings).toEqual([]);
  });

  test("comes after the files that it uses, and the entry is the last", () => {
    const { files } = link({
      "Root.qml": 'import QtQuick 2.15\nimport "parts"\nHand {}\n',
      "parts/Hand.qml": ITEM,
      "parts/qmldir": "Hand 1.0 Hand.qml\n",
      "zebra.png": "x",
    });

    expect(files.at(-1)?.name).toBe("Root.qml");
    expect(files.map(({ name }) => name)).toContain("zebra.png");
    files.forEach(({ text }, position) => {
      const positions = text.split("\u0001").filter((part, index) => index % 2 === 1 && /^\d+$/.test(part));

      for (const next of positions) expect(Number(next)).toBeLessThan(position);
    });
  });
});

describe("an update that cannot be signed", () => {
  const qmldir = "A 1.0 A.qml\nB 1.0 B.qml\n";

  test.each<[string, Record<string, string>]>([
    [
      "files that use each other: A.qml, B.qml, A.qml",
      { "Root.qml": "A {}", "A.qml": "B {}", "B.qml": "A {}", qmldir },
    ],
    [
      "Root.qml, line 1: a signed update cannot import https://example.org/a.js",
      { "Root.qml": 'import "https://example.org/a.js" as A\nItem {}' },
    ],
    [
      "Root.qml, line 2: parts/qmldir is not in the update",
      { "Root.qml": 'import QtQuick 2.15\nimport "parts"\nItem {}' },
    ],
    ["Root.qml, line 1: a.js is not in the update", { "Root.qml": 'import "a.js" as A\nItem {}' }],
    ["Root.qml, line 1: the import of a.js has no name", { "Root.qml": 'import "a.js"\nItem {}', "a.js": "" }],
    [
      "Root.qml, line 3: a signed update cannot use Qt.include()",
      { "Root.qml": root('property var a: Qt.include("a.js")') },
    ],
    [
      "Root.qml, line 3: a signed update cannot have a WorkerScript",
      { "Root.qml": root('WorkerScript { source: "a.js" }') },
    ],
    [
      "Root.qml, line 3: a signed update uses the name OtaFiles itself",
      { "Root.qml": root("property int a: OtaFiles.b") },
    ],
    ["Root.qml has the control character U+0001", { "Root.qml": root('property string a: "\u0001"') }],
    ["Cannot read Root.qml, line 3", { "Root.qml": root('property string a: "b') }],
    [
      "Root.qml, line 1: a signed update cannot import /a.js",
      { "Root.qml": 'import "/a.js" as A\nItem {}', "a.js": "" },
    ],
    [
      "Root.qml, line 3: a signed update cannot find a file or a library from inside the component Icon",
      { "Root.qml": root('component Icon: Image { source: "a.png" }') },
    ],
    [
      "Root.qml, line 3: a signed update cannot use Icon from inside A",
      {
        "Root.qml": 'import QtQuick 2.15\nimport "parts"\nA.Icon {}',
        "parts/A.qml": root("component Icon: Image {}"),
        "parts/qmldir": "A 1.0 A.qml\n",
      },
    ],
  ])("%s", (message, files) => {
    expect(() => link(files)).toThrow(message);
  });

  test("text that is not UTF-8", () => {
    expect(() => linkApp([{ path: "Root.qml", bytes: Uint8Array.of(0xff) }], "Root.qml")).toThrow(
      "Root.qml is not UTF-8 text",
    );
  });

  test("names a file that the entry does not use, and goes on", () => {
    const { files, leftOut } = link({ "Root.qml": ITEM, "Late.qml": root('WorkerScript { source: "a.js" }') });

    expect(files.map(({ name }) => name)).not.toContain("Late.qml");
    expect(leftOut).toEqual([{ path: "Late.qml", reason: expect.stringContaining("WorkerScript") as string }]);
  });

  test.each([
    ["too large for Qt", [{ name: "Root.qml", text: `,${"a".repeat(8_000_000)}` }]],
    ["too large: 16", [{ name: "a.png", text: `image/png;base64,${"a".repeat(16_000_000)}` }]],
    ["too many files: 5000", Array.from({ length: 5000 }, (_, index) => ({ name: `${index}.qml`, text: "," }))],
  ])("%s", (message, files) => {
    expect(() =>
      signRelease({ id: "org.example.clock", api: 1, version: "1.0.1", revision: "0123456789abcdef", files }, [
        PRIVATE_KEY,
      ]),
    ).toThrow(message);
  });

  test("counts the longer names that the parts have", () => {
    const files = Array.from({ length: 1000 }, (_, index) => ({
      name: `qmldir: ${index}`,
      text: `,${String(index).padEnd(300, "a")}\n#`,
    }));

    expect(() =>
      createParts({ id: "org.example.clock", api: 1, version: "1.0.1", revision: "0123456789abcdef", files }, []),
    ).toThrow("too many files: 1000");
  });
});

describe("a warning", () => {
  const files = { "a.png": "x", "Page.qml": ITEM };

  test.each([
    ["an animation", 'PropertyAction { property: "source"; value: "a.png" }'],
    ["a Binding", 'Binding { property: "source"; value: "a.png" }'],
    ["createObject", 'function make() { part.createObject(root, { source: "a.png" }) }'],
    ["an argument", 'function make() { open("a.png") }'],
  ])("names the file, the line and what to write for a file name in %s", (_, line) => {
    expect(link({ ...files, "Root.qml": root(line) }).warnings).toEqual([
      expect.stringMatching(/^Root\.qml, line 3: "a\.png" .* write Qt\.resolvedUrl\("a\.png"\)$/),
    ]);
  });

  test.each([
    ["an address property", 'Image { source: "b.png" }'],
    ["a choice", 'Image { source: on ? "a.png" : "b.png" }'],
    ["createComponent", 'property var part: Qt.createComponent("b.png")'],
  ])("names a file that is not there in %s", (_, line) => {
    expect(link({ ...files, "Root.qml": root(line) }).warnings).toEqual([
      expect.stringMatching(/^Root\.qml, line 3: "b\.png" is not a file of the update\. /),
    ]);
  });

  test.each([
    ["an empty address", 'Image { source: "" }'],
    ["a whole address", 'Image { source: "qrc:/b.png" }'],
    ["a folder", 'property url folder: "parts/"'],
    ["an address property", 'Image { source: "a.png" }'],
    ["Qt.resolvedUrl", 'PropertyAction { property: "source"; value: Qt.resolvedUrl("a.png") }'],
    ["a text that names no file", 'PropertyAction { property: "text"; value: "b.png" }'],
  ])("is not there for %s", (_, line) => {
    expect(link({ ...files, "Root.qml": root(line) }).warnings).toEqual([]);
  });

  test("is not there for the import of a module", () => {
    const modules = {
      "a.mjs": 'import { b } from "./b.mjs";\nexport const a = b;\n',
      "b.mjs": "export const b = 1;\n",
      "c.mjs": 'export { b } from "./b.mjs";\nexport * from "./a.mjs";\n',
    };

    expect(
      link({ ...modules, "Root.qml": 'import QtQuick 2.15\nimport "c.mjs" as C\nItem { width: C.a }\n' }).warnings,
    ).toEqual([]);
  });
});

describe("the signature", () => {
  const files = [
    { name: "a.qml", text: ",é" },
    { name: "Root.qml", text: ",b" },
  ];
  const release = { id: "org.example.clock", api: 1, version: "1.0.1", revision: "0123456789abcdef", files };

  // The hashes come from sha256sum. Installed launchers build the same text, so it can never change.
  const statement = `qml-ota signed update 1
org.example.clock
1
1.0.1
0123456789abcdef
aa9ade697df449bf5d8ef1572c8c78adadfa40f8b474a689aed3030c7c20e1fc a.qml
9019dc6e33b1575523470be2d38ac90594439ba705352b50ac02abbc0b4bfbab Root.qml
`;

  test("covers the app, the protocol, the version, the revision, and each name and hash", () => {
    const signed: unknown = JSON.parse(signRelease(release, [PRIVATE_KEY]));

    expect(signed).toEqual({
      signatures: { [PUBLIC_KEY]: sign(null, Buffer.from(statement), PRIVATE_KEY).toString("hex") },
      files,
    });
  });

  test("is in an ASCII file", () => {
    expect(signRelease(release, [PRIVATE_KEY])).toMatch(/^[\n -~]+$/);
  });

  test("can come from more than one key", () => {
    const other = createKeyPair();
    const { signatures } = JSON.parse(signRelease(release, [PRIVATE_KEY, other.privateKey])) as { signatures: object };

    expect(Object.keys(signatures).sort()).toEqual([PUBLIC_KEY, other.publicKey].sort());
  });

  test("has the public key of RFC 8032", () => expect(readPublicKey(PRIVATE_KEY)).toBe(PUBLIC_KEY));

  test("does not show a wrong key", () => {
    const wrong = generateKeyPairSync("ec", { namedCurve: "P-256" })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString();

    for (const text of ["secret-text", "", wrong, PRIVATE_KEY.replace("MC4C", "AAAA")]) {
      expect(() => readPublicKey(text)).toThrow(/^The private key is not an Ed25519 key in the PEM format$/);
    }
  });
});

describe("the code from other authors", () => {
  // The hashes of the files in the npm packages.
  test.each([
    ["nacl.mjs", "6bcd37a3b20dce913f82d4b23e4e2b661058b4b953df8a3f8c45d56ac4f72447"],
    ["sha256.mjs", "08abbd6528bcc26760f49399b9064b87199b9245ad22eea283f30fcffd79c8b3"],
  ])("%s has no change but its first and last line", (name, hash) => {
    const text = readFileSync(join(import.meta.dir, "../qml/signed", name), "utf8");
    const original = text.slice(text.indexOf("\n") + 1, text.lastIndexOf("export default"));

    expect(createHash("sha256").update(original).digest("hex")).toBe(hash);
  });

  test("agrees with Node.js", async () => {
    const nacl = (await importSigned("nacl.mjs")).default as Nacl;
    const sha256 = (await importSigned("sha256.mjs")).default as (message: Uint8Array) => ArrayLike<number>;
    const key = new Uint8Array(Buffer.from(PUBLIC_KEY, "hex"));

    for (let size = 0; size < 200; size += 7) {
      const message = new Uint8Array(size).fill(size);
      const signature = new Uint8Array(sign(null, message, PRIVATE_KEY));

      expect(Buffer.from(sha256(message)).toString("hex")).toBe(createHash("sha256").update(message).digest("hex"));
      expect(nacl.sign.detached.verify(message, signature, key)).toBe(true);
      signature[size % 64] = (signature[size % 64] as number) ^ 1;
      expect(nacl.sign.detached.verify(message, signature, key)).toBe(false);
    }
  });
});

describe("a published signed update", () => {
  const { publicKey, privateKey } = createKeyPair();

  let folder: string;

  let source: string;

  let channelFolder: string;

  const publish = (changes: Partial<Update> = {}) =>
    publishUpdate({
      ...{
        id: "org.example.clock",
        version: "1.0.1",
        entry: "Root.qml",
        source,
        channelFolder,
        privateKeys: [privateKey],
      },
      ...changes,
    });

  const list = () =>
    readdirSync(channelFolder, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .sort();

  const run = (args: readonly string[], env: Readonly<Record<string, string>> = {}) => {
    const command = [process.execPath, join(import.meta.dir, "../src/cli.ts"), ...args];
    const { exitCode, stdout, stderr } = Bun.spawnSync(command, { env: { ...process.env, ...env } });

    return { exitCode, stdout: stdout.toString().trim(), stderr: stderr.toString().trim() };
  };

  const createArgs = () => [
    ...["publish", "--id", "org.example.clock", "--version", "1.0.1", "--entry", "Root.qml"],
    ...["--source", source, "--channel", channelFolder],
  ];

  const readSigners = (revision: string) => {
    const text = readFileSync(join(channelFolder, `${revision}.signed.json`), "utf8");

    return Object.keys((JSON.parse(text) as { signatures: object }).signatures);
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "quilm-signed-"));
    source = join(folder, "app");
    channelFolder = join(folder, "site");
    mkdirSync(source);
    writeFileSync(join(source, "Root.qml"), ITEM);
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  test("only adds one file for launchers without a key", () => {
    const { revision } = publish({ privateKeys: undefined });
    const current = readFileSync(join(channelFolder, "current.json"), "utf8");
    const before = list();

    expect(publish().revision).toBe(revision);
    expect(readFileSync(join(channelFolder, "current.json"), "utf8")).toBe(current);
    expect(list()).toEqual([...before, `${revision}.signed.json`].sort());
  });

  test("signs the list of the parts too, and keeps it when the same files come without a key", () => {
    const { revision } = publish();
    const path = join(channelFolder, `${revision}.parts.json`);
    const signed = readFileSync(path, "utf8");

    expect(Object.keys((JSON.parse(signed) as { signatures: object }).signatures)).toEqual([readPublicKey(privateKey)]);
    publish({ privateKeys: undefined });
    expect(readFileSync(path, "utf8")).toBe(signed);
  });

  test("writes nothing when the link fails or the key is wrong", () => {
    expect(() => publish({ privateKeys: ["a"] })).toThrow("The private key is not");
    writeFileSync(join(source, "Root.qml"), 'import "gone.js" as Gone\nItem {}');
    expect(() => publish()).toThrow("gone.js is not in the update");
    expect(existsSync(channelFolder)).toBe(false);
  });

  test.each([1, 4, 8, 15])("does not publish a private key in lines of %d characters", (length) => {
    const [start = "", body = "", end = ""] = privateKey.trim().split("\n");
    const short = [start, ...(body.match(new RegExp(`.{1,${length}}`, "g")) ?? []), end].join("\n");

    expect(createPrivateKey(short).asymmetricKeyType).toBe("ed25519");

    for (const text of [short, short.replaceAll("\n", "\r\n"), `var key = ${JSON.stringify(short)};`]) {
      writeFileSync(join(source, "ota.pem"), text);
      expect(() => publish()).toThrow("The files of the update include a private key");
    }
  });

  test("does not publish a private key in short lines of code, also with many + letters", () => {
    const start = "-----BEGIN PRIVATE KEY-----";
    const end = "-----END PRIVATE KEY-----";
    const lines = `MC4CAQAwBQYDK2VwBCIEIP${"+".repeat(42)}`.match(/.{1,8}/g) ?? [];
    const pem = [start, ...lines, end].join("\n");

    expect(createPrivateKey(pem).asymmetricKeyType).toBe("ed25519");

    for (const text of [
      pem,
      [start, ...lines, end].map((line) => `"${line}\\n"`).join(" +\n  "),
      JSON.stringify([start, ...lines, end]),
    ]) {
      writeFileSync(join(source, "ota.pem"), text);
      expect(() => publish()).toThrow("The files of the update include a private key");
    }
  });

  test("does not publish a private key, also without a signature", () => {
    writeFileSync(join(source, "ota.pem"), privateKey);
    expect(() => publish()).toThrow("The files of the update include a private key");
    expect(() => publish({ privateKeys: undefined })).toThrow("The files of the update include a private key");
    expect(existsSync(channelFolder)).toBe(false);
    writeFileSync(join(source, "ota.pem"), `var key = ${JSON.stringify(privateKey)};`);
    expect(() => publish()).toThrow("The files of the update include a private key");
    writeFileSync(
      join(source, "ota.pem"),
      'var start = "-----BEGIN PRIVATE KEY-----", end = "-----END PRIVATE KEY-----";',
    );
    expect(publish().revision).toBeString();
    writeFileSync(
      join(source, "ota.pem"),
      "// The line -----BEGIN PRIVATE KEY----- is the first one of the file, and -----END PRIVATE KEY----- is the last one.",
    );
    expect(publish().revision).toBeString();
  });

  test("is part of the check of the host", async () => {
    const { revision } = publish();
    const gone = new Set<string>();

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: ({ url }) => {
        const path = new URL(url).pathname.replace("/clock/", "");

        return gone.has(path) ? new Response("", { status: 404 }) : new Response(Bun.file(join(channelFolder, path)));
      },
    });
    const check = () => checkChannel({ channelFolder, channel: `${server.url.origin}/clock/` });

    try {
      expect(await check()).toEqual({ revision, isCurrent: true });
      gone.add(`${revision}.signed.json`);
      await expect(check()).rejects.toThrow(`${revision}.signed.json: status 404`);
    } finally {
      await server.stop(true);
    }
  });

  const readKeys = (output: string) => output.match(/[a-f0-9]{64}/g) ?? [];

  const launcher = (keys: string) =>
    `import QtQuick 2.15\nimport "ota" as Ota\nItem {\nOta.UpdateLoader {\nfocus: true\npublicKeys: ${keys}\n}\n}\n`;

  describe("with a launcher", () => {
    const other = createKeyPair();

    const trust = (...keys: string[]) => writeFileSync(join(source, "main.qml"), launcher(JSON.stringify(keys)));

    test.each([
      ["a list with the key", () => trust(other.publicKey, publicKey)],
      ["an empty list", () => trust()],
      [
        "a list that only the app knows",
        () => writeFileSync(join(source, "main.qml"), launcher(`[beta ? "${other.publicKey}" : key]`)),
      ],
      [
        "keys of something else",
        () => writeFileSync(join(source, "Contacts.qml"), 'KeyList { publicKeys: ["ssh-ed25519 AAAA"] }\n'),
      ],
    ])("publishes for %s", (_, write) => {
      write();
      expect(publish().keyWarnings).toEqual([]);
    });

    test("warns about a launcher that refuses the update when another one opens it", () => {
      trust(other.publicKey, createKeyPair().publicKey);
      writeFileSync(join(source, "beta.qml"), launcher(`["${publicKey}", "${other.publicKey}"]`));
      expect(publish().keyWarnings).toEqual([
        expect.stringContaining("main.qml, line 6: this app does not trust the key of this update"),
      ]);

      for (const text of [launcher("[]"), "UpdateLoader { focus: true }\n"]) {
        writeFileSync(join(source, "beta.qml"), text);
        // Without --details, the command only counts the other notes.
        expect(run(createArgs()).stderr).toContain("Warning: main.qml, line 6: this app opens only signed updates");
      }
    });

    test("warns about a launcher that it cannot read", () => {
      writeFileSync(join(source, "main.qml"), launcher(`["${publicKey}" "${other.publicKey}"]`));
      expect(publish().keyWarnings).toEqual([
        "Cannot read main.qml, line 6: Unexpected token. The publisher cannot check publicKeys in this file",
      ]);
    });

    test("stops when the launcher would refuse the update", () => {
      trust(other.publicKey);
      expect(() => publish()).toThrow("main.qml, line 6: this app does not trust the key of this update");
      expect(() => publish()).toThrow(publicKey);
      expect(() => publish({ privateKeys: undefined })).toThrow("this one has no signature");

      for (const keys of [
        `["${publicKey}", "${other.publicKey.toUpperCase()}"]`,
        `["${publicKey}", "${"0".repeat(64)}"]`,
        `["${publicKey}", 1]`,
        `["${publicKey.slice(1)}", key]`,
        `"${publicKey}"`,
      ]) {
        writeFileSync(join(source, "main.qml"), launcher(keys));
        expect(() => publish()).toThrow("main.qml, line 6: this app refuses every update");
      }
      expect(existsSync(channelFolder)).toBe(false);
    });

    test("warns when the launcher has one key, also when the list has it two times", () => {
      const expected = [expect.stringContaining("main.qml, line 6: this app trusts only one key")];

      trust(publicKey);
      expect(publish().keyWarnings).toEqual(expected);
      trust(publicKey, publicKey);
      expect(publish().keyWarnings).toEqual(expected);
    });

    test("can be in another place", () => {
      const path = join(folder, "main.qml");
      const publishFor = (file: string) =>
        run([...createArgs(), "--launcher", file], { QUILM_PRIVATE_KEY: privateKey });
      const publishWith = (text: string) => {
        writeFileSync(path, text);

        return publishFor(path);
      };

      // The launcher of a package that is somewhere else does not need to trust this key.
      trust(other.publicKey);
      expect(publishWith(launcher(`["${publicKey}"]`)).stderr).toContain("this app trusts only one key");
      expect(publishWith(launcher(`["${other.publicKey}"]`)).stderr).toContain("does not trust the key of this update");
      for (const text of [launcher("keys"), ITEM])
        expect(publishWith(text).stderr).toStartWith("Cannot read publicKeys");
      for (const file of ["", folder, join(folder, "gone.qml")])
        expect(publishFor(file).stderr).toStartWith("Cannot read publicKeys");
      expect(publishWith(launcher('["a" "b"]')).stderr).toContain("line 6: Unexpected token");
    });
  });

  test("keeps each signature of a version that devices have", () => {
    const other = createKeyPair();
    const { revision } = publish();

    for (const share of [undefined, 0]) {
      expect(() => publish({ privateKeys: [other.privateKey], share })).toThrow(`a signature of ${publicKey}`);
    }
    expect(readSigners(revision)).toEqual([publicKey]);
    publish({ privateKeys: [privateKey, other.privateKey] });
    expect(readSigners(revision).sort()).toEqual([publicKey, other.publicKey].sort());
  });

  test("lets a team try its backup key with the same files, and then sign that version with the main key", () => {
    const backup = createKeyPair();
    const revision = "0123456789abcdef01234567";

    publish();
    expect(() => publish({ version: "1.0.2", share: 0 })).toThrow("another --revision");
    publish({ version: "1.0.2", revision, privateKeys: [backup.privateKey], share: 0 });
    expect(readSigners(revision)).toEqual([backup.publicKey]);
    publish({ version: "1.0.2", revision });
    expect(readSigners(revision)).toEqual([publicKey]);
  });

  test("gets its key from files or from the environment", () => {
    const other = createKeyPair();
    const keyFile = join(folder, "a.pem");
    const otherFile = join(folder, "b.pem");

    writeFileSync(keyFile, privateKey);
    writeFileSync(otherFile, other.privateKey);

    // No device gets it, so each run can replace the signatures.
    const args = [...createArgs(), "--share", "0"];
    const revision = run([...args, "--key", keyFile, "--key", otherFile]).stdout;

    expect(readSigners(revision).sort()).toEqual([publicKey, other.publicKey].sort());
    expect(run(args, { QUILM_PRIVATE_KEY: other.privateKey }).exitCode).toBe(0);
    expect(readSigners(revision)).toEqual([other.publicKey]);
    expect(run(args, { QML_OTA_PRIVATE_KEY: privateKey }).exitCode).toBe(0);
    expect(readSigners(revision)).toEqual([publicKey]);
  });

  test("does not print a wrong key", () => {
    const expected = { exitCode: 1, stdout: "", stderr: "The private key is not an Ed25519 key in the PEM format" };

    expect(run(createArgs(), { QUILM_PRIVATE_KEY: "secret-text" })).toEqual(expected);
  });

  test("stops when the variable of the key is empty", () => {
    const expected = {
      exitCode: 1,
      stdout: "",
      stderr: "QUILM_PRIVATE_KEY is empty. Remove it to publish without a signature",
    };

    expect(run(createArgs(), { QUILM_PRIVATE_KEY: "" })).toEqual(expected);
    expect(existsSync(channelFolder)).toBe(false);
  });

  const secret = privateKey.split("\n")[1] ?? "";

  test.each([
    ["the text of the key", () => [...createArgs(), `--key=${privateKey}`]],
    ["the text of the key on one line", () => [...createArgs(), `--key=${privateKey.replaceAll("\n", " ")}`]],
    ["the words of the key", () => [...createArgs(), ..."--key=".concat(privateKey).split(/\s/)]],
    ["the middle of the key", () => [...createArgs(), "--key", secret]],
    ["the text of the key as an option", () => [...createArgs(), privateKey]],
    ["a new key with the text of the key", () => ["key", `--key=${privateKey}`]],
    ["a new key with the middle of the key", () => ["key", "--key", secret]],
    ["a new key in a folder that is not there", () => ["key", "--key", `${secret}/a`]],
  ])("does not print %s", (_, createWrongArgs) => {
    const { exitCode, stdout, stderr } = run(createWrongArgs());

    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/--key/);
    expect(stderr).not.toContain(secret.slice(20, 40));
  });

  test.skipIf(process.platform === "win32")("warns when others can read the key file", () => {
    const keyFile = join(folder, "a.pem");

    writeFileSync(keyFile, privateKey, { mode: 0o644 });
    expect(run([...createArgs(), "--key", keyFile]).stderr).toContain("chmod 600");
    chmodSync(keyFile, 0o600);
    expect(run([...createArgs(), "--key", keyFile]).stderr).toBe("");
  });

  test("prints each warning", () => {
    writeFileSync(join(source, "a.png"), "x");
    writeFileSync(join(source, "Root.qml"), root('Binding { property: "source"; value: "a.png" }'));
    expect(run(createArgs(), { QUILM_PRIVATE_KEY: privateKey }).stderr).toStartWith(
      'Warning: Root.qml, line 3: "a.png"',
    );
  });

  test("names each file that it leaves out", () => {
    writeFileSync(join(source, "Late.qml"), root('WorkerScript { source: "a.js" }'));
    expect(run(createArgs(), { QUILM_PRIVATE_KEY: privateKey }).stderr).toStartWith(
      "Not in the signed update: Late.qml (Late.qml, line 3:",
    );
  });

  test("starts with a main key and a backup key", () => {
    const files = ["ota.pem", "ota-backup.pem"].map((name) => join(folder, name));
    const [main = "", backup = ""] = files;
    const made = run(["key", "--key", main]);
    const texts = files.map((path) => readFileSync(path, "utf8"));
    const [publicKey = "", backupKey = ""] = texts.map(readPublicKey);

    expect(backupKey).not.toBe(publicKey);
    expect(made.exitCode).toBe(0);
    expect(made.stdout).toBe(`publicKeys: [\n    "${publicKey}", // ota.pem\n    "${backupKey}" // ota-backup.pem\n]`);
    for (const path of files) expect(made.stderr).toContain(`Made ${path}.`);
    expect(made.stderr).toContain(`Move ${backup} to a safe place`);

    writeFileSync(join(source, "main.qml"), launcher(made.stdout.replace("publicKeys: ", "")));
    expect(publish({ privateKeys: texts.slice(1) }).keyWarnings).toEqual([]);

    expect(run(["key", "--key", main])).toEqual({ exitCode: 0, stdout: publicKey, stderr: "" });
    expect(run(["key", "--key", main, "--key", backup]).stdout).toBe(made.stdout);
    expect(files.map((path) => readFileSync(path, "utf8"))).toEqual(texts);
    // A file without --key would be ignored, and nobody would notice.
    expect(run(["key", "--key", main, join(folder, "b.pem")])).toMatchObject({ exitCode: 1, stdout: "" });
  });

  test("adds a backup key to one key, and puts it in the place of a lost main key", () => {
    const [main = "", backup = "", next = ""] = ["ota.pem", "ota-backup.pem", "ota-backup-2.pem"].map((name) =>
      join(folder, name),
    );
    const both = ["key", "--key", main, "--key", backup];

    writeFileSync(main, privateKey, { mode: 0o600 });

    const added = run(both);
    const [, backupKey = ""] = readKeys(added.stdout);

    expect(readKeys(added.stdout)).toEqual([publicKey, readPublicKey(readFileSync(backup, "utf8"))]);
    expect(added.stderr).not.toContain(`Made ${main}`);

    rmSync(main);
    for (const args of [both, both.slice(0, 3)]) {
      expect(run(args).stderr).toStartWith(`${backup} is here, but the file of the main key`);
      expect(existsSync(main)).toBe(false);
    }

    copyFileSync(backup, main);

    const after = run(["key", "--key", main, "--key", next]);

    expect(after.stderr).not.toContain(`Made ${main}`);
    expect(readKeys(after.stdout)).toEqual([backupKey, readPublicKey(readFileSync(next, "utf8"))]);
    expect(after.stdout).not.toContain(publicKey);
  });

  test("leaves no new key file when it cannot make all of them", () => {
    const file = join(folder, "ota.pem");

    expect(run(["key", "--key", file, "--key", join(folder, "gone", "b.pem")])).toMatchObject({
      exitCode: 1,
      stdout: "",
    });
    expect(existsSync(file)).toBe(false);
    expect(run(["key", "--key", file, "--key", file]).stderr).toContain("have the same key");
    expect(existsSync(file)).toBe(false);
  });
});
