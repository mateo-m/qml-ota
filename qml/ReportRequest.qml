import QtQuick 2.15
import "release.js" as Release

// Tells a server of the app that a version opened or failed. The start of the app never waits for it.
Item {
    id: request

    property string address
    property string applicationId
    property var settings: null
    property bool settingsReady: false
    property string reportsProperty
    property var waiting: []

    onSettingsReadyChanged: {
        if (!settingsReady) return;

        var reports = request.waiting;

        request.waiting = [];
        reports.forEach(function (report) { request.send(report.version, report.outcome); });
    }

    function send(version, outcome) {
        if (request.address === "" || !Release.isVersion(version)) return;

        if (!Release.isChannel(request.address)) {
            console.warn("qml-ota: no report to an invalid address: " + request.address);
            return;
        }

        if (!request.settingsReady) {
            request.waiting = request.waiting.concat([{ version: version, outcome: outcome }]);
            return;
        }

        var day = new Date().toISOString().slice(0, 10);
        var sent = request.settings ? request.settings[request.reportsProperty] : undefined;

        if (typeof sent !== "string") {
            console.warn("qml-ota: no report, because the settings have no text property " + request.reportsProperty);
            return;
        }

        if (Release.hasReport(sent, day, version, outcome)) return;

        var xhr = new XMLHttpRequest();

        xhr.onreadystatechange = function () {
            if (xhr.readyState !== XMLHttpRequest.DONE || xhr.status !== 204) return;
            // Another report can have changed the record since this one started.
            request.settings[request.reportsProperty] = Release.addReport(request.settings[request.reportsProperty], day, version, outcome);
        };
        xhr.open("POST", request.address);
        xhr.setRequestHeader("Content-Type", "application/json");
        xhr.send(JSON.stringify({ id: request.applicationId, api: 1, version: version, outcome: outcome }));
    }
}
