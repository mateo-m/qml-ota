import QtQuick 2.15
import QtQuick.LocalStorage 2.15
import QtTest 1.15
import "../installed/app/ota/release.js" as Release
import "server.js" as Server

// What the suites for rollouts and test devices share.
TestCase {
    id: tests

    // Each suite has its own, because all apps of this computer share one folder for databases.
    property string applicationId
    readonly property string fails: "&root=" + encodeURIComponent("Timer { interval: 20; running: true; onTriggered: root.failed() }")
    readonly property string none: "0000000000000000"

    property var app: null
    property var device: null
    property string channel

    Component {
        id: settings

        QtObject {
            property string otaFailures
            property string otaDevice
        }
    }

    function ask(action, channel) {
        var request = new XMLHttpRequest();

        request.open("GET", Server.address + "/" + (channel || tests.channel) + "/" + action);
        request.send();
        tryCompare(request, "readyState", XMLHttpRequest.DONE, 20000);
        compare(request.status, 200);

        return request.responseText;
    }

    function publish(version, options, channel) {
        return { version: version, revision: ask("publish?id=" + tests.applicationId + "&version=" + version + (options || ""), channel) };
    }

    function write(path, file, channel) {
        ask("write?path=" + path + "&text=" + encodeURIComponent(typeof file === "string" ? file : JSON.stringify(Object.assign({ id: tests.applicationId, api: 1 }, file))), channel);
    }

    function offer(stable, rollout, share) {
        write("current.json", Object.assign({}, stable, rollout ? { rollout: Object.assign({ share: share }, rollout) } : {}));
    }

    function assign(device) {
        var devices = {};

        devices[Release.readCode(tests.device.otaDevice)] = device;
        write("devices.json", { devices: devices });
    }

    // A device whose group for this revision is below the share, or not.
    function createDevice(rollout, share, isChosen) {
        var code = Release.createCode();

        while ((Release.getGroup(code, rollout.revision) < share) !== isChosen) code = Release.createCode();

        tests.device = createTemporaryObject(settings, tests, { otaDevice: code });
    }

    function readRequests(channel) { return JSON.parse(ask("requests", channel)); }

    function open(row, properties) {
        if (tests.app) close();

        var part = Qt.createComponent("../installed/app/plain.qml");

        tryVerify(function () { return part.status !== Component.Loading; });
        tests.app = part.createObject(null);

        var loader = tests.app.loader;
        var given = Object.assign({ applicationId: tests.applicationId, channel: Server.address + "/" + tests.channel + "/", settings: tests.device }, row.loader, properties);

        for (var name in given) loader[name] = given[name];
        loader.start();

        return loader;
    }

    // With `waitForCheck: false`, the version of the check comes with apply().
    function expectVersion(loader, version) {
        tryCompare(loader, "ready", true);

        if (!loader.waitForCheck) {
            tryVerify(function () { return ["available", "current", "failed"].indexOf(loader.updateStatus) !== -1; });
            if (loader.updateStatus === "available") loader.apply();
        }

        tryVerify(function () { return loader.ready && loader.item && loader.item.version === version; }, 5000, "expected " + version + " and not " + (loader.item ? loader.item.version : "nothing"));
        compare(loader.isUpdate, version !== "1.0.0");
    }

    function close() {
        tests.app.destroy();
        tests.app = null;
        wait(0);
    }

    function init() {
        tests.channel = "live-" + Date.now() + "-" + Math.round(Math.random() * 1000000);
        tests.device = createTemporaryObject(settings, tests);
        clear();
    }

    function cleanup() { if (tests.app) close(); }

    function cleanupTestCase() { clear(); }

    function clear() {
        LocalStorage.openDatabaseSync("quilm " + tests.applicationId, "", "", 0).transaction(function (transaction) {
            transaction.executeSql("DROP TABLE IF EXISTS releases");
            transaction.executeSql("DROP TABLE IF EXISTS parts");
        });
    }

    function getWays() {
        return [
            { tag: "unsigned", sign: "", loader: {} },
            { tag: "signed", sign: "&signed", loader: { publicKeys: [Server.key] } },
            { tag: "kept", sign: "", loader: { keep: true } },
            { tag: "kept and signed", sign: "&signed", loader: { keep: true, publicKeys: [Server.key] } },
            { tag: "opens first", sign: "", loader: { keep: true, waitForCheck: false } },
            { tag: "opens first and signed", sign: "&signed", loader: { keep: true, waitForCheck: false, publicKeys: [Server.key] } }
        ];
    }

    function openThreeTimes(row, broken) {
        for (var failures = 1; failures <= 3; failures++) {
            var loader = open(row);
            var record = broken.revision + " " + failures;

            // It can already be on the device from the last start, and then it opens before the check.
            tryVerify(function () { return tests.device.otaFailures === record || (loader.ready && loader.updateStatus === "available"); });
            if (tests.device.otaFailures !== record) loader.apply();
            tryCompare(tests.device, "otaFailures", record);
            expectVersion(loader, "1.0.1");
        }
    }
}
