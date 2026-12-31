import QtQuick 2.15
import Qt.labs.settings 1.0
import "ota"

Item {
    id: launcher

    property alias loader: loader
    property alias saved: saved

    width: 1280
    height: 720

    Settings {
        id: saved

        property string otaFailures

        fileName: "plain.ini"
    }

    UpdateLoader {
        id: loader

        anchors.fill: parent
        focus: true
        applicationId: "org.example.clock"
        version: "1.0.0"
        entry: Qt.resolvedUrl("Root.qml")
        settings: saved
        settingsReady: true
    }
}
