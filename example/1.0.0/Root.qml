import QtQuick 2.15

Item {
    id: root

    property var saved
    property string version
    property bool loaded: false

    Component.onCompleted: loaded = true

    Text {
        anchors.centerIn: parent
        text: "10:09"
        color: "#e8edf2"
        font { pixelSize: 88; weight: Font.Light }
    }

    Text {
        anchors { horizontalCenter: parent.horizontalCenter; bottom: parent.bottom; bottomMargin: 20 }
        text: "Clock " + root.version
        color: "#7d8a97"
        font.pixelSize: 15
    }
}
