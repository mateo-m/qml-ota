import QtQuick 2.15
import "parts"
import "theme" as Theme
import "lib/words.js" as Words
import "lib/plain.js" as Plain
import "lib/clock.mjs" as Clock

FocusScope {
    id: root

    property var saved
    property string version
    property string origin
    property bool loaded: false
    readonly property string title: title.text
    // The module has the priority over the Text.qml of this folder, and a qualified name has neither problem.
    readonly property string text: text.objectName || "Text of Qt Quick"
    readonly property color color: Theme.Colors.back
    readonly property string words: Words.greet("signed") + " / " + Words.count() + " / " + Plain.read() + " / " + Clock.format(9, 5)
    readonly property int shared: Store.opened
    readonly property alias icon: icon
    readonly property alias badge: badge
    readonly property alias named: named
    readonly property alias page: page
    readonly property alias late: late
    property alias pageAddress: page.source
    readonly property alias list: list
    property var made: null
    property string city

    signal failed()

    function openPage(name) { root.pageAddress = "pages/" + name + ".qml"; }

    function openWholePage(name) { page.source = Qt.resolvedUrl("pages/" + name + ".qml"); }

    function isOpen(name) { return page.source == Qt.resolvedUrl("pages/" + name + ".qml"); }

    function openLate() { late.setSource("pages/Late.qml", { label: "late" }); }

    function make() {
        var part = Qt.createComponent("pages/" + "Late.qml");

        if (part.status === Component.Ready) root.made = part.createObject(root, { label: "made" });
        else part.statusChanged.connect(function () { if (part.status === Component.Ready) root.made = part.createObject(root, { label: "made" }); });
    }

    function readCity() {
        var request = new XMLHttpRequest();

        request.onreadystatechange = function () {
            if (request.readyState === XMLHttpRequest.DONE) root.city = JSON.parse(request.responseText).city;
        };
        request.open("GET", Qt.resolvedUrl("data/cities.json"));
        request.send();
    }

    Component.onCompleted: {
        readCity();
        loaded = true;
    }

    Title { id: title; text: "Signed " + root.version }

    Text { id: text }

    Image { id: icon; source: "parts/icons/dot.png" }

    Badge { id: badge; picture: "parts/icons/dot.png" }

    Badge { id: named; name: "dot" }

    Loader { id: page }

    Loader { id: late }

    Repeater {
        id: list

        model: ListModel {
            ListElement { source: "parts/icons/dot.png" }
            ListElement { source: "parts/icons/none.png" }
        }

        Image { source: model.source }
    }
}
