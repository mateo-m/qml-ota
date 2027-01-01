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

    // Each start() gives one answer. It is null when the channel has no valid release.
    signal answered(var release)

    function start() {
        if (!Release.isChannel(request.channel)) {
            request.finish(null);
            return;
        }

        var xhr = new XMLHttpRequest();

        request.pending = xhr;
        xhr.onreadystatechange = function () {
            request.isOpen = xhr.readyState !== XMLHttpRequest.DONE;
            // In Qt 5.15, abort() in the event of the headers stops the app.
            if (request.pending !== xhr) Qt.callLater(request.stop, xhr);
            if (xhr.readyState !== XMLHttpRequest.DONE || request.pending !== xhr) return;
            request.finish(xhr.status === 200 ? Release.parse(xhr.responseText, request.applicationId) : null);
        };
        limit.restart();
        xhr.open("GET", request.channel + "current.json?check=" + Date.now());
        xhr.send();
    }

    // A silent request goes on without a reader. In Qt 5.15, abort() while the HTTP/2 connection opens blocks every later request to that host.
    function stop(xhr) {
        if (xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED || xhr.readyState === XMLHttpRequest.LOADING) xhr.abort();
    }

    function finish(release) {
        var xhr = request.pending;

        request.pending = null;
        if (xhr) request.stop(xhr);
        limit.stop();
        if (!release) console.warn("qml-ota: no valid release at " + (request.channel || "an empty address"));
        request.answered(release);
    }

    // A refused connection and a silent server give no event in Qt 5.15.
    Timer {
        id: limit

        interval: request.timeout
        onTriggered: request.finish(null)
    }
}
