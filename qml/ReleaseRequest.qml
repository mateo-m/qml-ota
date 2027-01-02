import QtQuick 2.15
import "release.js" as Release

Item {
    id: request

    property string channel
    property string applicationId
    property int timeout
    property var pending: null
    // Also after the time limit, because the host can still answer.
    property bool isOpen: false

    // Each start() gives one answer. The release is null when the channel has no valid one. `isOff` is true when the host says that there is none.
    signal answered(var release, bool isOff)

    function start() {
        if (!Release.isChannel(request.channel)) {
            request.finish(null, false);
            return;
        }

        var xhr = new XMLHttpRequest();

        request.pending = xhr;
        xhr.onreadystatechange = function () {
            request.isOpen = xhr.readyState !== XMLHttpRequest.DONE;
            if (request.pending !== xhr) Qt.callLater(Release.stopAnswer, xhr);
            if (xhr.readyState !== XMLHttpRequest.DONE || request.pending !== xhr) return;
            request.finish(xhr.status === 200 ? Release.parse(xhr.responseText, request.applicationId) : null, xhr.status === 404 || xhr.status === 410);
        };
        limit.restart();
        xhr.open("GET", request.channel + "current.json?check=" + Date.now());
        xhr.send();
    }

    function finish(release, isOff) {
        var xhr = request.pending;

        request.pending = null;
        // A silent request goes on without a reader.
        if (xhr) Release.stopAnswer(xhr);
        limit.stop();
        if (!release) console.warn("quilm: no valid release at " + (request.channel || "an empty address"));
        request.answered(release, isOff);
    }

    // A refused connection and a silent server give no event in Qt 5.15.
    Timer {
        id: limit

        interval: request.timeout
        onTriggered: request.finish(null, false)
    }
}
