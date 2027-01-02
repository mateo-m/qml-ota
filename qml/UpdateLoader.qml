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
    property string deviceProperty: "otaDevice"
    property string reports
    property string reportsProperty: "otaReports"

    // Keeps updates on the device. Without `waitForCheck`, a start opens the one on the device at once and checks after that.
    property bool keep: false
    property bool waitForCheck: true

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
        if (store.item && store.item.isBusy) return store.item.progress;

        var share = internal.phase === "downloading" && internal.component ? internal.component.progress : 0;

        return share > 0 && share < 1 ? share : -1;
    }

    // "idle", "checking", "downloading", "available", "current" or "failed". It only changes with `keep`.
    readonly property string updateStatus: {
        if (internal.search !== "done") return internal.search;

        return internal.newest.revision === (internal.isUpdate ? internal.offered.revision : "") ? "current" : "available";
    }
    // The version that the last check found. The next start opens it, and so does apply().
    readonly property string newestVersion: internal.newest ? internal.newest.version : ""

    // Names this device for a person who wants to give it another version. It is empty until showDeviceCode().
    readonly property string deviceCode: Release.isTestDevice(internal.device) ? Release.readCode(internal.device) : ""

    function start() {
        if (internal.phase !== "waiting") return;

        if (loader.channel === "") internal.openInstalled();
        else if (!Release.isVersion(loader.version)) {
            console.error("quilm: the version is not three numbers: " + loader.version);
            internal.openInstalled();
        } else if (!Release.isUnsigned(loader.publicKeys) && !Release.areKeys(loader.publicKeys)) {
            console.error("quilm: publicKeys is not a list of public keys that \"quilm key\" printed");
            internal.openInstalled();
        } else {
            internal.isSigned = !Release.isUnsigned(loader.publicKeys);
            store.active = loader.keep;
            internal.readStore();
            internal.phase = "checking";
            internal.begin();
        }
    }

    function check() {
        if (!store.item) console.warn("quilm: check() needs \"keep: true\" and a started loader");
        else if (internal.search !== "checking" && internal.search !== "downloading" && (internal.isRecordRead || (loader.settingsReady && internal.readRecord()))) internal.check();
    }

    // From now on, each check also asks the host for the version of this device.
    function showDeviceCode() {
        if (!loader.settingsReady) console.warn("quilm: showDeviceCode() needs settings that are ready");
        else if (!internal.hasDevice()) console.warn("quilm: no device code, because the settings have no text property " + loader.deviceProperty);
        else {
            internal.readDevice();
            if (loader.deviceCode === "") internal.saveDevice(internal.device + Release.SHOWN);
        }
    }

    // The app can call this from the version that goes away, and Qt deletes its context at once.
    function apply() { Qt.callLater(internal.apply); }

    onSettingsReadyChanged: {
        if (!settingsReady || internal.phase !== "checking") return;
        if (internal.isAnswered) internal.openNext();
        else if (!internal.isBegun) internal.begin();
    }

    QtObject {
        id: internal

        property string phase: "waiting"
        property bool isUpdate: false
        property bool isUpToDate: false
        property bool hasFailed: false
        property bool isBegun: false
        property bool isAnswered: false
        property int failures: 0
        property var offered: null
        // The updates that this start can still open, the best one first.
        property var candidates: []
        property var component: null
        property bool isSigned: false
        // The update comes from its folder or its signed file, and not from the device.
        property bool isFromHost: false
        // While the host can send an answer that stops the app.
        property bool isExposed: false
        property bool isRecordRead: false
        // The last start ended while its host could send an answer.
        property bool wasStopped: false
        property string record
        // The code of this device. It stays empty when the settings have no property for it, and then the device gets no rollout.
        property string device
        readonly property string kept: (internal.isSigned && (internal.isExposed || request.isOpen || (store.item !== null && store.item.isBusy)) ? Release.MARK : "") + internal.record

        // This start waited for the download that goes on.
        property bool isAwaited: false

        // The complete updates on the device that this launcher can open.
        property var stored: []
        // "idle", "checking", "downloading", "failed" or "done"
        property string search: "idle"
        // The update for apply() stays when the host does not answer the next check.
        property bool isOffered: false
        // What the next start opens. The installed version has an empty revision.
        property var newest: null
        // All that the last check found for this device. After the first one comes what to open when that one fails.
        property var wanted: null
        // Whether the host has nothing else for this device.
        property bool isComplete: false
        // The update that apply() opens, while the version before it is still on the screen.
        property var next: null

        onKeptChanged: internal.save(loader.failuresProperty, internal.kept)

        function save(property, text) {
            loader.settings[property] = text;
            // Settings of Qt writes after 500 ms, and an update or a hostile answer can stop the app before that.
            if (typeof loader.settings.sync !== "function") return;
            loader.settings.setValue(property, text);
            loader.settings.sync();
        }

        function waitAtMost(milliseconds) {
            limit.interval = milliseconds;
            limit.restart();
        }

        function readRecord() {
            var record = loader.settings ? loader.settings[loader.failuresProperty] : undefined;

            if (typeof record !== "string") {
                console.error("quilm: the settings have no text property " + loader.failuresProperty);
                return false;
            }

            internal.isRecordRead = true;
            internal.wasStopped = internal.isSigned && Release.removeMark(record) !== record;
            internal.record = Release.removeMark(record);
            if (internal.hasDevice()) internal.readDevice();

            return true;
        }

        function hasDevice() { return !!loader.settings && typeof loader.settings[loader.deviceProperty] === "string"; }

        function readDevice() {
            internal.device = loader.settings[loader.deviceProperty];
            if (Release.readCode(internal.device) === "") internal.saveDevice(Release.createCode());
        }

        function saveDevice(device) {
            internal.device = device;
            internal.save(loader.deviceProperty, device);
        }

        function readStore() {
            if (!store.item) return;

            internal.stored = store.item.read().filter(function (release) {
                var isKnown = internal.isSigned ? Array.prototype.indexOf.call(loader.publicKeys, release.key) !== -1 : release.key === "";

                if (isKnown && Release.isNewer(release, loader.version, loader.revision)) return true;
                store.item.forget(release.revision);

                return false;
            });
            internal.candidates = internal.candidates.filter(function (release) { return release.channel || internal.isStored(release); });
        }

        // The same files can come back under another version.
        function isSame(one, other) { return one.revision === other.revision && one.version === other.version; }

        function isIn(releases, release) { return releases.some(function (other) { return internal.isSame(other, release); }); }

        function isStored(release) { return internal.isIn(internal.stored, release); }

        function begin() {
            var opensFirst = store.item !== null && !loader.waitForCheck;

            // Settings that come later can have the code of the device.
            if (internal.isSigned || opensFirst || !loader.settings || internal.hasDevice()) {
                if (!loader.settingsReady) {
                    internal.waitAtMost(loader.settingsTimeout);
                    return;
                }

                limit.stop();

                if (!internal.readRecord()) {
                    internal.openInstalled();
                    return;
                }
            }

            internal.isBegun = true;

            if (internal.wasStopped) {
                console.warn("quilm: the last start ended during its check, so this start does not check for an update");
                internal.save(loader.failuresProperty, internal.record);
            }

            if (opensFirst || internal.wasStopped) {
                internal.candidates = internal.stored;
                internal.openNext();
            }

            if (internal.wasStopped) return;
            internal.isExposed = internal.isSigned && !opensFirst;
            internal.check();
        }

        function check() {
            internal.isOffered = loader.updateStatus === "available";
            if (store.item) internal.search = "checking";
            request.start();
        }

        function choose(releases, isComplete) {
            var isStarting = internal.phase === "checking";
            // The missing answer can be about an update that this device has, so the rest is only for a device without one.
            var isUseful = isComplete || (!internal.isUpdate && internal.stored.every(internal.isBroken));
            var wanted = Release.getNewer(isUseful && releases || [], loader.version, loader.revision);

            if (isComplete || wanted.length > 0) {
                internal.isComplete = isComplete;
                internal.isUpToDate = releases !== null && wanted.length === 0;
                internal.wanted = wanted;
                internal.newest = wanted.filter(function (release) { return !internal.isBroken(release); })[0] || wanted[0] || { version: loader.version, revision: "" };

                var place = internal.stored.map(function (other) { return other.revision; }).indexOf(internal.newest.revision);

                // The host went back, so what it offered after this release may not come back without a network.
                internal.stored.forEach(function (other, index) {
                    if (!isComplete || internal.isIn(wanted, other)) return;
                    if (wanted.length === 0 || index < place || Release.compareVersions(other.version, internal.newest.version) > 0) store.item.forget(other.revision);
                });
                internal.readStore();
            }

            if (isStarting) internal.chooseFirst(wanted, isComplete);
            else internal.search = wanted.length > 0 ? internal.searchNewest() : isComplete || internal.isOffered ? "done" : "failed";
        }

        function chooseFirst(wanted, isComplete) {
            internal.search = !store.item ? "idle" : isComplete && (wanted.length === 0 || internal.isStored(internal.newest)) ? "done" : "failed";
            internal.candidates = wanted.concat(internal.stored.filter(function (other) { return !internal.isIn(wanted, other); }));

            if (internal.candidates.length === 0) internal.openInstalled();
            else {
                internal.isAnswered = true;
                if (loader.settingsReady) internal.openNext();
                else internal.waitAtMost(loader.settingsTimeout);
            }
        }

        function isBroken(release) { return Release.countFailures(internal.record, release.revision) >= Release.MOST_FAILURES; }

        // The app is on the screen during this search.
        function searchNewest() {
            if (internal.isBroken(internal.newest)) return "failed";
            if (internal.isStored(internal.newest) || (internal.isUpdate && internal.isSame(internal.offered, internal.newest))) return "done";
            internal.isAwaited = false;
            internal.search = "downloading";
            // A device that cannot save an update answers before the end of this call.
            store.item.download(internal.newest, loader.publicKeys, internal.nameEntry());

            return internal.search;
        }

        function openNext() {
            internal.leaveUpdate();

            if (internal.candidates.length === 0 || !(internal.isRecordRead || internal.readRecord())) {
                internal.loadInstalled();
                return;
            }

            var next = internal.candidates[0];

            internal.candidates = internal.candidates.slice(1);
            internal.failures = Release.countFailures(internal.record, next.revision);

            if (internal.isBroken(next)) {
                internal.setFailed(next);
                internal.openNext();
                report.send(next.version, "failed");
                return;
            }

            internal.offered = next;
            internal.hasFailed = false;
            internal.isUpdate = true;
            internal.isFromHost = !store.item;
            internal.isExposed = internal.isSigned && internal.isFromHost;

            if (internal.isStored(next)) {
                internal.waitAtMost(loader.startTimeout);
                internal.phase = "starting";
                store.item.link(next.revision, internal.nameEntry());
            } else {
                internal.waitAtMost(loader.downloadTimeout);
                internal.phase = "downloading";
                if (internal.isFromHost) internal.openFromHost();
                else {
                    internal.search = "downloading";
                    internal.isAwaited = true;
                    store.item.download(next, loader.publicKeys, internal.nameEntry());
                }
            }
        }

        function openFromHost() {
            internal.isExposed = internal.isSigned;
            internal.isFromHost = true;
            if (!internal.isSigned) internal.run(internal.offered.channel + internal.offered.revision + "/" + internal.nameEntry());
        }

        function nameEntry() { return String(loader.entry).split("/").pop(); }

        function openChecked(address) {
            if (address !== "") internal.run(address);
            // The check is still in its own signal here, and Qt deletes its context at once.
            else Qt.callLater(internal.fail);
        }

        function run(address) {
            // A version that stops the app cannot report it, so the start counts as a failure until the version reports that it is ready.
            internal.keepFailure();
            internal.isExposed = false;
            internal.load(address);
        }

        function keepFailure() { internal.setFailures(internal.offered.revision, internal.failures + 1); }

        function setFailures(revision, failures) {
            // Without the whole answer of the host, each revision in the record can still be the newest one.
            var known = internal.isComplete ? internal.stored.concat(internal.wanted).map(function (release) { return release.revision; }) : Release.getRevisions(internal.record);

            internal.record = Release.setFailures(internal.record, revision, failures, known);
        }

        function setFailed(release) {
            if (!store.item || !internal.newest || internal.newest.revision !== release.revision || internal.search === "downloading") return;

            var next = internal.wanted.slice(internal.wanted.indexOf(internal.newest) + 1).filter(function (other) { return !internal.isBroken(other); })[0];

            if (next) internal.newest = next;
            // This start still opens a candidate, and it downloads that one itself.
            internal.search = !next ? "failed" : internal.isIn(internal.candidates, next) ? "done" : internal.searchNewest();
        }

        // A channel that is too slow for one version is too slow for the next one. With `keep`, the slow download goes on, and another one would end it.
        function canOpenAfterLimit(release) {
            return internal.isStored(release) || (internal.isFromHost && release.channel !== internal.offered.channel);
        }

        function fail() {
            if (!internal.isUpdate) return;
            // apply() lists the running update as the one to go back to.
            if (internal.phase === "ready") internal.candidates = internal.candidates.filter(function (release) { return release.revision !== internal.offered.revision; });
            internal.openNext();
        }

        function leaveUpdate() {
            slot.setSource("");
            internal.component = null;
            internal.next = null;
            if (!internal.isUpdate) return;
            if (internal.isExposed) internal.keepFailure();
            internal.isExposed = false;
            internal.isFromHost = false;
            internal.isUpdate = false;
            internal.setFailed(internal.offered);
            // A slow download goes on, so this update did not fail yet.
            if (internal.phase !== "downloading" || internal.search !== "downloading") report.send(internal.offered.version, "failed");
        }

        function openInstalled() {
            if (internal.phase === "installed" || internal.phase === "error" || (internal.phase === "ready" && !internal.isUpdate)) return;
            internal.leaveUpdate();
            internal.loadInstalled();
        }

        function loadInstalled() {
            internal.isExposed = false;
            internal.phase = "installed";
            internal.load(loader.entry);
        }

        function load(address) {
            if (String(address) === "") {
                console.error("quilm: the loader has no entry");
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
                if (internal.next) internal.stay();
                else if (internal.isUpdate) internal.fail();
                else internal.phase = "error";
                return;
            }

            if (internal.next) {
                internal.offered = internal.next;
                internal.next = null;
                internal.failures = Release.countFailures(internal.record, internal.offered.revision) - 1;
                internal.hasFailed = false;
                internal.isUpdate = true;
            }

            if (internal.isUpdate) {
                internal.waitAtMost(loader.startTimeout);
                internal.phase = "starting";
            }

            if (store.item && internal.isUpdate) store.item.useLinked(internal.offered.revision);
            // Before Qt 6.4, Connections misses the signals of a new item that gets the memory address of the item before it. An empty Loader between the two prevents that.
            slot.setSource("");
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

            if (internal.isUpdate) {
                internal.setFailures(internal.offered.revision, 0);
                if (internal.isStored(internal.offered)) store.item.setOpened(internal.offered.revision);
            }

            report.send(internal.isUpdate ? internal.offered.version : loader.version, "opened");
        }

        function apply() {
            if (loader.updateStatus !== "available" || internal.phase !== "ready" || internal.next) return;

            if (internal.newest.revision === "") {
                // Nothing failed here, so the version that goes away sends no report.
                internal.isUpdate = false;
                internal.phase = "starting";
                internal.openInstalled();
                return;
            }

            internal.candidates = internal.stored.filter(function (release) { return release.revision !== internal.newest.revision; });

            if (!internal.isStored(internal.newest)) {
                internal.candidates = [internal.newest].concat(internal.candidates);
                internal.isUpdate = false;
                internal.openNext();
                return;
            }

            internal.next = internal.newest;
            store.item.link(internal.next.revision, internal.nameEntry());
        }

        // The next version cannot open, and the version before it is still on the screen.
        function stay() {
            internal.setFailed(internal.next);
            report.send(internal.next.version, "failed");
            internal.next = null;
        }

        function openLinked(address) {
            if (internal.next) internal.setFailures(internal.next.revision, Release.countFailures(internal.record, internal.next.revision) + 1);
            else if (internal.isUpdate && internal.phase === "starting") internal.keepFailure();
            else return;
            internal.load(address);
        }

        function closeUnlinked() {
            store.item.forget((internal.next || internal.offered).revision);
            internal.readStore();
            if (internal.next) internal.stay();
            else Qt.callLater(internal.fail);
        }
    }

    Loader {
        id: store

        active: false
        source: "kept/KeptUpdates.qml"
        onStatusChanged: if (status === Loader.Error) console.warn("quilm: this device cannot keep updates, so each start downloads the update")
        onLoaded: {
            item.applicationId = loader.applicationId;
            item.channel = loader.channel;
            item.timeout = Qt.binding(function () { return loader.downloadTimeout; });
            item.opening = Qt.binding(function () { return internal.next ? internal.next.revision : internal.isUpdate ? internal.offered.revision : ""; });
        }
    }

    Connections {
        target: store.item

        function onSaved() {
            internal.readStore();
            internal.search = "done";
            if (internal.phase !== "downloading") return;
            internal.waitAtMost(loader.startTimeout);
            internal.phase = "starting";
            store.item.link(internal.offered.revision, internal.nameEntry());
        }
        function onAbsent() {
            // This start or apply() can still open the update in the old way, without a copy on the device.
            internal.search = "done";
            if (internal.phase === "downloading") internal.openFromHost();
        }
        function onRefused() {
            internal.search = "failed";
            // Without a count, each start would wait for the same download again.
            if (internal.isAwaited) internal.setFailures(internal.newest.revision, Release.countFailures(internal.record, internal.newest.revision) + 1);
            if (internal.phase === "downloading") internal.fail();
            else internal.setFailed(internal.newest);
        }
        function onLinked(address) { internal.openLinked(address); }
        function onUnlinked() { internal.closeUnlinked(); }
    }

    ReleaseRequest {
        id: request

        channel: loader.channel
        applicationId: loader.applicationId
        device: internal.device
        timeout: loader.checkTimeout
        onAnswered: function (releases, isComplete) { internal.choose(releases, isComplete); }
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

        onTriggered: {
            if (internal.phase === "downloading") internal.candidates = internal.candidates.filter(internal.canOpenAfterLimit);
            if (internal.isUpdate) internal.fail();
            else internal.openInstalled();
        }
    }

    Loader {
        id: signed

        active: internal.isSigned && internal.isFromHost && internal.phase === "downloading"
        source: "signed/SignedUpdate.qml"
        onLoaded: item.start({
            address: internal.offered.channel + internal.offered.revision + ".signed.json",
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
            if (internal.isUpdate) Qt.callLater(internal.fail);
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
            Qt.callLater(internal.fail);
        }
    }
}
