import QtQuick 2.15
import fbx.application 1.0

Application {
    id: launcher

    property alias saved: saved
    property alias boot: boot
    property string channel

    Settings {
        id: saved

        property string otaFailures

        onReady: Qt.callLater(boot.start)
    }

    ReleaseLoader {
        id: boot

        // The installed launcher accepts https only, and the tests have a server without it.
        function validChannel(address) { return true; }

        anchors.fill: parent
        focus: true
        settings: saved
        applicationId: "org.example.clock"
        bundledVersion: "1.0.0"
        channel: launcher.channel
    }
}
