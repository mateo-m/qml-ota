import QtQuick 2.15
import "parts"

FocusScope {
    id: root

    property var saved
    property string version
    property string origin
    property bool loaded: false
    property int presses: 0
    readonly property string title: title.text

    signal failed()

    focus: true
    Keys.onPressed: root.presses++
    Component.onCompleted: loaded = true

    Title {
        id: title

        text: "Clock " + root.version
    }

    Hand { focus: true }
}
