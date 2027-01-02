<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg" />
    <img src="docs/logo-light.svg" alt="Quilm" height="56" />
  </picture>
</h1>

Over-the-air updates for QML apps in Qt 5.15 and every later version.

An installed app often cannot replace its own package, and a new package can take a long time to come through a store. With Quilm, you put the new QML files on a static web host. The app opens them at its next start.

![A clock app is open in version 1.0.0. One command publishes version 1.0.1, and the next start of the app shows it](docs/update.webp)

- **Any static host.** GitHub Pages is enough. There is no server to run.
- **Always starts.** When the network, the host or the update fails, the app opens its installed copy.
- **Goes back by itself.** An update that fails three times is not tried again.
- **A few devices first.** You can give a version to a percentage of the devices, or to a single test device, and then to all.
- **Keeps updates on the device, if you want.** The app then opens the last update without a network, downloads only the files that changed, and can open a new version without a restart.
- **Only QML in your app.** It needs no C++. A small command publishes the updates from your computer or from CI.
- **A reason when an update is missing.** `quilm explain` says which version a device gets, and why. See [Missing updates](https://github.com/mateo-m/quilm/wiki/Missing-updates).
- **A dashboard, if you want one.** A small server in a container shows the live version, goes back to an earlier one, and counts devices. See [Dashboard](https://github.com/mateo-m/quilm/wiki/Dashboard).
- **For AI agents too.** An agent such as Claude can upload a version, make it live and go back, with the rights that you give it. See [AI agents](https://github.com/mateo-m/quilm/wiki/AI-agents).
- **Made on a TV.** It comes from two apps for the Freebox Player, and it works in any QML app. Each change is tested in Qt 5.15 and in all versions of Qt 6.

```qml
import QtQuick 2.15
import "ota"

UpdateLoader {
	applicationId: "org.example.clock"
	version: "1.0.0"
	channel: "https://updates.example.org/org.example.clock/1/"
	entry: Qt.resolvedUrl("Root.qml")
	settings: saved
	settingsReady: true
	Component.onCompleted: start()
}
```

## Documentation

<!-- code: none -->

Start with [Getting started](https://github.com/mateo-m/quilm/wiki/Getting-started). The rest is in the [wiki](https://github.com/mateo-m/quilm/wiki): [the QML types](https://github.com/mateo-m/quilm/wiki/QML-types), [publishing](https://github.com/mateo-m/quilm/wiki/Publishing), [the protocol](https://github.com/mateo-m/quilm/wiki/Protocol), and [the limits](https://github.com/mateo-m/quilm/wiki/Limits).

Everyone who can write to your host can run code in your app, unless you [sign your updates](https://github.com/mateo-m/quilm/wiki/Publishing#signed-updates). Read [Trust](https://github.com/mateo-m/quilm/wiki/Publishing#trust) first.

## License

[MIT](LICENSE)
