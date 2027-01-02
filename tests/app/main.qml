import QtQuick 2.15
import fbx.application 1.0
import "ota"

Application {
    id: launcher

    property alias loader: loader
    property alias saved: saved

    Settings {
        id: saved

        property string otaFailures
        property string otaReports
        property string tries
        property int count

        onReady: Qt.callLater(function () { loader.settingsReady = true; })
    }

    UpdateLoader {
        id: loader

        anchors.fill: parent
        focus: true
        applicationId: "org.example.clock"
        version: "1.0.0"
        entry: Qt.resolvedUrl("Root.qml")
        settings: saved
        installedProperties: ({ origin: loader.isUpToDate ? "installed, up to date" : "installed" })
        updateProperties: ({ origin: "update" })
    }

    Item {
        visible: !loader.ready
        focus: visible
    }
}
