import QtQuick 2.15
import ".."
import "../lib/late.js" as Late

Item {
    property string label
    readonly property string text: title.text

    Title { id: title; text: Late.decorate(label || "page") }
}
