import QtQuick 2.15
// Only a signed update needs this module, so a package without it starts and then refuses each signed update.
import QtQml.WorkerScript 2.15

Item {
    id: root

    property var saved
    property string version
    property bool loaded: false

    signal failed()

    // The channel of the test has no https, and a package without TLS cannot open the channel of a real app.
    Component.onCompleted: {
        var request = new XMLHttpRequest();

        request.onreadystatechange = function () {
            if (request.readyState !== XMLHttpRequest.DONE) return;
            console.info("https: " + request.status);
            if (request.status === 200) root.loaded = true;
            else root.failed();
        };
        request.open("GET", "https://github.com/robots.txt");
        request.send();
    }

    WorkerScript {}

    Text { anchors.centerIn: parent; text: "Clock " + root.version }
}
