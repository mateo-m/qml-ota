import QtQuick 2.15

Item {
    property Item page
    property string phase
    property real progress
    property bool isReady

    signal finished()

    onIsReadyChanged: if (isReady) finished()
}
