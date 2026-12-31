import QtQuick 2.15

Rectangle {
    id: root

    property var saved
    property string version
    property bool loaded: false

    gradient: Gradient {
        GradientStop { position: 0; color: "#ff9a5a" }
        GradientStop { position: 1; color: "#d9486e" }
    }

    Component.onCompleted: loaded = true

    Row {
        anchors.centerIn: parent
        spacing: 40

        Rectangle {
            id: face

            width: 170
            height: 170
            radius: 85
            color: "#fff6ef"

            Repeater {
                model: 12

                Item {
                    anchors.fill: parent
                    rotation: 30 * index

                    Rectangle {
                        anchors.horizontalCenter: parent.horizontalCenter
                        y: 10
                        width: 3
                        height: index % 3 ? 7 : 14
                        radius: 1.5
                        color: "#c9a797"
                    }
                }
            }

            Repeater {
                model: [
                    { angle: 304.5, reach: 46, width: 7, color: "#3a2230" },
                    { angle: 54, reach: 66, width: 5, color: "#3a2230" }
                ]

                Rectangle {
                    x: (face.width - width) / 2
                    y: face.height / 2 - height
                    width: modelData.width
                    height: modelData.reach
                    radius: width / 2
                    color: modelData.color
                    antialiasing: true
                    transformOrigin: Item.Bottom
                    rotation: modelData.angle
                }
            }

            Rectangle {
                x: (face.width - width) / 2
                y: face.height / 2 - height + 12
                width: 2
                height: 84
                antialiasing: true
                color: "#d9486e"
                transform: Rotation {
                    origin { x: 1; y: 72 }

                    NumberAnimation on angle { from: 180; to: 540; duration: 60000; loops: Animation.Infinite }
                }
            }
        }

        Column {
            anchors.verticalCenter: parent.verticalCenter

            Text { text: "10:09"; color: "white"; font { pixelSize: 88; weight: Font.Light } }
            Text { text: "Monday, 4 May"; color: "#ffe3d6"; font.pixelSize: 22 }
        }
    }

    Text {
        anchors { horizontalCenter: parent.horizontalCenter; bottom: parent.bottom; bottomMargin: 20 }
        text: "Clock " + root.version
        color: "#ffe3d6"
        font.pixelSize: 15
    }
}
