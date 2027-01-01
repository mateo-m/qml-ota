import QtQuick 2.15
import "release.js" as Release

// No update can replace an installed copy of this file. A time limit thus runs before each step of an update that can fail, and it opens the installed version.
FocusScope {
    id: loader

    property string applicationId
    property string channel
    property string version
    property string revision
    property url entry
    property var publicKeys: []

    property var settings: null
    property bool settingsReady: false
    property string failuresProperty: "otaFailures"
    property string reports
    property string reportsProperty: "otaReports"

    property var installedProperties: ({})
    property var updateProperties: ({})
    property bool asynchronous: true

    property int checkTimeout: 3200
    property int settingsTimeout: 3000
    property int downloadTimeout: 30000
    property int startTimeout: 20000

    // "waiting", "checking", "downloading", "starting", "installed", "ready" or "error"
    readonly property string phase: internal.phase
    readonly property bool ready: internal.phase === "ready"
    readonly property bool isUpdate: internal.isUpdate
    readonly property bool isUpToDate: internal.isUpToDate
    readonly property var item: slot.item
    readonly property real progress: {
        var share = internal.phase === "downloading" && internal.component ? internal.component.progress : 0;

        return share > 0 && share < 1 ? share : -1;
    }

    function start() {
        if (internal.phase !== "waiting") return;

        if (loader.channel === "") internal.openInstalled();
        else if (!Release.isVersion(loader.version)) {
            console.error("qml-ota: the version is not three numbers: " + loader.version);
            internal.openInstalled();
        } else if (!Release.isUnsigned(loader.publicKeys) && !Release.areKeys(loader.publicKeys)) {
            console.error("qml-ota: publicKeys is not a list of public keys that \"qml-ota key\" printed");
            internal.openInstalled();
        } else {
            internal.phase = "checking";
            internal.isSigned = !Release.isUnsigned(loader.publicKeys);
            if (!internal.isSigned) request.start();
            else if (loader.settingsReady) internal.check();
            else internal.waitAtMost(loader.settingsTimeout);
        }
    }

    onSettingsReadyChanged: {
        if (!settingsReady || internal.phase !== "checking") return;
        if (internal.offered) internal.openUpdate();
        else if (internal.isSigned && !internal.isExposed) internal.check();
    }

    QtObject {
        id: internal

        property string phase: "waiting"
        property bool isUpdate: false
        property bool isUpToDate: false
        property bool hasFailed: false
        property int failures: 0
        property var offered: null
        property var component: null
        property bool isSigned: false
        // While the host can send an answer that stops the app.
        property bool isExposed: false
        property string record
        readonly property string kept: (internal.isSigned && (internal.isExposed || request.isOpen) ? Release.MARK : "") + internal.record

        onKeptChanged: internal.save(internal.kept)

        function save(record) {
            loader.settings[loader.failuresProperty] = record;
            // Settings of Qt writes after 500 ms, and a hostile answer can stop the app before that.
            if (!internal.isSigned || typeof loader.settings.sync !== "function") return;
            loader.settings.setValue(loader.failuresProperty, record);
            loader.settings.sync();
        }

        function waitAtMost(milliseconds) {
            limit.interval = milliseconds;
            limit.restart();
        }

        function readRecord() {
            var record = loader.settings ? loader.settings[loader.failuresProperty] : undefined;

            if (typeof record !== "string") {
                console.error("qml-ota: the settings have no text property " + loader.failuresProperty);
                internal.openInstalled();
                return null;
            }

            return record;
        }

        function check() {
            var record = internal.readRecord();

            limit.stop();
            if (record === null) return;
            internal.record = Release.removeMark(record);

            if (internal.record !== record) {
                console.warn("qml-ota: the last start ended during its check, so this start does not check for an update");
                internal.save(internal.record);
                internal.openInstalled();
                return;
            }

            internal.isExposed = true;
            request.start();
        }

        function choose(release) {
            if (!release) internal.openInstalled();
            else if (!Release.isNewer(release, loader.version, loader.revision)) {
                internal.isUpToDate = true;
                internal.openInstalled();
            } else {
                internal.offered = release;
                if (loader.settingsReady) internal.openUpdate();
                else internal.waitAtMost(loader.settingsTimeout);
            }
        }

        function openUpdate() {
            if (!internal.isSigned) {
                var record = internal.readRecord();

                if (record === null) return;
                internal.record = record;
            }

            internal.failures = Release.countFailures(internal.record, internal.offered.revision);

            if (internal.failures >= Release.MOST_FAILURES) {
                internal.openInstalled();
                report.send(internal.offered.version, "failed");
                return;
            }

            internal.waitAtMost(loader.downloadTimeout);
            internal.isUpdate = true;
            internal.phase = "downloading";
            if (!internal.isSigned) internal.run(loader.channel + internal.offered.revision + "/" + internal.nameEntry());
        }

        function nameEntry() { return String(loader.entry).split("/").pop(); }

        function openChecked(address) {
            if (address !== "") internal.run(address);
            // The check is still in its own signal here, and Qt deletes its context at once.
            else Qt.callLater(internal.openInstalled);
        }

        function run(address) {
            // A version that stops the app cannot report it, so the start counts as a failure until the version reports that it is ready.
            internal.keepFailure();
            internal.isExposed = false;
            internal.load(address);
        }

        function keepFailure() { internal.record = internal.offered.revision + " " + (internal.failures + 1); }

        function openInstalled() {
            if (internal.phase === "installed" || internal.phase === "error" || (internal.phase === "ready" && !internal.isUpdate)) return;

            var hadUpdate = internal.isUpdate;

            slot.setSource("");
            if (internal.isUpdate && internal.isExposed) internal.keepFailure();
            internal.isExposed = false;
            internal.isUpdate = false;
            internal.phase = "installed";
            internal.load(loader.entry);
            if (hadUpdate) report.send(internal.offered.version, "failed");
        }

        function load(address) {
            if (String(address) === "") {
                console.error("qml-ota: the loader has no entry");
                internal.phase = "error";
                return;
            }

            internal.component = Qt.createComponent(address, Component.Asynchronous, loader);
            internal.create();
        }

        function create() {
            if (internal.component.status === Component.Loading) return;

            if (internal.component.status !== Component.Ready) {
                console.error(internal.component.errorString());
                if (internal.isUpdate) internal.openInstalled();
                else internal.phase = "error";
                return;
            }

            if (internal.isUpdate) {
                internal.waitAtMost(loader.startTimeout);
                internal.phase = "starting";
            }

            // Qt keeps the files of the component, so the Loader reads none of them again. It can stop a creation that takes too long, and createObject() cannot.
            slot.setSource(internal.component.url, Object.assign({}, internal.isUpdate ? loader.updateProperties : loader.installedProperties, {
                saved: loader.settings,
                version: internal.isUpdate ? internal.offered.version : loader.version
            }));
        }

        function accept() {
            if (internal.phase !== "starting" && internal.phase !== "installed") return;
            if (internal.hasFailed && internal.isUpdate) return;
            if (!slot.item || slot.item.loaded !== true) return;
            limit.stop();
            internal.phase = "ready";
            slot.forceActiveFocus();
            if (internal.isUpdate) internal.record = "";
            report.send(internal.isUpdate ? internal.offered.version : loader.version, "opened");
        }
    }

    ReleaseRequest {
        id: request

        channel: loader.channel
        applicationId: loader.applicationId
        timeout: loader.checkTimeout
        onAnswered: function (release) { internal.choose(release); }
    }

    ReportRequest {
        id: report

        address: loader.reports
        applicationId: loader.applicationId
        settings: loader.settings
        settingsReady: loader.settingsReady
        reportsProperty: loader.reportsProperty
    }

    Timer {
        id: limit

        onTriggered: internal.openInstalled()
    }

    Loader {
        id: signed

        active: internal.isSigned && internal.phase === "downloading"
        source: "signed/SignedUpdate.qml"
        onLoaded: item.start({
            address: loader.channel + internal.offered.revision + ".signed.json",
            id: loader.applicationId,
            version: internal.offered.version,
            revision: internal.offered.revision,
            keys: Array.prototype.slice.call(loader.publicKeys),
            entry: internal.nameEntry()
        })
    }

    Connections {
        target: signed.item

        function onChecked(address) { internal.openChecked(address); }
    }

    Connections {
        target: internal.component

        function onStatusChanged() { internal.create(); }
    }

    Loader {
        id: slot

        anchors.fill: parent
        asynchronous: loader.asynchronous
        focus: true
        onLoaded: internal.accept()
        onStatusChanged: {
            if (status !== Loader.Error) return;
            if (internal.isUpdate) Qt.callLater(internal.openInstalled);
            else internal.phase = "error";
        }
    }

    Connections {
        target: slot.item
        ignoreUnknownSignals: true

        function onLoadedChanged() { internal.accept(); }
        // The update is still in its own signal here, and Qt deletes its context at once.
        function onFailed() {
            if (!internal.isUpdate) return;
            internal.hasFailed = true;
            internal.keepFailure();
            Qt.callLater(internal.openInstalled);
        }
    }
}
