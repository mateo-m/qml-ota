import QtQuick 2.15
import "lib/words.js" as Words
import "parts" 1.0

FocusScope {
    id: root

    property var saved
    property string version
    property string origin
    property bool loaded: false
    property url picture: { return "two.png" }
    property var findUrl: Qt.resolvedUrl
    property string steps

    signal failed()
    signal open(url address)

    function getWidths() {
        return {
            block: block.sourceSize.width,
            blockOfProperty: blockOfProperty.sourceSize.width,
            binding: bound.sourceSize.width,
            defaultProperty: ofDefault.sourceSize.width,
            index: indexed.sourceSize.width,
            query: withQuery.sourceSize.width,
            argument: argument.sourceSize.width,
            nextLine: nextLine.sourceSize.width,
            takenFunction: taken.sourceSize.width,
            textOfAPart: part.sourceSize.width
        };
    }

    function getResults() {
        return {
            version: old.name,
            text: texts.icon,
            steps: root.steps,
            localName: root.readWord({ word: "local" }) + " " + Words.word,
            afterBracket: root.countMatches("a  b"),
            afterBrace: root.countMatches("a b")
        };
    }

    function readWord(Words) { return Words.word; }

    function countMatches(text) {
        var count = 0;

        if (text) /a  b/.test(text) && count++;
        if (text) { count += 10; }
        /a  b/.test(text) && count++;

        return count;
    }

    function add(before, step) { root.steps += step; }

    onOpen: byBlock.source = address

    Component.onCompleted: {
        bound.source = Qt.binding(function () { return root.loaded ? "two.png" : "one.png"; });
        indexed["source"] = "one.png";
        taken.source = root.findUrl("one.png");
        root.add(argument.source = "one.png", "argument ");
        nextLine.source = "two.png"
        !root.loaded && root.add("", "next line");
        root.loaded = true;
    }

    // Another file of this app has an address in a property with this name.
    QtObject {
        id: texts

        property string icon: "star"
    }

    QtObject {
        id: addresses

        property url icon: "two.png"
    }

    Item {
        id: holder

        default property url address: "one.png"
    }

    Image { id: block; source: { if (root.loaded) return "two.png"; return "one.png"; } }
    Image { id: blockOfProperty; source: root.picture }
    Image { id: bound }
    Image { id: ofDefault; source: holder.address }
    Image { id: indexed }
    Image { id: withQuery; source: "two.png?size=2#a" }
    Image { id: argument }
    Image { id: nextLine }
    Image { id: taken }

    Loader { id: byBlock }

    property alias page: byBlock
    // This comment ends with a dot, as a path of names can.
    Page { id: old }
    Picture { id: part; icon: "one.png" }
}
