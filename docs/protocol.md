# Protocol

What a launcher reads from a channel, and what a publisher must keep so that installed launchers continue to work.

## Channel

A channel is a folder on a static host. Its address ends with a slash.

```
https://updates.example.org/org.example.clock/1/
  current.json
  435279f08fe3787f3735a654/
    Root.qml
    qmldir
    parts/Hand.qml
    parts/qmldir
```

The address has these parts:

- `https`, or `http` for `localhost`, `127.0.0.1` and `[::1]`.
- A host, and a port if needed.
- One or more folder names. A name has letters, digits, `_`, `-` and `.`, and does not start with `.`.

It has no user name, query or fragment.

By convention, the last folder is the number of the contract between your launcher and your root file. Increase it when a new root file needs something that installed launchers do not give, such as a new saved property. Old launchers then stay on the old channel.

## current.json

```json
{ "id": "org.example.clock", "api": 1, "version": "1.0.1", "revision": "435279f08fe3787f3735a654" }
```

| Field | Value |
| --- | --- |
| `id` | The identifier of the app. It must equal the `applicationId` of the launcher. |
| `api` | The number `1`, the version of this protocol. |
| `version` | Three numbers of 1 to 5 digits, with dots between them. |
| `revision` | 16 to 64 lowercase hexadecimal characters. It is the name of the folder with the files. |

The file has at most 1024 characters. A launcher ignores other fields. It treats an answer with a status other than 200, or with a field that does not match, as no answer.

## Requests

1. The launcher asks for `current.json?check=<milliseconds>`. The number changes at each request, so a cache between the host and the Player does not give an old answer.
2. It loads `<revision>/<entry>`. The app chooses the name of the entry, and the launcher takes it from the installed root file.
3. Qt loads the files that the entry needs, and a `qmldir` in each folder.

The launcher never stops a request that runs too long. It ignores the answer. On a Player, a request that stops while an HTTP/2 connection opens blocks every later request to that host.

## Revision

A revision names one set of files, and its files never change. The publisher uses the first 24 characters of a SHA-256 hash. For each file, sorted by path, the input of the hash is the path, a zero byte, the size in decimal digits, a zero byte and the content.

The launcher does not compute this hash. A build can thus choose another revision, for example when it stamps the revision into its own files.

## Compatibility promise

An installed launcher cannot be replaced over the air. For `api` 1, each version of this package keeps these rules:

- The four fields of `current.json` keep their names, types and meaning.
- The entry is directly in the folder of the revision.
- The root item gets `saved` and `version`, and reports with `loaded`.
- Without a revision from the caller, the same files give the same revision.

The tests run two launchers that are older than this package against the output of the publisher. One waits for the `loaded` property. The other reads its own `newest.txt` and waits for the `started()` and `failed()` signals. An app with such a launcher keeps what it needs in its root file and writes `newest.txt` itself.
