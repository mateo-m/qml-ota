import QtQuick 2.15
import "release.js" as Release

Item {
    id: check

    property string applicationId
    property string channel
    property string version
    property string revision
    // With the settings of the loader, the check also finds a version that only a part of the devices gets.
    property var settings: null
    property string deviceProperty: "otaDevice"
    property int timeout: 9000

    // "idle", "checking", "available", "current" or "failed"
    readonly property string status: internal.status
    readonly property string newestVersion: internal.newestVersion

    function start() {
        if (internal.status === "checking") return;
        internal.status = "checking";
        request.device = check.settings ? check.settings[check.deviceProperty] : "";
        request.start();
    }

    QtObject {
        id: internal

        property string status: "idle"
        property string newestVersion
    }

    ReleaseRequest {
        id: request

        channel: check.channel
        applicationId: check.applicationId
        timeout: check.timeout
        onAnswered: function (releases) {
            var release = releases && releases[0];
            var isAvailable = !!release && Release.isNewer(release, check.version, check.revision);

            internal.newestVersion = isAvailable ? release.version : "";
            internal.status = isAvailable ? "available" : releases ? "current" : "failed";
        }
    }
}
