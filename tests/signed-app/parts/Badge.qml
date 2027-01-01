import QtQuick 2.15
import "../lib/words.js" as Words

Item {
    id: badge

    property url picture
    property string name
    readonly property alias status: image.status
    readonly property int counted: Words.count()

    Mark {}

    Image { id: image; source: badge.name ? Qt.resolvedUrl("icons/" + badge.name + ".png") : badge.picture }
}
