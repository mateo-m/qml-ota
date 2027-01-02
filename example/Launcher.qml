import QtQuick 2.15
import "ota"

// The part of the app that an update never replaces.
Rectangle {
    id: launcher

    property string channel
    property string reports
    property var saved: QtObject { property string otaFailures }

    color: "#101418"

    UpdateLoader {
        anchors.fill: parent
        applicationId: "org.example.clock"
        version: "1.0.0"
        channel: launcher.channel
        reports: launcher.reports
        entry: Qt.resolvedUrl("app/Root.qml")
        settings: launcher.saved
        settingsReady: true
        Component.onCompleted: start()
    }
}
