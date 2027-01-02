import QtQuick 2.15
import "release.js" as Release

Item {
    id: request

    property string channel
    property string applicationId
    // What the settings keep about this device. Nothing of it goes to a host.
    property var device: ""
    property int timeout
    property var pending: null
    // Also after the time limit, because the host can still answer.
    property bool isOpen: false
    // What the answers said until now.
    property var releases: null
    property bool isComplete: false

    // Each start() gives one answer, with the releases for this device, the best one first. They are null when the channel has no valid one. `isComplete` is false when an answer is missing that could change them, so null with a complete answer means that updates are off.
    signal answered(var releases, bool isComplete)

    function start() {
        request.releases = null;
        request.isComplete = false;

        if (!Release.isChannel(request.channel)) {
            request.finish();
            return;
        }

        limit.restart();
        request.get(request.channel + "current.json", function (status, text) {
            var releases = request.read(request.channel, status, text);
            var isKnown = request.isAnswer(releases, status);

            request.releases = releases;
            if (Release.isTestDevice(request.device)) request.askForDevice(isKnown);
            else request.end(isKnown);
        });
    }

    function askForDevice(isKnown) {
        request.get(request.channel + "devices.json", function (status, text) {
            var found = status === 200 ? Release.parseDevice(text, request.applicationId, Release.readCode(request.device)) : null;

            if (found && found.channel) {
                // The other channel has no say about test devices, so two channels cannot send a device round in a circle.
                request.get(found.channel + "current.json", function (status, text) {
                    var releases = request.read(found.channel, status, text);

                    request.assign(releases || []);
                    request.end(isKnown && request.isAnswer(releases, status));
                });
                return;
            }

            if (found) request.assign([request.locate(found, request.channel)]);
            // Most channels have no such file, and some hosts answer with 403 or with a page then.
            request.end(isKnown && status !== 0 && status !== 429 && status < 500);
        });
    }

    function assign(releases) {
        if (releases.length > 0) request.releases = Release.addFirst(releases, request.releases || []);
    }

    function isAnswer(releases, status) { return releases !== null || status === 404 || status === 410; }

    function end(isComplete) {
        request.isComplete = isComplete;
        request.finish();
    }

    function locate(release, channel) { return { version: release.version, revision: release.revision, channel: channel }; }

    function read(channel, status, text) {
        var releases = status === 200 ? Release.parse(text, request.applicationId, Release.readCode(request.device)) : null;

        return releases && releases.map(function (release) { return request.locate(release, channel); });
    }

    function get(address, onanswer) {
        var xhr = new XMLHttpRequest();

        request.pending = xhr;
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== XMLHttpRequest.DONE) {
                request.isOpen = true;
                if (request.pending !== xhr) Qt.callLater(Release.stopAnswer, xhr);
            } else if (request.pending === xhr) onanswer(xhr.status, xhr.responseText);
            else if (request.pending === null) request.isOpen = false;
        };
        xhr.open("GET", address + "?check=" + Date.now());
        xhr.send();
    }

    function finish() {
        var xhr = request.pending;

        request.pending = null;
        if (xhr && xhr.readyState === XMLHttpRequest.DONE) request.isOpen = false;
        // A silent request goes on without a reader.
        else if (xhr) Release.stopAnswer(xhr);
        limit.stop();
        if (!request.releases) console.warn("quilm: no valid release at " + (request.channel || "an empty address"));
        request.answered(request.releases, request.isComplete);
    }

    // A refused connection and a silent server give no event in Qt 5.15.
    Timer {
        id: limit

        interval: request.timeout
        onTriggered: request.finish()
    }
}
