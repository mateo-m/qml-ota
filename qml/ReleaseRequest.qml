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
    property bool isOff: false

    // Each start() gives one answer, with the releases for this device, the best one first. They are null when the channel has no valid one. `isOff` is true when the host says that there is none.
    signal answered(var releases, bool isOff)

    function start() {
        request.releases = null;
        request.isOff = false;

        if (!Release.isChannel(request.channel)) {
            request.finish();
            return;
        }

        limit.restart();
        request.get(request.channel + "current.json", function (status, text) {
            request.releases = request.read(request.channel, status, text);
            request.isOff = status === 404 || status === 410;
            if (Release.isTestDevice(request.device)) request.askForDevice();
            else request.finish();
        });
    }

    function askForDevice() {
        request.get(request.channel + "devices.json", function (status, text) {
            var found = status === 200 ? Release.parseDevice(text, request.applicationId, Release.readCode(request.device)) : null;

            if (found && found.channel) {
                // The other channel has no say about test devices, so two channels cannot send a device round in a circle.
                request.get(found.channel + "current.json", function (status, text) { request.assign(request.read(found.channel, status, text) || []); });
            } else request.assign(found ? [request.locate(found, request.channel)] : []);
        });
    }

    function assign(releases) {
        if (releases.length > 0) request.releases = Release.addFirst(releases, request.releases || []);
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
        request.answered(request.releases, request.releases === null && request.isOff);
    }

    // A refused connection and a silent server give no event in Qt 5.15.
    Timer {
        id: limit

        interval: request.timeout
        onTriggered: request.finish()
    }
}
