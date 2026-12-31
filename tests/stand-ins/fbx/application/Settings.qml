import QtQuick 2.15
import "."

QtObject {
    id: settings

    signal ready()

    property Timer read: Timer {
        interval: Math.max(0, SettingsFile.readyAfterMs)
        running: SettingsFile.readyAfterMs >= 0
        onTriggered: {
            for (var name in SettingsFile.values) settings[name] = SettingsFile.values[name];
            settings.ready();
        }
    }
}
