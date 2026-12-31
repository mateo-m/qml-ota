# qml-ota

Over-the-air updates for QML apps in Qt 5.15.

An installed app often cannot replace its own package, and a new package can take a long time to come through a store. With qml-ota, the package holds a small launcher and a complete copy of the app. At each start, the launcher asks a static web address for a newer version and opens its QML files over HTTPS. When anything goes wrong, it opens the installed copy.

The package has two parts:

- QML types for the app: `UpdateLoader` for the launcher and `UpdateCheck` for a "Check for updates" button.
- A publisher for your computer or CI: the `publishUpdate()` function and the `qml-ota` command. They write a folder that any static host can serve, and check what the host serves.

An installed launcher cannot be replaced over the air. Test it well before you ship it.

## Requirements

- Qt 5.15 with QtQuick 2.15. No C++ and no other module is needed. Apps for the Freebox Player have [their own section](#on-a-freebox-player).
- [Bun](https://bun.sh) 1.4.5 or later for the publisher. It does not run on Node.js.
- A static host with HTTPS, for example GitHub Pages.

## Install

1. Download `qml-ota-0.1.0.tgz` from the release and commit it in your app, for example in `vendor/`.
2. Add it to `package.json`, then run `bun install`:

   ```json
   { "devDependencies": { "qml-ota": "file:vendor/qml-ota-0.1.0.tgz" } }
   ```

3. Copy the QML folder into the app as `ota` when you build:

   ```ts
   import { cpSync } from "node:fs";
   import { qmlFolder } from "qml-ota";

   cpSync(qmlFolder, "app/ota", { recursive: true });
   ```

## Example

The app has two QML files next to the `ota` folder. `main.qml` is the launcher, and it always comes from the package. `Root.qml` is the app, and it comes from the package or from the web.

`app/main.qml`:

```qml
import QtQuick 2.15
import QtQuick.Window 2.15
import Qt.labs.settings 1.0
import "ota"

Window {
    width: 1280
    height: 720
    visible: true

    Settings {
        id: saved

        property string otaFailures
    }

    UpdateLoader {
        id: loader

        anchors.fill: parent
        focus: true
        applicationId: "org.example.clock"
        version: "1.0.0"
        channel: "https://updates.example.org/org.example.clock/1/"
        entry: Qt.resolvedUrl("Root.qml")
        settings: saved
        settingsReady: true
        Component.onCompleted: loader.start()
    }

    Text {
        anchors.centerIn: parent
        visible: !loader.ready
        text: loader.phase === "error" ? "The app cannot start." : "Starting"
    }
}
```

`app/Root.qml`:

```qml
import QtQuick 2.15

FocusScope {
    id: root

    property var saved
    property string version
    property bool loaded: false

    focus: true
    Component.onCompleted: root.loaded = true

    Text {
        anchors.centerIn: parent
        text: "Clock " + root.version
    }
}
```

Publish version 1.0.1 of the app:

```sh
bunx qml-ota publish --id org.example.clock --version 1.0.1 --entry Root.qml --source app --channel site/org.example.clock/1
```

Serve the `site` folder at `https://updates.example.org/`. The next start of the installed app opens version 1.0.1. [Publishing](https://github.com/mateo-m/qml-ota/wiki/Publishing) has a GitHub Pages workflow and the rules for the host.

## Which version opens

The launcher opens the published version when one of these is true:

- Its version number is higher than the installed one.
- The two numbers are equal, the launcher knows its own `revision`, and the published revision is different.

It opens the installed version in all other cases:

- The channel does not answer in time, or its answer is not a valid release for this app.
- The settings do not come in time, or they have no property for the failure counter.
- The files do not load, or the new version does not report that it is ready in time.
- The same revision already failed three times.

The launcher stores no files. It loads an update again at each start.

## UpdateLoader

A `FocusScope` that chooses the version, opens it and gives it the keyboard focus.

### Properties to set

| Property | Type | Default | Meaning |
| --- | --- | --- | --- |
| `applicationId` | `string` | `""` | The identifier of the app, as in its manifest. |
| `version` | `string` | `""` | The installed version: three numbers, such as `"1.0.0"`. |
| `revision` | `string` | `""` | The installed revision, when the build knows it. An empty string means unknown. |
| `channel` | `string` | `""` | The address of the channel folder, with a slash at the end. It must use `https`. `http` works only for `localhost`, `127.0.0.1` and `[::1]`. An empty string turns updates off. |
| `entry` | `url` | none | The root file of the installed app. The launcher opens the file with the same name in the update. |
| `settings` | `var` | `null` | The one `Settings` object of the app. |
| `settingsReady` | `bool` | `false` | Set it to `true` when `settings` has its saved values. |
| `failuresProperty` | `string` | `"otaFailures"` | The name of a `string` property in `settings` for the failure counter. |
| `installedProperties` | `var` | `{}` | More properties for the root item of the installed version. |
| `updateProperties` | `var` | `{}` | More properties for the root item of an update. |
| `asynchronous` | `bool` | `true` | With `false`, Qt creates the root item in one step. This blocks the screen and stops a splash animation. |
| `checkTimeout` | `int` | `3200` | Milliseconds for the answer of the channel. |
| `settingsTimeout` | `int` | `3000` | Milliseconds to wait for `settingsReady` after that answer. |
| `downloadTimeout` | `int` | `30000` | Milliseconds to load the files of an update. |
| `startTimeout` | `int` | `20000` | Milliseconds between the end of the download and `loaded`. |

### Properties to read

| Property | Type | Meaning |
| --- | --- | --- |
| `phase` | `string` | The current step. See the next table. |
| `ready` | `bool` | `true` when `phase` is `"ready"`. |
| `isUpdate` | `bool` | `true` when `item` comes from the channel. |
| `isUpToDate` | `bool` | `true` when the channel answered and has nothing newer. |
| `item` | `var` | The root item, or `null`. |
| `progress` | `real` | The downloaded part of an update, between 0 and 1. It is `-1` when unknown. |

| Phase | Meaning |
| --- | --- |
| `"waiting"` | `start()` was not called. |
| `"checking"` | The launcher waits for the channel, then for the settings. |
| `"downloading"` | The files of an update load. |
| `"starting"` | The update is being created, or it exists and is not `loaded` yet. |
| `"installed"` | The installed version loads. It has no time limit. |
| `"ready"` | The root item is `loaded`. |
| `"error"` | The installed version cannot open. Show a message. |

### Methods

`start()` begins the check. Call it once, after you set the properties. More calls do nothing.

## The root item

Installed or updated, the root file of the app must be a visual item with these properties:

| Property | Type | Meaning |
| --- | --- | --- |
| `saved` | `var` | The launcher sets it to `settings`. |
| `version` | `string` | The launcher sets it to the version that opened. |
| `loaded` | `bool` | The app sets it to `true` when it can take input. |

It also needs each property that you name in `installedProperties` or `updateProperties`.

- **Focus.** Set `focus: true` on the root item. The launcher gives focus to its loader, and Qt passes it to the item with `focus: true`.
- **Failure.** The root item can declare `signal failed()`. When an update emits it, also after `loaded`, the launcher counts a failure and opens the installed version at once. Emit it after `Component.onCompleted`. The launcher cannot hear it earlier, and then `startTimeout` applies.
- **After `loaded`.** The launcher clears the failure counter, and then only listens for `failed()`.
- **Pages.** Load every page of the app at the start. A page that loads later fails when the network is off or when the host removed the revision.

## Settings

On a Freebox Player, an app must have only one `Settings` object, because each change writes all the values of that object over the whole file. Declare it in the launcher with every property that the app needs, and pass it on as `settings`. A new saved property thus needs a new package.

`settings` can be any object with a text property for the counter that survives a restart. With `Settings` of `Qt.labs.settings`, the saved values are there at once, so `settingsReady` is `true` from the start.

The counter is a text such as `"435279f08fe3787f3735a654 1"`: the revision, and the number of its starts that did not reach `loaded`. The launcher writes it before the download, so a version that stops the whole app also counts. Closing the app during the download counts too.

## On a Freebox Player

The Player has its own `Application` and `Settings` types, and its settings load late. Use them in `main.qml` in place of `Window` and `Qt.labs.settings`:

```qml
import QtQuick 2.15
import fbx.application 1.0
import "ota"

Application {
    Settings {
        id: saved

        property string otaFailures

        onReady: Qt.callLater(function () { loader.settingsReady = true; })
    }

    UpdateLoader {
        id: loader

        // The other properties are the same as in the example above.
        settings: saved
        Component.onCompleted: loader.start()
    }
}
```

`ready` can come before or after `Component.onCompleted`. The `Qt.callLater` covers both cases.

A `WorkerScript` on a Player opens only files of the installed package.

## UpdateCheck

A manual check for a button in the app. It reads the channel and changes nothing.

```qml
import QtQuick 2.15
import "ota"

Text {
    id: button

    property string version

    text: updates.status === "checking" ? "Checking"
        : updates.status === "available" ? "Version " + updates.newestVersion + " opens at the next start"
        : updates.status === "current" ? "You have the newest version"
        : updates.status === "failed" ? "The check failed"
        : "Check for updates"
    Keys.onReturnPressed: updates.start()

    UpdateCheck {
        id: updates

        applicationId: "org.example.clock"
        version: button.version
        channel: "https://updates.example.org/org.example.clock/1/"
    }
}
```

Pass the `version` that the launcher gave to the root item, so the check compares with the version on the screen.

| Property | Type | Default | Meaning |
| --- | --- | --- | --- |
| `applicationId`, `channel`, `version`, `revision` | `string` | `""` | As in `UpdateLoader`. |
| `timeout` | `int` | `9000` | Milliseconds for the answer. |
| `status` | `string`, read-only | `"idle"` | `"idle"`, `"checking"`, `"available"`, `"current"` or `"failed"`. |
| `newestVersion` | `string`, read-only | `""` | The published version when `status` is `"available"`. |

`start()` begins a check. It does nothing while a check runs.

## publishUpdate

```ts
import { publishUpdate } from "qml-ota";

const { revision, folder } = publishUpdate({
  id: "org.example.clock",
  version: "1.0.1",
  entry: "Root.qml",
  source: "app",
  channelFolder: "site/org.example.clock/1",
});
```

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | The identifier of the app. |
| `version` | `string` | Three numbers. |
| `entry` | `string` | The root file, directly in `source`. Its name starts with a capital letter. |
| `source` | `string` | The folder with the built app. |
| `files` | `string[]`, optional | Paths in `source` with forward slashes. The default is every file, except names that start with a dot. |
| `revision` | `string`, optional | 16 to 64 lowercase hexadecimal characters. The default is a hash of the file names and contents. |
| `channelFolder` | `string` | The local folder that the host serves as the channel. |

It returns the `revision` and the `folder` with its files. It throws an `Error`, and leaves `current.json` as it was, when a value is not valid or when the revision already exists with other files.

You can run it again with the same files. It never removes an older revision.

## checkChannel

```ts
import { checkChannel } from "qml-ota";

const { revision, isCurrent } = await checkChannel({
  channelFolder: "site/org.example.clock/1",
  channel: "https://updates.example.org/org.example.clock/1/",
});
```

It downloads the newest update from the host and compares every byte with the local folder. A launcher cannot do this. A script that lost its last lines can still load, and the app then fails later.

| Field | Type | Meaning |
| --- | --- | --- |
| `channelFolder` | `string` | The local folder that `publishUpdate()` wrote. |
| `channel` | `string` | The address of the channel, as in the launcher. |

It returns the `revision`, and `isCurrent`, which is `true` when the host also serves the same `current.json`. It throws an `Error` with the list of the files that differ.

## isChannel

`isChannel(address)` tells whether the launcher accepts an address as its `channel`. Check the address with it when you build a package, because a launcher with a wrong address never looks for updates.

## The command

```sh
qml-ota publish --id <id> --version <x.y.z> --entry <file.qml> --source <folder> --channel <folder> [--revision <hex>] [file ...]
qml-ota check --channel <folder> --address <url>
```

`publish` takes the same values as `publishUpdate()` and prints the revision. `check` does the same as `checkChannel()`. When a command fails, it prints the reason and exits with code 1.

## Limits

- This package has never run on a Freebox Player. Its tests run in Qt 5.15 on a computer, with stand-ins for `fbx.application`. Statements here about a Player come from the apps that this code started in.
- There is no signature. Everyone who can write to the host can run code with the permissions of your app. See [Trust](https://github.com/mateo-m/qml-ota/wiki/Publishing#trust).
- An update cannot change `main.qml`, the `ota` folder that the launcher uses, the manifest or the declared settings. These need a new package.
- After `loaded`, the launcher only goes back when the update emits `failed()`. It does not see other faults.

The address, the format of `current.json` and the promise to installed launchers are in [Protocol](https://github.com/mateo-m/qml-ota/wiki/Protocol).

## Development

```sh
bun install
bun run typecheck
bun run test
bun run build && bun pm pack
```

The QML tests need `qmltestrunner` of Qt 5.15. On Ubuntu:

```sh
sudo apt-get install qtdeclarative5-dev-tools qml-module-qtquick2 qml-module-qtquick-window2 qml-module-qttest qml-module-qt-labs-settings
```

If it is not in `/usr/lib/qt5/bin`, set `QT5_BIN` to its folder. On a computer without these tools, set `QT5_PYTHON` to a Python that has the `PyQt5` package.

To release, change `version` in `package.json` and push a tag with the same number, such as `v0.1.0`.

## Documentation

The [wiki](https://github.com/mateo-m/qml-ota/wiki) has the rest of the documentation, and [wiki-check](https://github.com/mateo-m/wiki-check) keeps it equal to the code. Clone the wiki into `.wiki`, change the code and the pages together, then run:

```sh
bun run wiki eval
```

## License

[MIT](LICENSE)
