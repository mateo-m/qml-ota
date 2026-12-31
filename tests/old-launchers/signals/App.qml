import QtQuick 2.15

FocusScope {
    id: app

    property var saved
    property string version
    property string coreWorker
    property bool isFallback: false
    property bool isSavedReady: false
    property bool loaded: false
    readonly property bool hasPage: true

    signal started()
    signal failed()

    anchors.fill: parent
    onStarted: app.loaded = true

    Timer {
        interval: 20
        running: true
        onTriggered: app.started()
    }
}
