import QtCore
import QtQuick
import QtQuick.Window

Window {
    width: 960
    height: 540
    visible: true
    title: "Clock"

    Settings {
        id: settings

        property string otaFailures
        property string otaReports
    }

    Launcher {
        anchors.fill: parent
        channel: "http://127.0.0.1:8085/clock/"
        reports: "http://127.0.0.1:8085/reports/"
        saved: settings
    }
}
